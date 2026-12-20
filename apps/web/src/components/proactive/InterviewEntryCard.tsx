"use client";

/**
 * The "Set me up" card for a workspace that has nothing yet (no business profile and no campaign). It starts, or resumes, the guided interview in the
 * Pluto panel. "Not now" hides it on this device; the setup score still lists the steps.
 */

import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ds";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useInterviewQuery, useSetupQuery } from "@/hooks/useProactive";
import { useCopilotOptional } from "@/components/copilot/CopilotProvider";

const keyFor = (ws: string | null) => `gp.interview-card.${ws}`;
const read = (ws: string | null) => { try { return localStorage.getItem(keyFor(ws)) === "1"; } catch { return false; } };

export function InterviewEntryCard() {
  const { workspaceId } = useWorkspace();
  const setup = useSetupQuery();
  const iv = useInterviewQuery();
  const copilot = useCopilotOptional();
  const [hidden, setHidden] = useState(() => read(workspaceId));
  const s = setup.data;
  const empty = !!s && s.items.find((i) => i.key === "business_profile")?.state === "todo" && s.items.find((i) => i.key === "campaign")?.state === "todo";
  const inProgress = iv.data?.interview && iv.data.interview.status !== "finished";
  if (!copilot || copilot.disabled || hidden || (!empty && !inProgress) || copilot.settings?.role === "viewer") return null;
  const name = copilot.name;
  return (
    <SectionCard
      title="Let me set you up"
      description={inProgress ? `You started an interview with ${name}. Pick up where you left off.` : `${name} asks six short questions about your company and how you sell, then prepares drafts for you to review.`}
      actions={<Button size="sm" variant="ghost" onClick={() => { try { localStorage.setItem(keyFor(workspaceId), "1"); } catch { /* storage is blocked: the card just comes back */ } setHidden(true); }}>Not now</Button>}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-[1_1_18rem] text-sm text-muted-foreground">You answer in your own words and can skip anything. You get a draft SOP, Business Profile fields to review and a starter campaign plan. Nothing is applied or started for you.</p>
        <Button onClick={() => copilot.openPanel("interview")}><Sparkles /> {inProgress ? "Continue the interview" : "Start the interview"}</Button>
      </div>
    </SectionCard>
  );
}
