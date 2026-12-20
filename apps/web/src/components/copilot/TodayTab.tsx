"use client";

/** Pluto panel's "Briefing" tab: today's briefing, alerts and opportunities, the setup checklist and the way into the setup interview. */

import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ds";
import { BriefingBlock } from "@/components/proactive/BriefingBlock";
import { AlertsBlock } from "@/components/proactive/AlertsBlock";
import { SetupScoreBlock } from "@/components/proactive/SetupScoreBlock";
import { useInterviewQuery } from "@/hooks/useProactive";
import { useCopilot } from "./CopilotProvider";

export function TodayTab({ onNavigate }: { onNavigate?: () => void }) {
  const { name, openPanel, settings } = useCopilot();
  const iv = useInterviewQuery();
  const inProgress = iv.data?.interview && iv.data.interview.status !== "finished";
  const canInterview = settings?.role !== "viewer";
  return (
    <div className="space-y-4 p-4" data-testid="copilot-today-tab">
      <BriefingBlock variant="panel" onNavigate={onNavigate} />
      <AlertsBlock onNavigate={onNavigate} />
      <SetupScoreBlock variant="panel" onNavigate={onNavigate} />
      {canInterview && (
        <SectionCard title="Set me up" description={`${name} interviews you and prepares drafts. Nothing is applied.`} actions={<Button size="sm" variant="outline" onClick={() => openPanel("interview")}><Sparkles /> {inProgress ? "Continue" : "Start"}</Button>}>
          <p className="text-sm text-muted-foreground">{inProgress ? "You have an interview in progress." : "Six short steps: your company, your audience, how you sell, red lines and tone, your voice and your meeting preferences."}</p>
        </SectionCard>
      )}
    </div>
  );
}
