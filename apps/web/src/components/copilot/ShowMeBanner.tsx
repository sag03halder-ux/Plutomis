"use client";

/**
 * "Show me" mode: when Pluto opens a screen with ?changed=field,field the page shows what changed and where to look. The server only built the link;
 * nothing here changes anything. Dismissing removes the parameter.
 */

import { useSearchParams } from "react-router-dom";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCopilotOptional } from "./CopilotProvider";

/** The names of the fields the link says changed (letters, digits and underscores only). */
export function useChangedFields(): string[] {
  const [params] = useSearchParams();
  return (params.get("changed") ?? "").split(",").map((s) => s.trim()).filter((s) => /^[a-z0-9_]{1,40}$/i.test(s));
}

const LABEL: Record<string, string> = {
  connection_note: "the connection note", follow_ups: "the follow-up messages", schedule: "the schedule", daily_limit: "the daily cap", name: "the name",
  lead_sheet: "the audience", linkedin_account_ids: "the senders", keywords: "the keywords", target_count: "the import size", message: "the text", subject: "the subject",
};

export function ShowMeBanner({ where, hint }: { where?: Record<string, string>; hint?: string }) {
  const changed = useChangedFields();
  const [, setParams] = useSearchParams();
  const copilot = useCopilotOptional();
  if (changed.length === 0) return null;
  const name = copilot?.name ?? "Pluto";
  const dismiss = () => setParams((p) => { const n = new URLSearchParams(p); n.delete("changed"); return n; }, { replace: true });
  return (
    <div role="status" data-testid="show-me-banner" className="flex items-start gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
      <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">{name} changed {changed.map((c) => LABEL[c] ?? c.replace(/_/g, " ")).join(", ")}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {hint ?? "Have a look and change anything you like."}
          {where && Object.keys(where).some((k) => changed.includes(k)) ? ` See the ${changed.filter((c) => where[c]).map((c) => where[c]).filter((v, i, a) => a.indexOf(v) === i).join(" and ")} tab.` : ""}
        </p>
      </div>
      <Button size="icon" variant="ghost" className="size-7 shrink-0" aria-label="Dismiss" onClick={dismiss}><X /></Button>
    </div>
  );
}

/** Which campaign tab holds each field, so the page can open the right one and the banner can name it. */
export const CAMPAIGN_FIELD_TAB: Record<string, string> = {
  connection_note: "campaign-flow", follow_ups: "campaign-flow", schedule: "schedule", daily_limit: "schedule", lead_sheet: "audience", linkedin_account_ids: "audience",
};
