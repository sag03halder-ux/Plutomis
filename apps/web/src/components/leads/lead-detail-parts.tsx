"use client";

/**
 * The pieces of a lead's detail view, shared by the lead drawer (Leads pages) and the CRM lead modal, so both show the same
 * facts, timeline, conversation, profile and notes from one implementation.
 */

import { safeExternalUrl } from "@/lib/safe-link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { conversationsApi } from "@/lib/api/conversations-api";
import { isAccountRemoved } from "@/lib/api/account-removed";
import { ChooseAccountNotice } from "@/components/linkedin/ChooseAccountNotice";
import { leadsApi } from "@/lib/api/leads-api";
import { processStepLabel, relativeDays, statusLabel } from "@/lib/lead-status";
import ScoreBreakdown from "@/components/leads/ScoreBreakdown";
import { InlineNotice } from "@/components/campaigns/targeting/InlineNotice";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { intentTone } from "@/components/leads/lead-tones";
import { technologyNames } from "@/lib/dailyLeads";
import { cn } from "@/lib/utils";

export type Lead = Record<string, any>;

export const when = (v: string) => new Date(v).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function asList(value: unknown): any[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** "2021-03" / "2021-03-01T..." / {year, month} to a short label; unknown shapes become "". */
export function shortDate(value: any): string {
  if (!value) return "";
  if (typeof value === "object") {
    const y = value.year ?? value.y;
    const m = value.month ?? value.m;
    return y ? `${m ? String(m).padStart(2, "0") + "/" : ""}${y}` : "";
  }
  const t = new Date(String(value));
  return Number.isNaN(t.getTime()) ? String(value) : t.toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

export function Fact({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <>
      <dt className="py-1.5 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words py-1.5 font-medium">{String(value)}</dd>
    </>
  );
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h4 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</h4>;
}

/** Where the primary domain came from, in words. */
const DOMAIN_SOURCE: Record<string, string> = {
  company: "latest role's company site",
  email: "business email",
  website: "listed website",
  creator: "creator website",
};

/**
 * The full record of one lead plus what is around it: the campaign, the lead sheet name and the score. `initial` is the row the
 * caller already has, so the view opens instantly; the full record is fetched on top. A different lead id starts from scratch.
 */
export function useLeadRecord(initial: Lead | null) {
  const { workspaceId } = useWorkspace();
  const leadId: string | null = initial?.id ?? null;
  const [lead, setLead] = useState<Lead | null>(initial);
  const [fullLoaded, setFullLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [campaign, setCampaign] = useState<Lead | null>(null);
  const [sheetName, setSheetName] = useState<string | null>(null);
  const [score, setScore] = useState<Lead | null>(null);
  const [scoreError, setScoreError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    setLead(initial);
    setFullLoaded(false);
    setLoadError(null);
    setCampaign(null);
    setSheetName(null);
    setScore(null);
    setScoreError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId]);

  // The list row has the basics; fetch the whole record (experience, engagement, flags...) plus the score and context.
  useEffect(() => {
    if (!leadId || !workspaceId) return;
    let cancelled = false;
    leadsApi.get(leadId, workspaceId).then(({ data, error }) => {
      if (cancelled) return;
      if (error || !data) {
        setLoadError(error?.message || "Could not load this lead's full details");
        return;
      }
      const full = data as unknown as Lead;
      setLead((prev) => ({ ...(prev ?? {}), ...full }));
      setFullLoaded(true);
      if (full.campaign_id) {
        campaignsApi.get(full.campaign_id, workspaceId).then(({ data: c }) => !cancelled && c && setCampaign(c as any));
      }
      if (full.lead_sheet_id) {
        leadsApi.getLeadSheet(full.lead_sheet_id, workspaceId).then(({ data: s }) => !cancelled && s && setSheetName((s as any).name ?? null));
        if (!full.campaign_id) {
          // Sheet imports leave the lead without a campaign_id: find the campaign that uses this sheet.
          campaignsApi.list(workspaceId).then(({ data: list }) => {
            if (cancelled || !Array.isArray(list)) return;
            const match = (list as any[]).find((c) => c.lead_sheet_id === full.lead_sheet_id);
            if (match) setCampaign(match);
          });
        }
      }
    });
    // A failed score call used to leave the score blank without a word; the caller now gets the reason and says so.
    leadsApi.getScoreDetails(leadId, workspaceId).then(({ data, error }) => {
      if (cancelled) return;
      if (data) setScore(data);
      else if (error) setScoreError(error.message || "Could not load the score breakdown");
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId, workspaceId, reloadKey]);

  return { lead, setLead, fullLoaded, loadError, campaign, sheetName, score, scoreError, reload: () => setReloadKey((k) => k + 1) };
}

/** The facts of the Overview: campaign, list, company, role, contact data and where the lead is in the sequence. */
export function LeadFacts({ lead, campaign, sheetName, showCampaign = true, className }: { lead: Lead; campaign: Lead | null; sheetName: string | null; showCampaign?: boolean; className?: string }) {
  // Emails LinkedIn listed besides the one shown as "Email", and the person's other CURRENT roles (the first is the main one,
  // shown as the company above).
  const otherEmails: string[] = (Array.isArray(lead.contact_emails) ? lead.contact_emails : []).filter((e: string) => e && e !== lead.email);
  const otherRoles: string[] = (Array.isArray(lead.active_roles) ? lead.active_roles : [])
    .slice(1)
    .map((r: any) => [r?.position, r?.company].filter(Boolean).join(" at ") + (r?.domain ? ` (${r.domain})` : ""))
    .filter(Boolean);
  return (
    <div className="space-y-5">
    {lead.signal_summary && (
      <div className="rounded-xl border border-primary/20 bg-primary/5 p-3.5 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold uppercase tracking-wide text-primary">Why this lead</span>
          {lead.intent_level && <StatusBadge tone={intentTone(lead.intent_level)}>{({ high: "High intent", medium: "Medium intent", low: "Low intent" } as Record<string, string>)[lead.intent_level] ?? lead.intent_level}</StatusBadge>}
        </div>
        <p className="mt-1.5 text-foreground">{lead.signal_summary}</p>
        {Array.isArray(lead.intent_signals) && lead.intent_signals.length > 0 && (
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
            {lead.intent_signals.map((x: any) => <li key={x.key}>{x.label}</li>)}
          </ul>
        )}
        {safeExternalUrl(lead.signal_job_url) && (
          <a className="mt-2 inline-block rounded-sm text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={safeExternalUrl(lead.signal_job_url) ?? undefined} target="_blank" rel="noreferrer">
            See the job post
          </a>
        )}
      </div>
    )}
    <dl className={cn("grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 text-sm [&>dt:not(:first-child)]:border-t [&>dd:not(:nth-child(2))]:border-t [&>dd]:border-border/60 [&>dt]:border-border/60", className)}>
      {showCampaign && <Fact label="Campaign" value={campaign?.name} />}
      {showCampaign && <Fact label="Lead sheet" value={sheetName} />}
      <Fact label="Company" value={lead.current_company} />
      <Fact label="Role" value={lead.occupation || lead.headline} />
      <Fact label="Time at company" value={lead.time_at_current_company} />
      <Fact label="Location" value={lead.location} />
      <Fact label="Industry" value={lead.industry || lead.company_industry} />
      <Fact label="Employees" value={lead.company_headcount} />
      <Fact label="Revenue" value={lead.company_revenue_label} />
      <Fact label="Reported" value={Array.isArray(lead.company_evidence) && lead.company_evidence.length ? lead.company_evidence.map((e: any) => e.text).join(". ") : null} />
      <Fact label="Mentions" value={technologyNames(lead.company_technologies, false)} />
      <Fact label="On their website" value={technologyNames(lead.company_technologies, true)} />
      <Fact label="Buying intent" value={lead.intent_level ? ({ high: "High", medium: "Medium", low: "Low" } as Record<string, string>)[lead.intent_level] ?? lead.intent_level : null} />
      <Fact label="Email" value={lead.email ? `${lead.email}${lead.email_source === "linkedin" ? " (from LinkedIn)" : ""}` : null} />
      <Fact label="Other emails" value={otherEmails.length ? otherEmails.join(", ") : null} />
      <Fact label="Primary domain" value={lead.primary_domain ? `${lead.primary_domain}${DOMAIN_SOURCE[lead.primary_domain_source] ? ` (${DOMAIN_SOURCE[lead.primary_domain_source]})` : ""}` : null} />
      <Fact label="Other current roles" value={otherRoles.length ? otherRoles.join("; ") : null} />
      <Fact label="Other websites" value={lead.secondary_websites} />
      <Fact label="Mutual connections" value={lead.shared_connections_count || null} />
      <Fact label="Connection" value={lead.connection_status ? statusLabel(lead.connection_status) : null} />
      <Fact label="Priority" value={lead.priority_tier} />
      <Fact label="Next step" value={processStepLabel(lead.process_step)} />
    </dl>
    </div>
  );
}

/** The score breakdown, the estimated chance of a reply and the first recommendations. */
export function LeadScoreDetails({ score }: { score: Lead }) {
  return (
    <div className="space-y-3">
      <ScoreBreakdown score={score} />
      {typeof score.win_probability === "number" && (
        <p className="text-xs text-muted-foreground">Estimated chance of a reply or meeting: {Math.round(score.win_probability * 100)}%</p>
      )}
      {Array.isArray(score.recommendations) && score.recommendations.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          {score.recommendations.slice(0, 3).map((r: string) => <li key={r}>{r}</li>)}
        </ul>
      )}
    </div>
  );
}

/** The dated events of a lead, oldest first. */
export function leadEvents(lead: Lead | null): Array<{ label: string; at: string }> {
  return (
    [
      ["Added to the list", lead?.created_at],
      ["Profile viewed", lead?.profile_viewed_date],
      ["Connection request sent", lead?.sent_date],
      ["Request accepted", lead?.accepted_date],
      ["InMail sent", lead?.inmail_sent_date],
      ["Last follow-up sent", lead?.last_follow_up_date],
      ["Last engagement", lead?.last_engagement_at],
      ["Replied", lead?.response_date],
    ] as Array<[string, string | undefined]>
  )
    .filter(([, at]) => !!at)
    .map(([label, at]) => ({ label, at: at as string }))
    .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

export function LeadTimeline({ lead }: { lead: Lead }) {
  const events = leadEvents(lead);
  return (
    <div>
      <SectionLabel>Timeline</SectionLabel>
      {events.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Nothing has happened with this lead yet.</p>
      ) : (
        <ol className="space-y-3 border-l border-border pl-4">
          {events.map((e) => (
            <li key={e.label} className="relative text-sm">
              <span aria-hidden className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-primary ring-4 ring-background" />
              <div className="font-medium">{e.label}</div>
              <div className="text-xs text-muted-foreground">{when(e.at)} · {relativeDays(e.at)}</div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** "Outreach so far": follow-ups, note, reactions, replies and when the record was added and last changed. */
export function LeadOutreachFacts({ lead, campaign, fullLoaded }: { lead: Lead; campaign: Lead | null; fullLoaded: boolean }) {
  const followUpsSent = asList(lead.sent_follow_up_indexes).length;
  const campaignFollowUps = asList(campaign?.follow_up_messages ?? campaign?.followUpMessages).length;
  return (
    <div>
      <SectionLabel>Outreach so far</SectionLabel>
      <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 text-sm [&>dt:not(:first-child)]:border-t [&>dd:not(:nth-child(2))]:border-t [&>dd]:border-border/60 [&>dt]:border-border/60">
        <Fact label="Follow-ups sent" value={campaignFollowUps ? `${followUpsSent} of ${campaignFollowUps}` : followUpsSent} />
        <Fact label="Connection note" value={lead.has_connection_note ? "Sent with a note" : fullLoaded ? "Sent without a note" : null} />
        <Fact label="Reacted to a post" value={fullLoaded ? (lead.post_reacted ? "Yes" : "No") : null} />
        <Fact label="Endorsed a skill" value={fullLoaded ? (lead.skill_endorsed ? "Yes" : "No") : null} />
        <Fact label="Replies" value={lead.reply_count || null} />
        <Fact label="Engagements" value={lead.engagement_count || null} />
        <Fact label="Email replies" value={lead.email_reply_count || null} />
        <Fact label="Added" value={lead.created_at ? when(lead.created_at) : null} />
        <Fact label="Last updated" value={lead.updated_at ? when(lead.updated_at) : null} />
      </dl>
    </div>
  );
}

interface ChatMessage {
  id: string;
  text: string;
  timestamp: string;
  fromMe: boolean;
}

/**
 * The LinkedIn conversation with a lead. It is a live LinkedIn call, so it is only fetched once `active` is true, at most once
 * per lead on its own; after a failure only the Retry button asks again (it used to re-fire on every render after an error:
 * ~90 requests in 8 seconds).
 */
export function LeadConversation({ lead, active }: { lead: Lead; active: boolean }) {
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the account the lead was assigned to was removed from the workspace: the person chooses another one to read it through
  const [removed, setRemoved] = useState(false);
  const [chosenAccount, setChosenAccount] = useState<string | null>(null);
  const [usedOtherAccount, setUsedOtherAccount] = useState(false);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    setMessages(null);
    setError(null);
    setRemoved(false);
    setChosenAccount(null);
    setUsedOtherAccount(false);
    setTried(false);
  }, [lead.id]);

  const load = useCallback(async (accountOverride?: string) => {
    if (!lead.chat_id) return;
    setTried(true);
    const accountId = accountOverride ?? chosenAccount ?? lead.assigned_account_id;
    if (!accountId) {
      setError("This lead has a conversation but no LinkedIn account is assigned to read it.");
      return;
    }
    setLoading(true);
    setError(null);
    setRemoved(false);
    const { data, error: err } = await conversationsApi.getMessages({ chat_id: lead.chat_id, account_id: accountId, limit: 50, lead_id: lead.id });
    setLoading(false);
    if (err) {
      if (isAccountRemoved(err)) {
        setRemoved(true);
        return;
      }
      setError(err.message || "Could not load the conversation");
      return;
    }
    setUsedOtherAccount(!!(data as any)?.account_resolved || (!!accountOverride && accountOverride !== lead.assigned_account_id));
    const mapped = ((data as any)?.items ?? [])
      .map((m: any) => ({
        id: String(m.id),
        text: m.text ?? m.content ?? m.body ?? "",
        timestamp: m.timestamp ?? m.created_at ?? m.createdAt ?? "",
        fromMe: !!(m.is_sender ?? m.isSender ?? m.from_me),
      }))
      .filter((m: ChatMessage) => m.text)
      .sort((a: ChatMessage, b: ChatMessage) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    setMessages(mapped);
  }, [lead.chat_id, lead.assigned_account_id, lead.id, chosenAccount]);

  useEffect(() => {
    if (active && !tried && !loading && lead.chat_id) load();
  }, [active, tried, loading, lead.chat_id, load]);

  if (!lead.chat_id) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No conversation with this lead yet.</p>;
  if (loading) return <div className="flex justify-center py-8" role="status" aria-label="Loading the conversation"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground motion-reduce:animate-none" /></div>;
  if (removed) {
    return (
      <ChooseAccountNotice action="Load with this account" onChoose={(id) => { setChosenAccount(id); void load(id); }}>
        This conversation was started from a LinkedIn account that is no longer in this workspace. Choose an account to read it with. The lead keeps its assignment until you change it.
      </ChooseAccountNotice>
    );
  }
  if (error) {
    return (
      <InlineNotice tone="danger" title="The conversation did not load" action={<Button variant="outline" size="sm" onClick={() => load()} className="max-sm:h-11">Retry</Button>}>
        {error}
      </InlineNotice>
    );
  }
  if (messages && messages.length === 0) return <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">The conversation is empty.</p>;
  return (
    <div className="space-y-2" data-testid="lead-messages">
      {usedOtherAccount && <p className="text-xs text-muted-foreground">Read through another LinkedIn account, because the original one was removed.</p>}
      {(messages ?? []).map((m) => (
        <div key={m.id} className={`flex ${m.fromMe ? "justify-end" : "justify-start"}`}>
          <div className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm ${m.fromMe ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md bg-muted"}`}>
            {m.text}
            <div className={`mt-1 text-[10px] ${m.fromMe ? "text-primary-foreground/70" : "text-muted-foreground"}`}>{m.timestamp ? when(m.timestamp) : ""}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Experience, education and skills collected from the LinkedIn profile. */
export function LeadProfileDetails({ lead, fullLoaded, loadError }: { lead: Lead; fullLoaded: boolean; loadError: string | null }) {
  const experience = asList(lead.experience);
  const education = asList(lead.education);
  const skills = asList(lead.skills);
  return (
    <div className="space-y-5">
      {!fullLoaded && !loadError && <p className="text-sm text-muted-foreground">Loading the full profile…</p>}
      {fullLoaded && experience.length === 0 && education.length === 0 && skills.length === 0 && (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No profile details yet. They are collected when the campaign views this person's profile.</p>
      )}
      {experience.length > 0 && (
        <div>
          <SectionLabel>Experience</SectionLabel>
          <ul className="space-y-2.5">
            {experience.slice(0, 8).map((e: any, i: number) => (
              <li key={i} className="text-sm">
                <div className="font-medium">{e.position || e.title || e.role || "Role"}</div>
                <div className="text-xs text-muted-foreground">
                  {[e.company || e.company_name, [shortDate(e.start), shortDate(e.end) || (e.start ? "Present" : "")].filter(Boolean).join(" to ")].filter(Boolean).join(" · ")}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {education.length > 0 && (
        <div>
          <SectionLabel>Education</SectionLabel>
          <ul className="space-y-2">
            {education.slice(0, 5).map((e: any, i: number) => (
              <li key={i} className="text-sm">
                <div className="font-medium">{e.school || e.school_name || e.institution || "School"}</div>
                <div className="text-xs text-muted-foreground">{[e.degree, e.field_of_study || e.field].filter(Boolean).join(", ")}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {skills.length > 0 && (
        <div>
          <SectionLabel>Skills</SectionLabel>
          <div className="flex flex-wrap gap-1.5">
            {skills.slice(0, 20).map((s: any, i: number) => (
              <Badge key={i} variant="secondary" className="rounded-full text-xs font-normal">{typeof s === "string" ? s : s?.name ?? ""}</Badge>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** The user's own notes on a lead, saved with the button (PATCH /leads/:id). `readOnly` for viewers. */
export function LeadNotes({ lead, fullLoaded, onSaved, readOnly }: { lead: Lead; fullLoaded: boolean; onSaved?: (leadId: string, notes: string) => void; readOnly?: boolean }) {
  const { workspaceId } = useWorkspace();
  const [notes, setNotes] = useState<string>(lead.notes || "");
  const [savedNotes, setSavedNotes] = useState<string>(lead.notes || "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setNotes(lead.notes || "");
    setSavedNotes(lead.notes || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lead.id]);
  // The full record arrives after the row: take its notes unless the user already typed something else.
  useEffect(() => {
    if (!fullLoaded) return;
    setNotes((cur) => (cur === savedNotes ? lead.notes || "" : cur));
    setSavedNotes(lead.notes || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullLoaded]);

  const save = async () => {
    if (!workspaceId) return;
    setSaving(true);
    const { error } = await leadsApi.updateLeadNotes(lead.id, notes, workspaceId);
    setSaving(false);
    if (error) {
      toast.error("Couldn't save notes", { description: error.message });
      return;
    }
    setSavedNotes(notes);
    onSaved?.(lead.id, notes);
    toast.success("Notes saved");
  };

  return (
    <div>
      <SectionLabel>Your notes</SectionLabel>
      <Textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder={readOnly ? "No notes" : "Add notes about this lead…"}
        className="min-h-[110px] resize-none text-sm"
        aria-label="Your notes"
        maxLength={5000}
        readOnly={readOnly}
      />
      {!readOnly && (
        <Button size="sm" className="mt-2 w-full max-sm:h-11" onClick={save} disabled={saving || notes === savedNotes}>
          {saving ? <Loader2 className="mr-1 size-3 animate-spin" /> : null}
          Save notes
        </Button>
      )}
    </div>
  );
}
