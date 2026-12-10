"use client";

/** Briefing and approvals beside the full page chat (a slide-over): the same tabs as in the side panel, opened from the page header. */

import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { useCopilot } from "./CopilotProvider";
import { ApprovalsTab } from "./ApprovalsTab";
import { TodayTab } from "./TodayTab";
import { InterviewWizard } from "./InterviewWizard";

export function CopilotSideTabs({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { name, tab, setTab, approvals, briefingUnread } = useCopilot();
  const shown = tab === "approvals" ? "approvals" : tab === "interview" ? "interview" : "today";
  const tabs = [{ id: "today" as const, label: "Briefing" }, { id: "approvals" as const, label: "Approvals" }];
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-[26rem]" data-testid="copilot-side-tabs">
        <SheetHeader className="space-y-0 px-4 pb-0 pt-4 text-left">
          <SheetTitle className="text-base">{name}: briefing and approvals</SheetTitle>
          <SheetDescription className="sr-only">Today's briefing and the things waiting for your approval</SheetDescription>
        </SheetHeader>
        <div role="tablist" aria-label={`${name} sections`} className="mt-2 flex gap-1 border-b px-3">
          {tabs.map((t) => {
            const on = shown === t.id || (t.id === "today" && shown === "interview");
            return (
              <button key={t.id} type="button" role="tab" aria-selected={on} onClick={() => setTab(t.id)} className={cn("-mb-px flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm transition-colors", on ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t.label}
                {t.id === "today" && briefingUnread && <span className="size-1.5 rounded-full bg-primary" aria-label="A new briefing is ready" />}
                {t.id === "approvals" && !!approvals?.total && <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 text-primary-foreground tabular-nums" aria-label={`${approvals.total} waiting`}>{approvals.total}</span>}
              </button>
            );
          })}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {shown === "approvals" ? <ApprovalsTab onNavigate={() => onOpenChange(false)} /> : shown === "interview" ? (
            <>
              <div className="border-b px-3 py-2"><Button size="sm" variant="ghost" className="h-7" onClick={() => setTab("today")}><ArrowLeft /> Back to the briefing</Button></div>
              <InterviewWizard onClose={() => setTab("today")} />
            </>
          ) : <TodayTab onNavigate={() => onOpenChange(false)} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
