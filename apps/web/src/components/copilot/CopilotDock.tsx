"use client";

/**
 * Pluto side panel: opens from the header button and Ctrl or Cmd + J on every page, sits beside the page so you keep working, keeps the conversation
 * while you navigate, and can be popped out to the full page. On a phone it covers the screen.
 */

import { useNavigate } from "react-router-dom";
import { Maximize2, Sparkles, X } from "lucide-react";
import { copilotPageUrl } from "@/lib/copilot-layout";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { useCopilot } from "./CopilotProvider";
import { CopilotView } from "./CopilotView";
import { PlutoUsage } from "./PlutoUsage";

export function CopilotDock() {
  const { panelOpen, closePanel, name, settings, chat } = useCopilot();
  const navigate = useNavigate();
  if (!panelOpen) return null;
  const small = typeof window !== "undefined" && window.matchMedia?.("(max-width: 1023px)").matches;
  return (
    <aside
      role="complementary"
      aria-label={name}
      data-testid="copilot-panel"
      className="fixed inset-0 z-40 flex flex-col bg-background lg:sticky lg:inset-auto lg:top-0 lg:z-auto lg:h-svh lg:w-[26rem] lg:shrink-0 lg:border-l xl:w-[28rem]"
      onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest?.("[role=dialog],[role=listbox],[role=menu]")) closePanel(); }}
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
        <span className="flex size-6 items-center justify-center rounded-full bg-primary/10 text-primary"><Sparkles className="size-3.5" /></span>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</h2>
        <PlutoUsage usage={settings?.usage} variant="panel" />
        <Tooltip>
          <TooltipTrigger asChild><Button size="icon" variant="ghost" className="size-7" aria-label="Open full screen" data-testid="copilot-expand" onClick={() => { closePanel(); navigate(copilotPageUrl(chat.conversationId)); }}><Maximize2 /></Button></TooltipTrigger>
          <TooltipContent>Open full screen</TooltipContent>
        </Tooltip>
        <Button size="icon" variant="ghost" className="size-7" aria-label={`Close ${name}`} onClick={closePanel}><X /></Button>
      </div>
      <CopilotView variant="panel" onNavigate={small ? closePanel : undefined} />
    </aside>
  );
}
