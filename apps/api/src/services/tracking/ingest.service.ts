/**
 * Ingest of the first-party tracking script (migration 222): page hits, identify() and auto-captured form submits.
 *
 * The routes are public and unauthenticated, so every request is checked in this order before anything is written:
 *   1. the site key exists and the site is enabled           (404, the same body whatever was wrong with the key)
 *   2. the browser's Origin (or Referer) host is one of the site's registered domains   (403)
 *   3. the site's request ceiling per minute, all addresses together (a much lower one for identify/form, which create people)  (429)
 *   4. Do-Not-Track / Sec-GPC (when the site respects it) and bots are dropped silently (204, nothing stored)
 *   5. the body is validated; the page URL must belong to a registered domain too
 *   6. identify / form: an unknown visitor is created on the fly (nothing is lost), but creating a NEW person is limited: past the site's daily
 *      allowance (TRACKING_MAX_NEW_PEOPLE_PER_DAY) or one source IP's (TRACKING_MAX_NEW_PEOPLE_PER_IP_PER_DAY) the person is still created, HIDDEN
 *      (the CRM's own hidden flag: members do not see them, owners and admins do and can unhide), so a flood costs an admin a review, not a real
 *      lead; the hidden ones are bounded too (TRACKING_MAX_SPILLED_PEOPLE_PER_DAY), past which the identify is dropped
 * Server time is used everywhere, the IP is stored truncated, URLs keep only the utm / click-id parameters, and a form never stores more
 * than the email and a short list of name fields.
 *
 * An identify or form event upserts the person in the workspace CRM through resolvePerson (match by email in person_identifiers; it only
 * fills EMPTY fields, so an unauthenticated caller can never overwrite what a user entered), links the visitor to the person, copies
 * first and last touch to person_attribution, and writes visitor.identified, form.submitted and a rolled-up page.viewed (once per session)
 * to activity_events.
 */
import { randomUUID } from "node:crypto";
import client from "prom-client";
import { execute, query, queryOne } from "@plutomis/db";
import {
    buildTouch, claimsModernBrowser, classifyUserAgent, cleanTitle, earlierTouch, hitBody, hostAllowed, hostOfOrigin, identifyBody, isBotUserAgent, laterTouch, parseTouch,
    privacySignal, sanitizeReferrer, sanitizeUrl, trackingLimits, truncateIp, type Touch,
} from "../../lib/tracking.js";
import { normaliseEmail } from "../../lib/crm-identifiers.js";
import { recordActivity } from "../activity.service.js";
import { notify } from "../notify.service.js";
import { currentPersonId, findPersonIdentifiers, resolvePerson, type PersonProfile } from "../crm/identity.service.js";
import "../crm/common.js"; // registers the "person" entity resolver recordActivity needs
import { indexPerson } from "../search-sources.service.js";
import { findSiteByKey, type TrackingSite } from "./sites.service.js";

type Logger = { warn?: (...a: any[]) => void; info?: (...a: any[]) => void } | undefined;

export class IngestReject extends Error {
    constructor(public status: number, public code: string, message: string) {
        super(message);
        this.name = "IngestReject";
    }
}

export type IngestCtx = {
    siteKey: string;
    headers: Record<string, unknown>;
    ip: string | null;
    log?: Logger;
    /** optional shared counter (ioredis) for the per-site ceiling; an in-process counter is used without it */
    redis?: { incr(key: string): Promise<number>; expire(key: string, seconds: number): Promise<unknown> } | null;
    now?: Date;
};

export type IngestResult = { stored: boolean; dropped?: "privacy" | "bot" | "forms_off" | "new_people_cap" };

const header = (h: Record<string, unknown>, name: string): string | undefined => {
    const v = h[name];
    return typeof v === "string" ? v : Array.isArray(v) && typeof v[0] === "string" ? v[0] : undefined;
};

// ------------------------------------------------------------------------------------------------ per-site ceiling

const memCounters = new Map<string, { n: number; windowEnds: number }>();
const MEM_COUNTERS_MAX = 20_000;
/** Clears the in-process counters (tests). */
export const resetIngestCounters = () => memCounters.clear();

type Redis = NonNullable<IngestCtx["redis"]>;

/** True while `bucket` is under `max` requests in the current minute. Redis when available (shared by every instance), else in this process. */
async function underCeiling(bucket: string, max: number, redis: Redis | null | undefined, now: number): Promise<boolean> {
    if (redis) {
        try {
            const key = `trk:${bucket}:${Math.floor(now / 60_000)}`;
            const n = await redis.incr(key);
            if (n === 1) await redis.expire(key, 90);
            return n <= max;
        } catch {
            /* fall back to the in-process counter */
        }
    }
    if (memCounters.size >= MEM_COUNTERS_MAX) {
        // drop finished windows first, then the oldest ones: never wipe every live counter at once (that would reset an attacker's own count)
        for (const [k, v] of memCounters) if (v.windowEnds <= now) memCounters.delete(k);
        while (memCounters.size >= MEM_COUNTERS_MAX) {
            const oldest = memCounters.keys().next().value;
            if (oldest === undefined) break;
            memCounters.delete(oldest);
        }
    }
    const cur = memCounters.get(bucket);
    if (!cur || cur.windowEnds <= now) {
        memCounters.set(bucket, { n: 1, windowEnds: now + 60_000 });
        return true;
    }
    cur.n++;
    return cur.n <= max;
}

/** The key-independent per-IP bucket over every public tracking route (script, hit, identify, known or unknown site key). */
export function underIpCeiling(ip: string | null, redis: Redis | null | undefined, now = Date.now()): Promise<boolean> {
    return underCeiling(`ip:${ip ?? "unknown"}`, trackingLimits().ipPerMinute, redis, now);
}

async function underSiteCeiling(site: TrackingSite, ctx: IngestCtx, now: number, kind: "hit" | "identify"): Promise<boolean> {
    const limits = trackingLimits();
    return underCeiling(`site:${kind}:${site.id}`, kind === "identify" ? limits.siteIdentifyPerMinute : limits.sitePerMinute, ctx.redis, now);
}

/** Counts identify/form requests whose user agent claims a modern browser but carry no Sec-Fetch-Site (lazily created: the metrics plugin resets the registry at start). */
function countMissingFetchMetadata(): void {
    try {
        const name = "tracking_identify_missing_fetch_metadata_total";
        const counter = (client.register.getSingleMetric(name) as any) ?? new client.Counter({ name, help: "Identify/form requests from a browser-like user agent without Sec-Fetch-Site (log-only tripwire)" });
        counter.inc();
    } catch {
        /* metrics are best effort */
    }
}

/** Steps 1 to 3: throws IngestReject; returns the site. */
async function authorize(ctx: IngestCtx, now: Date, kind: "hit" | "identify"): Promise<TrackingSite> {
    const site = await findSiteByKey(ctx.siteKey);
    if (!site || !site.is_enabled) throw new IngestReject(404, "not_found", "Unknown site");
    // A browser always sends Origin on a cross-origin POST (and sendBeacon does too); Referer is the fallback. This keeps another website
    // from using the key: it is not a defence against a non-browser client, which can send any header. Rate limits cover that case.
    const host = hostOfOrigin(header(ctx.headers, "origin")) ?? hostOfOrigin(header(ctx.headers, "referer"));
    if (!host || !hostAllowed(host, site.allowed_domains)) throw new IngestReject(403, "origin_not_allowed", "This origin is not registered for the site");
    if (!(await underSiteCeiling(site, ctx, now.getTime(), kind))) throw new IngestReject(429, "rate_limited", "Too many requests for this site");
    return site;
}

/** Step 4. */
function dropReason(site: TrackingSite, ctx: IngestCtx): IngestResult["dropped"] | null {
    if (site.respect_dnt && privacySignal(ctx.headers)) return "privacy";
    if (isBotUserAgent(header(ctx.headers, "user-agent"))) return "bot";
    return null;
}

function parseBody(raw: unknown): unknown {
    if (typeof raw === "string") {
        try {
            return JSON.parse(raw);
        } catch {
            throw new IngestReject(400, "invalid_request", "The body is not valid JSON");
        }
    }
    return raw;
}

function pageUrl(site: TrackingSite, raw: string): string {
    const url = sanitizeUrl(raw);
    if (!url) throw new IngestReject(400, "invalid_request", "url must be an http(s) address");
    if (!hostAllowed(new URL(url).hostname, site.allowed_domains)) throw new IngestReject(403, "domain_not_allowed", "The page is not on a registered domain");
    return url;
}

// ------------------------------------------------------------------------------------------------ visitor and session rows

type VisitorState = { id: string; person_id: string | null; first: Touch | null; last: Touch | null; first_seen_at: Date | null };

const selectVisitor = (site: TrackingSite, anonId: string) => queryOne(
    `SELECT id, person_id, first_seen_at, first_touch_json, last_touch_json FROM tracking_visitors WHERE workspace_id = ? AND site_id = ? AND anon_id = ? LIMIT 1`,
    [site.workspace_id, site.id, anonId],
) as Promise<any>;

/** Creates the visitor when it does not exist (page hits only), then records the touch and the visit time. `create: false` returns null for an unknown visitor. */
async function touchVisitor(site: TrackingSite, anonId: string, now: Date, touch: Touch | null, hasSignal: boolean, create: boolean): Promise<VisitorState | null> {
    let row = await selectVisitor(site, anonId);
    const tj = touch ? JSON.stringify(touch) : null;
    if (!row) {
        if (!create) return null;
        await execute(
            `INSERT IGNORE INTO tracking_visitors (id, workspace_id, site_id, anon_id, first_seen_at, last_seen_at, first_touch_json, last_touch_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), site.workspace_id, site.id, anonId, now, now, tj, tj],
        );
        row = await selectVisitor(site, anonId); // also covers losing a race with a parallel request
    }
    // first touch is set once; last touch moves only for a view that carries a campaign signal (a direct visit never replaces it)
    await execute(
        `UPDATE tracking_visitors SET last_seen_at = ?, first_touch_json = COALESCE(first_touch_json, ?),
           last_touch_json = IF(? = 1 OR last_touch_json IS NULL, COALESCE(?, last_touch_json), last_touch_json)
         WHERE id = ? AND workspace_id = ?`,
        [now, tj, hasSignal ? 1 : 0, tj, row.id, site.workspace_id],
    );
    const first = parseTouch(row.first_touch_json) ?? touch;
    const last = hasSignal && touch ? touch : parseTouch(row.last_touch_json) ?? touch;
    return { id: row.id, person_id: row.person_id ?? null, first, last, first_seen_at: row.first_seen_at ? new Date(row.first_seen_at) : null };
}

type SessionState = { id: string; activity_emitted: boolean };

async function upsertSession(
    site: TrackingSite, visitorId: string, clientSid: string, now: Date,
    info: { touch: Touch | null; url: string | null; referrer: string | null; ua: string | undefined; ip: string | null; pageInc: number },
): Promise<SessionState> {
    const ua = classifyUserAgent(info.ua);
    const t = info.touch;
    const clicks = t && (t.gclid || t.fbclid || t.li_fat_id) ? JSON.stringify({ gclid: t.gclid, fbclid: t.fbclid, li_fat_id: t.li_fat_id }) : null;
    await execute(
        `INSERT INTO tracking_sessions (id, workspace_id, site_id, visitor_id, client_sid, started_at, last_activity_at, page_count, landing_url, referrer,
           utm_source, utm_medium, utm_campaign, utm_term, utm_content, click_ids_json, ip_trunc, device, browser)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE last_activity_at = VALUES(last_activity_at), page_count = page_count + VALUES(page_count)`,
        [
            randomUUID(), site.workspace_id, site.id, visitorId, clientSid, now, now, info.pageInc, info.url, info.referrer,
            t?.source ?? null, t?.medium ?? null, t?.campaign ?? null, t?.term ?? null, t?.content ?? null, clicks, truncateIp(info.ip), ua.device, ua.browser,
        ],
    );
    const row = (await queryOne(`SELECT id, activity_emitted FROM tracking_sessions WHERE workspace_id = ? AND visitor_id = ? AND client_sid = ? LIMIT 1`, [site.workspace_id, visitorId, clientSid])) as any;
    return { id: row.id, activity_emitted: !!row.activity_emitted };
}

const slim = (t: Touch | null) => (t ? { source: t.source, medium: t.medium, campaign: t.campaign, landing_url: t.landing_url, at: t.at } : null);

async function emitPageViewed(site: TrackingSite, personId: string, session: SessionState, touch: Touch | null, url: string | null, log: Logger): Promise<void> {
    if (!site.emit_page_events || session.activity_emitted) return;
    const claim = await execute(`UPDATE tracking_sessions SET activity_emitted = 1 WHERE id = ? AND workspace_id = ? AND activity_emitted = 0`, [session.id, site.workspace_id]);
    if ((claim.affectedRows ?? 0) === 0) return; // another request of the same session claimed it
    try {
        const person = (await currentPersonId(site.workspace_id, personId)) ?? personId;
        await recordActivity(null, {
            workspace_id: site.workspace_id, actor_type: "contact", actor_id: person, entity: { type: "person", id: person },
            action: "page.viewed", source: "tracking", source_ref: `session:${session.id}`,
            payload: { site_id: site.id, session_id: session.id, landing_url: url, source: touch?.source ?? null, medium: touch?.medium ?? null, campaign: touch?.campaign ?? null },
        });
    } catch (err: any) {
        await execute(`UPDATE tracking_sessions SET activity_emitted = 0 WHERE id = ? AND workspace_id = ?`, [session.id, site.workspace_id]).catch(() => undefined);
        log?.warn?.({ err: err?.message }, "[tracking] page.viewed write failed");
    }
}

// ------------------------------------------------------------------------------------------------ page hit

export async function ingestHit(ctx: IngestCtx, rawBody: unknown): Promise<IngestResult> {
    const now = ctx.now ?? new Date();
    const site = await authorize(ctx, now, "hit");
    const dropped = dropReason(site, ctx);
    if (dropped) return { stored: false, dropped };
    const parsed = hitBody.safeParse(parseBody(rawBody));
    if (!parsed.success) throw new IngestReject(400, "invalid_request", "The body is not valid");
    const body = parsed.data;
    const url = pageUrl(site, body.url);
    const referrer = sanitizeReferrer(body.ref);
    const { touch, hasSignal } = buildTouch({ url: body.url, referrer: body.ref, now });

    const visitor = (await touchVisitor(site, body.vid, now, touch, hasSignal, true))!;
    const session = await upsertSession(site, visitor.id, body.sid, now, { touch, url, referrer, ua: header(ctx.headers, "user-agent"), ip: ctx.ip, pageInc: 1 });
    await execute(
        `INSERT INTO tracking_hits (workspace_id, site_id, visitor_id, session_id, occurred_at, url, referrer, title) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [site.workspace_id, site.id, visitor.id, session.id, now, url, referrer, cleanTitle(body.title)],
    );
    if (visitor.person_id) await emitPageViewed(site, visitor.person_id, session, touch, url, ctx.log);
    return { stored: true };
}

// ------------------------------------------------------------------------------------------------ identify and forms

function profileFromTraits(traits: { name?: string; first_name?: string; last_name?: string; company?: string; title?: string } | undefined, email: string, now: Date): PersonProfile {
    const t = traits ?? {};
    const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
    let first = clean(t.first_name), last = clean(t.last_name);
    let full = clean(t.name);
    if (!full && (first || last)) full = [first, last].filter(Boolean).join(" ");
    if (full && !first && !last) {
        const parts = full.split(/\s+/);
        first = parts[0] ?? null;
        last = parts.length > 1 ? parts.slice(1).join(" ") : null;
    }
    return {
        full_name: full, first_name: first, last_name: last, company_name: clean(t.company), headline: clean(t.title),
        primary_email: email, first_interaction_at: now, last_interaction_at: now,
    };
}

async function upsertPersonAttribution(
    site: TrackingSite, personId: string, visitorId: string, via: "identify" | "form", now: Date, first: Touch | null, last: Touch | null, createdPerson: boolean, spilled: boolean, ipTrunc: string | null,
): Promise<{ first: Touch | null; last: Touch | null }> {
    const existing = (await queryOne(`SELECT first_touch_json, last_touch_json FROM person_attribution WHERE workspace_id = ? AND person_id = ? LIMIT 1`, [site.workspace_id, personId])) as any;
    const f = earlierTouch(parseTouch(existing?.first_touch_json), first);
    const l = laterTouch(parseTouch(existing?.last_touch_json), last);
    await execute(
        `INSERT INTO person_attribution (workspace_id, person_id, site_id, visitor_id, identified_via, identified_at, created_person, spilled, ip_trunc,
           first_source, first_medium, first_campaign, first_touch_json, last_source, last_medium, last_campaign, last_touch_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE first_source = VALUES(first_source), first_medium = VALUES(first_medium), first_campaign = VALUES(first_campaign),
           first_touch_json = VALUES(first_touch_json), last_source = VALUES(last_source), last_medium = VALUES(last_medium),
           last_campaign = VALUES(last_campaign), last_touch_json = VALUES(last_touch_json)`,
        [
            site.workspace_id, personId, site.id, visitorId, via, now, createdPerson ? 1 : 0, spilled ? 1 : 0, ipTrunc,
            f?.source ?? null, f?.medium ?? null, f?.campaign ?? null, f ? JSON.stringify(f) : null,
            l?.source ?? null, l?.medium ?? null, l?.campaign ?? null, l ? JSON.stringify(l) : null,
        ],
    );
    return { first: f, last: l };
}

/** In-app notification to the workspace owners and admins, once per site per 24 hours (the caller only asks for the first spill of the window). Never throws. */
async function notifySpillStarted(site: TrackingSite, spill: "site_cap" | "ip_cap", log: Logger): Promise<void> {
    try {
        const admins = (await query(`SELECT user_id FROM workspace_members WHERE workspace_id = ? AND role IN ('owner', 'admin') LIMIT 20`, [site.workspace_id])) as { user_id: string }[];
        const why = spill === "site_cap" ? "the daily limit of new people for this site was reached" : "one network address reached its daily limit of new people";
        for (const a of admins) {
            await notify(null, {
                workspace_id: site.workspace_id, user_id: a.user_id, type: "tracking_spill",
                title: `New people from "${site.name}" are held for review`,
                body: `Because ${why}, new people from this tracking site are now created hidden. Review and release them from the spilled list; real leads are not lost.`,
                action_url: "/crm/people",
            }, log);
        }
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[tracking] spill notification failed");
    }
}

export type IdentifyResult = IngestResult & { person_id?: string; created_person?: boolean };

export async function ingestIdentify(ctx: IngestCtx, rawBody: unknown): Promise<IdentifyResult> {
    const now = ctx.now ?? new Date();
    const site = await authorize(ctx, now, "identify");
    const dropped = dropReason(site, ctx);
    if (dropped) return { stored: false, dropped };
    const parsed = identifyBody.safeParse(parseBody(rawBody));
    if (!parsed.success) throw new IngestReject(400, "invalid_request", "The body is not valid");
    const body = parsed.data;
    if (body.type === "form" && !site.auto_capture_forms) return { stored: false, dropped: "forms_off" };
    const email = normaliseEmail(body.email);
    if (!email) throw new IngestReject(400, "invalid_request", "email is not a valid address");

    let url: string | null = null;
    let referrer: string | null = null;
    let touch: Touch | null = null;
    let hasSignal = false;
    if (body.url) {
        url = pageUrl(site, body.url);
        referrer = sanitizeReferrer(body.ref);
        ({ touch, hasSignal } = buildTouch({ url: body.url, referrer: body.ref, now }));
    }
    // Tripwire, log and metric only (nothing is refused): every real browser sends Sec-Fetch-Site on a fetch or a beacon, a script-less client that
    // claims to be one usually does not.
    if (!header(ctx.headers, "sec-fetch-site") && claimsModernBrowser(header(ctx.headers, "user-agent"))) {
        ctx.log?.info?.({ site_id: site.id }, "[tracking] identify from a browser-like user agent without Sec-Fetch-Site");
        countMissingFetchMetadata();
    }

    const limits = trackingLimits();
    const ipTrunc = truncateIp(ctx.ip);
    const identifiers = [{ kind: "email" as const, value_norm: email }];
    let spill: "site_cap" | "ip_cap" | null = null;
    if ((await findPersonIdentifiers(site.workspace_id, identifiers)).length === 0) {
        // The email is new to the workspace, so this identify would CREATE a person. Matching an existing person is never limited. Over an allowance the
        // person is still created, hidden, and flagged `spilled` so an admin can review and unhide: a flood of forged identifies must not turn every
        // genuine new lead of the next 24 hours into a silent loss.
        const cutoff = new Date(now.getTime() - 86_400_000);
        const n = (await queryOne(
            `SELECT COALESCE(SUM(created_person = 1 AND spilled = 0), 0) AS visible, COALESCE(SUM(spilled = 1), 0) AS spilled, COALESCE(SUM(created_person = 1 AND ip_trunc = ?), 0) AS from_ip
             FROM person_attribution WHERE workspace_id = ? AND site_id = ? AND identified_at >= ?`,
            [ipTrunc ?? "-", site.workspace_id, site.id, cutoff],
        )) as any;
        const visible = Number(n?.visible ?? 0), spilled = Number(n?.spilled ?? 0), fromIp = Number(n?.from_ip ?? 0);
        if (visible >= limits.maxNewPeoplePerDay) spill = "site_cap";
        else if (ipTrunc && fromIp >= limits.maxNewPeoplePerIpPerDay) spill = "ip_cap";
        if (spill) {
            if (spilled >= limits.maxSpilledPeoplePerDay) {
                ctx.log?.warn?.({ site_id: site.id, spill }, "[tracking] hidden-people allowance reached; identify dropped");
                return { stored: false, dropped: "new_people_cap" };
            }
            // once per site per 24 hours: only the first spill of the window says so
            if (spilled === 0) {
                ctx.log?.warn?.({ site_id: site.id, workspace_id: site.workspace_id, spill }, "[tracking] new-people allowance reached: new people are now created hidden for review");
                await notifySpillStarted(site, spill, ctx.log);
            }
        }
    }

    const visitor = (await touchVisitor(site, body.vid, now, touch, hasSignal, true))!;
    const session = await upsertSession(site, visitor.id, body.sid, now, { touch, url, referrer, ua: header(ctx.headers, "user-agent"), ip: ctx.ip, pageInc: 0 });

    // A spilled person is INSERTED hidden (one statement), so a member never sees them even for a moment and a failure cannot leave them visible.
    const resolved = await resolvePerson(site.workspace_id, identifiers, { profile: profileFromTraits(body.traits, email, now), source: "tracking", hidden: spill !== null });
    if (!resolved) throw new IngestReject(400, "invalid_request", "email is not a valid address");
    const personId = (await currentPersonId(site.workspace_id, resolved.person_id)) ?? resolved.person_id;
    const spilled = spill !== null && resolved.created;
    if (resolved.created) await indexPerson(site.workspace_id, personId, ctx.log as any);

    // A visitor's link to a person is never overwritten. When the same browser identifies as a second person (a "refer a friend" form, a shared
    // computer), only the new event is attributed to that second person, from this session's touch; the earlier history stays with the first.
    const previous = visitor.person_id ? (await currentPersonId(site.workspace_id, visitor.person_id)) ?? visitor.person_id : null;
    const relinked = previous !== null && previous !== personId;
    if (!relinked) {
        await execute(
            `UPDATE tracking_visitors SET person_id = COALESCE(person_id, ?), identified_at = COALESCE(identified_at, ?) WHERE id = ? AND workspace_id = ?`,
            [personId, now, visitor.id, site.workspace_id],
        );
    }
    const sessionTouch = touch ?? visitor.last;
    const attribution = await upsertPersonAttribution(
        site, personId, visitor.id, body.type, now, relinked ? sessionTouch : visitor.first, relinked ? sessionTouch : visitor.last, resolved.created, spilled, ipTrunc,
    );

    // Idempotent by source_ref, so a retry or a second identify of the same pair writes nothing new. A failed timeline write never fails the request.
    const base = { workspace_id: site.workspace_id, actor_type: "contact" as const, actor_id: personId, entity: { type: "person" as const, id: personId }, source: "tracking" };
    try {
        await recordActivity(null, {
            ...base, action: "visitor.identified", source_ref: `identify:${visitor.id}:${personId}`, occurred_at: now,
            payload: { via: body.type, site_id: site.id, visitor_id: visitor.id, created_person: resolved.created, spilled: spilled ? spill : null, relinked, first_touch: slim(attribution.first), last_touch: slim(attribution.last) },
        });
        if (body.type === "form") {
            await recordActivity(null, {
                ...base, action: "form.submitted", source_ref: `form:${body.eid ?? randomUUID()}`, occurred_at: now,
                payload: {
                    site_id: site.id, visitor_id: visitor.id, session_id: session.id, page_url: url,
                    form: { id: body.form?.id || null, name: body.form?.name || null, action: body.form?.action || null },
                    source: touch?.source ?? visitor.last?.source ?? null, medium: touch?.medium ?? visitor.last?.medium ?? null, campaign: touch?.campaign ?? visitor.last?.campaign ?? null,
                },
            });
        }
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message }, "[tracking] activity write failed");
    }
    if (!relinked) await emitPageViewed(site, personId, session, touch ?? visitor.last, url, ctx.log);
    return { stored: true, person_id: personId, created_person: resolved.created };
}
