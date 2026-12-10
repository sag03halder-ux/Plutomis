/**
 * Mobile push notifications: the pure rules (no database, no network).
 *
 * Plan: docs/agentic/15-mobile-app.md, sections 4.8 and 6, decisions D4 and D5. Design and privacy rules: docs/MOBILE_BACKEND.md.
 *
 *  - Six categories, each switchable per person. Defaults (D5): replies, drafts waiting and meetings are on; "needs you" and the daily briefing are off.
 *  - Quiet hours are a local time window in the person's own time zone and may cross midnight. A push inside the window is dropped (the bell still has it).
 *  - A push carries a title, the FIRST LINE of the message (120 characters at most) and a deep link path. Never the whole message.
 */

export const PUSH_CATEGORIES = ["reply_received", "draft_waiting", "meeting_booked", "meeting_starting", "needs_you", "daily_briefing"] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];
export type PushCategories = Record<PushCategory, boolean>;

export const DEFAULT_PUSH_CATEGORIES: Readonly<PushCategories> = Object.freeze({
    reply_received: true,
    draft_waiting: true,
    meeting_booked: true,
    meeting_starting: true,
    needs_you: false,
    daily_briefing: false,
});

export const PUSH_PLATFORMS = ["ios", "android", "web"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const PUSH_BODY_MAX = 120;
export const PUSH_TITLE_MAX = 100;
export const DEFAULT_TIMEZONE = "UTC";

/** Off until the owner switches it on (MOBILE_PUSH_ENABLED=true): production does nothing before that. */
export function isMobilePushEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return String(env.MOBILE_PUSH_ENABLED ?? "false").trim().toLowerCase() === "true";
}

export function isPushCategory(v: unknown): v is PushCategory {
    return typeof v === "string" && (PUSH_CATEGORIES as readonly string[]).includes(v);
}

/** Stored categories (JSON text or object, possibly partial or with unknown keys) merged over the defaults. Unknown keys are dropped. */
export function normalizeCategories(stored: unknown): PushCategories {
    let obj: any = stored;
    if (typeof stored === "string") {
        try {
            obj = JSON.parse(stored);
        } catch {
            obj = null;
        }
    }
    const out: PushCategories = { ...DEFAULT_PUSH_CATEGORIES };
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        for (const c of PUSH_CATEGORIES) if (typeof obj[c] === "boolean") out[c] = obj[c];
    }
    return out;
}

/** Notification types the app already creates (services/notify.service.ts) and the push category each one belongs to. A type not listed is never pushed. */
export const NOTIFICATION_TYPE_CATEGORY: Readonly<Record<string, PushCategory>> = Object.freeze({
    lead_replied: "reply_received",
    bot_draft_waiting: "draft_waiting",
    meeting_booked: "meeting_booked",
    meeting_rescheduled: "meeting_booked",
    meeting_canceled: "meeting_booked",
    meeting_needs_attention: "needs_you",
    calendar_needs_reauth: "needs_you",
    copilot_alert: "needs_you",
    bot_handoff: "needs_you",
    bot_assist_paused: "needs_you",
    bot_budget_exhausted: "needs_you",
    bot_anomaly_paused: "needs_you",
    bot_account_downgraded: "needs_you",
    email_send_failed: "needs_you",
    copilot_briefing: "daily_briefing",
});

export function categoryForNotificationType(type: string | null | undefined): PushCategory | null {
    return (type && NOTIFICATION_TYPE_CATEGORY[type]) || null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Text: the first line only
// ---------------------------------------------------------------------------------------------------------------------

/** The first non empty line of a text, whitespace collapsed, cut to `max` characters (the last one is an ellipsis when it was cut). */
export function firstLine(text: unknown, max = PUSH_BODY_MAX): string {
    const lines = String(text ?? "").split(/\r\n|\r|\n|\u2028|\u2029/);
    const line = (lines.map((l) => l.replace(/\s+/g, " ").trim()).find((l) => l.length > 0)) ?? "";
    if (line.length <= max) return line;
    return `${line.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function clipTitle(title: unknown): string {
    return firstLine(title, PUSH_TITLE_MAX);
}

// ---------------------------------------------------------------------------------------------------------------------
// Deep links: relative app paths the mobile app routes (Expo Router)
// ---------------------------------------------------------------------------------------------------------------------

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const safe = (id: unknown): string | null => (typeof id === "string" && SAFE_ID.test(id) ? id : null);

export const inboxPath = (conversationId: string) => `/inbox/${conversationId}`;
export const calendarPath = (bookingId: string) => `/calendar/${bookingId}`;

/** Path for a notification that has an entity pointer. Falls back to the category's landing screen. */
export function deepLinkFor(category: PushCategory, entity?: { type?: string | null; id?: string | null }): string {
    const id = safe(entity?.id);
    switch (category) {
        case "reply_received":
        case "draft_waiting":
            return id && (entity?.type === "email_thread" || entity?.type === "lead" || entity?.type === "conversation") ? inboxPath(id) : "/inbox";
        case "meeting_booked":
        case "meeting_starting":
            return id && entity?.type === "booking" ? calendarPath(id) : "/calendar";
        case "needs_you":
            if (id && entity?.type === "booking") return calendarPath(id);
            if (id && (entity?.type === "email_thread" || entity?.type === "lead")) return inboxPath(id);
            return "/";
        case "daily_briefing":
            return "/";
    }
}

/** One conversation (or meeting) is one group on the lock screen. */
export function groupKeyFor(category: PushCategory, entity?: { type?: string | null; id?: string | null }): string {
    const id = safe(entity?.id);
    if (id && (category === "reply_received" || category === "draft_waiting")) return `conv:${id}`;
    if (id && (category === "meeting_booked" || category === "meeting_starting")) return `meeting:${id}`;
    return `cat:${category}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Quiet hours
// ---------------------------------------------------------------------------------------------------------------------

export const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseHHMM(v: unknown): number | null {
    if (typeof v !== "string") return null;
    const m = HHMM.exec(v.trim());
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function isValidTimezone(tz: unknown): tz is string {
    if (typeof tz !== "string" || !tz || tz.length > 64) return false;
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

/** Minutes since local midnight in `tz` at `at`. An unknown zone counts as UTC. */
export function localMinutes(at: Date, tz: string): number {
    const zone = isValidTimezone(tz) ? tz : DEFAULT_TIMEZONE;
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    return h * 60 + m;
}

/**
 * True when `at` falls inside the person's quiet hours. The window is [start, end): 22:00 to 07:00 crosses midnight, 13:00 to 14:00 does not.
 * No window (either end missing or unreadable) and start equal to end both mean "no quiet hours".
 */
export function isWithinQuietHours(at: Date, q: { start?: string | null; end?: string | null; timezone?: string | null }): boolean {
    const start = parseHHMM(q.start);
    const end = parseHHMM(q.end);
    if (start === null || end === null || start === end) return false;
    const now = localMinutes(at, q.timezone || DEFAULT_TIMEZONE);
    return start < end ? now >= start && now < end : now >= start || now < end;
}

// ---------------------------------------------------------------------------------------------------------------------
// Expo push messages
// ---------------------------------------------------------------------------------------------------------------------

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
export const EXPO_BATCH_SIZE = 100;
const EXPO_TOKEN = /^(Expo|Exponent)PushToken\[[^\]\s]{4,}\]$/;

export const isExpoPushToken = (t: unknown): t is string => typeof t === "string" && EXPO_TOKEN.test(t);

export type PushEvent = {
    userId: string;
    workspaceId?: string | null;
    category: PushCategory;
    title: string;
    /** Whatever text the caller has; only its first line ever leaves this process. */
    body: string;
    /** Deep link path inside the app, such as /inbox/<conversationId> or /calendar/<bookingId>. */
    path: string;
    groupKey?: string;
};

export type ExpoMessage = {
    to: string;
    title: string;
    body: string;
    data: { path: string; category: PushCategory; groupKey: string; workspaceId?: string };
    sound: "default";
    priority: "high";
    ttl: number;
    channelId: PushCategory;
    categoryId: PushCategory;
};

const TTL_SECONDS: Record<PushCategory, number> = {
    reply_received: 86400,
    draft_waiting: 86400,
    meeting_booked: 86400,
    meeting_starting: 900,
    needs_you: 86400,
    daily_briefing: 43200,
};

/** The message sent to one device. The body is cut to the first line here, whatever the caller passed. */
export function buildExpoMessage(token: string, ev: PushEvent): ExpoMessage {
    return {
        to: token,
        title: clipTitle(ev.title),
        body: firstLine(ev.body),
        data: { path: ev.path, category: ev.category, groupKey: ev.groupKey || `cat:${ev.category}`, ...(ev.workspaceId ? { workspaceId: ev.workspaceId } : {}) },
        sound: "default",
        priority: "high",
        ttl: TTL_SECONDS[ev.category],
        channelId: ev.category,
        categoryId: ev.category,
    };
}

export function chunk<T>(items: T[], size = EXPO_BATCH_SIZE): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}
