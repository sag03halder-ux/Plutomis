"use client";

import { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Paperclip } from "lucide-react";
import { SectionCard } from "@/components/ds/SectionCard";
import { StatusBadge, Tag } from "@/components/ds/StatusBadge";
import type { Tone } from "@/components/ds/tone";
import { describeDelay } from "./flow/flow-model";
import { describeWorkingHours } from "./flow/working-hours";
import type { Campaign } from "./CampaignHeader";

const formatSourceType = (type: string) => {
  if (!type) return "Unknown";
  return type
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
};

function parseJson(value: unknown): any {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Keyword and filter badges taken from what was actually configured for this campaign. */
function targetingBadges(campaign: any): string[] {
  const out: string[] = [];
  const keywords = parseJson(campaign.keywords);
  if (Array.isArray(keywords)) {
    for (const k of keywords) {
      const text = typeof k === "string" ? k : k?.text;
      if (!text) continue;
      out.push(k?.type === "exclude" ? `✕ ${text}` : `✓ ${text}`);
    }
  }
  const filters = parseJson(campaign.selected_filters);
  if (filters && typeof filters === "object") {
    for (const [axis, items] of Object.entries(filters as Record<string, unknown>)) {
      if (!Array.isArray(items) || items.length === 0) continue;
      const names = items.map((i: any) => (typeof i === "string" ? i : i?.name || i?.title || i?.id)).filter(Boolean);
      if (names.length) out.push(`${axis.replace(/_/g, " ")}: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` +${names.length - 4}` : ""}`);
    }
  }
  return out;
}


const STATUS_TONE: Record<string, Tone> = { active: "success", running: "success", paused: "neutral", draft: "neutral", completed: "info", failed: "danger" };

function FlowRow({ label, on, detail, children }: { label: string; on: boolean; detail?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 py-3 first:pt-0 last:pb-0">
      <div className="w-14 shrink-0 pt-0.5">
        <StatusBadge tone={on ? "success" : "neutral"}>{on ? "On" : "Off"}</StatusBadge>
      </div>
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-sm font-medium">{label}</p>
        {detail && <p className="text-sm text-muted-foreground">{detail}</p>}
        {children}
      </div>
    </li>
  );
}

export default function PreviewTab({
  campaign,
  leads = [],
  totalLeads,
  leadSheetName,
  onEdit,
}: {
  campaign: Campaign;
  leads?: any[];
  /** The audience's real size (the loaded `leads` is only the first page). */
  totalLeads?: number;
  leadSheetName?: string;
  selectedAccount?: any;
  leadSheet?: any;
  onEdit?: (tabName: string) => void;
}) {
  const c = campaign as any;
  const followUpMessages: any[] = (campaign.follow_up_messages as any[]) || [];
  const badges = targetingBadges(campaign);
  const workingHoursLines = describeWorkingHours(c.working_hours);
  const written = followUpMessages.filter((m) => m?.message && String(m.message).trim() !== "");
  const note = typeof campaign.message_template === "string" ? campaign.message_template.trim() : "";
  const leadCount = (totalLeads ?? leads.length).toLocaleString();
  const status = String(campaign.status || "Draft");

  const handleEdit = (tabName: string) => {
    onEdit?.(tabName);
  };
  const edit = (tab: string, label: string) => (
    <Button variant="outline" size="sm" className="h-9" onClick={() => handleEdit(tab)}>
      {label}
    </Button>
  );

  return (
    <div className="mt-6 space-y-5 sm:mt-8 sm:space-y-6">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-foreground">Campaign Preview</h2>
        <p className="mt-1 text-sm text-muted-foreground">Review your campaign settings before launching.</p>
      </div>

      <SectionCard title="Campaign Overview">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Campaign Name</dt>
            <dd className="mt-1 break-words text-sm font-medium">{campaign.name || "N/A"}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Status</dt>
            <dd className="mt-1">
              <StatusBadge tone={STATUS_TONE[status.toLowerCase()] ?? "neutral"} className="capitalize">
                {status}
              </StatusBadge>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Source Type</dt>
            <dd className="mt-1">
              <Tag>{formatSourceType(campaign.source_type)}</Tag>
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Leads imported</dt>
            <dd className="mt-1 text-sm font-medium tabular-nums">{leadCount}</dd>
          </div>
        </dl>
      </SectionCard>

      <SectionCard title="Targeting" actions={edit("targeting", "Edit Targeting")}>
        {badges.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {badges.map((b) => (
              <Tag key={b} className="h-6 text-xs">
                {b}
              </Tag>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {leadSheetName ? `No search keywords or filters on this campaign: its leads come from the lead sheet "${leadSheetName}".` : "No search keywords or filters set."}
          </p>
        )}
      </SectionCard>

      <SectionCard title="Audience" actions={edit("audience", "Edit Audience")}>
        <p className="text-sm">
          <span className="font-medium">Total Leads Imported:</span> <span className="tabular-nums">{leadCount}</span>
        </p>
      </SectionCard>

      <SectionCard title="Campaign Flow" actions={edit("campaign-flow", "Edit Flow")}>
        <ul className="m-0 list-none divide-y p-0">
          {c.enable_inmail && <FlowRow label="Send InMail" on detail={c.inmail_subject ? `Subject: ${c.inmail_subject}` : "No subject yet"} />}
          <FlowRow label="Connection Request" on={c.enable_connection_request !== false}>
            {note ? (
              <p className="mt-1 whitespace-pre-wrap break-words rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">{note}</p>
            ) : (
              <p className="text-sm text-muted-foreground">No custom message. Default connection request will be sent.</p>
            )}
          </FlowRow>
          {c.accept_incoming_requests && <FlowRow label="Accept Incoming Requests" on detail="Pending requests from leads are accepted." />}
          <FlowRow label="React to a Post" on={!!campaign.enable_react_to_post} detail={campaign.enable_react_to_post ? `${describeDelay(campaign.react_delay_days || 0, c.react_delay_hours ?? 1)} after reaching out` : undefined} />
          <FlowRow label="Endorse a Skill" on={!!campaign.enable_endorse_skill} detail={campaign.enable_endorse_skill ? `${describeDelay(campaign.endorse_delay_days || 1, c.endorse_delay_hours || 0)} after the connection is accepted` : undefined} />
          <FlowRow
            label="Withdraw Connection Request"
            on={campaign.enable_withdraw_request !== false}
            detail={campaign.enable_withdraw_request !== false ? `After ${describeDelay(campaign.withdraw_delay_days || 7, 0)} if still pending` : undefined}
          />
        </ul>

        <div className="mt-5 border-t pt-4">
          <h3 className="mb-3 text-sm font-semibold">Follow-Up Messages</h3>
          {written.length > 0 ? (
            <ol className="m-0 list-none space-y-2 p-0">
              {followUpMessages.map(
                (msg, index) =>
                  msg.message &&
                  msg.message.trim() !== "" && (
                    <li key={index} className="flex items-start gap-3 rounded-lg border bg-muted/30 p-3">
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{index + 1}</span>
                      <div className="min-w-0 flex-1">
                        <div className="mb-1 flex flex-wrap items-center gap-2">
                          <Tag>{describeDelay(msg.delay, msg.delay_hours || 0)} {index === 0 ? "after connecting" : "after the previous"}</Tag>
                          {msg.file_attachments && msg.file_attachments.length > 0 && (
                            <Tag>
                              <Paperclip className="size-3" aria-hidden /> {msg.file_attachments.length} attachment{msg.file_attachments.length !== 1 ? "s" : ""}
                            </Tag>
                          )}
                        </div>
                        <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-muted-foreground">{msg.message}</p>
                      </div>
                    </li>
                  ),
              )}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">No follow-up messages configured.</p>
          )}
        </div>
      </SectionCard>

      <SectionCard title="Schedule" actions={edit("schedule", "Edit Schedule")}>
        <dl className="grid gap-4 sm:grid-cols-2">
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Timezone</dt>
            <dd className="mt-1 text-sm">{campaign.schedule_timezone || "Not set (times are read as UTC)"}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-muted-foreground">Working Hours</dt>
            <dd className="mt-1 space-y-0.5 text-sm">
              {workingHoursLines === null ? (
                <p className="text-muted-foreground">Not set: the campaign runs around the clock, every day.</p>
              ) : workingHoursLines.length === 0 ? (
                <p className="text-danger-fg">No day is switched on, so nothing would be sent.</p>
              ) : (
                workingHoursLines.map((line) => <p key={line}>{line}</p>)
              )}
            </dd>
          </div>
        </dl>
      </SectionCard>
    </div>
  );
}
