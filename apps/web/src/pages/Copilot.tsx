"use client";

/**
 * Xupy as a full page. It is the chat of the old Content agent page (history on the left, one centered column, sticky composer) now with the
 * Xupy behind it: same conversation as the side panel (one store in CopilotProvider, one chat component), Xupy's face in the header and
 * next to its answers, and a Focus mode that hides the app sidebar and top bar so only the chat is on screen.
 */

import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useConversationUrlSync } from "@/components/copilot/useConversationUrlSync";
import { useQuery } from "@tanstack/react-query";
import { ClipboardCheck, Focus, History, Maximize, Minimize, MessageSquarePlus, PanelRightClose, Settings2, Shrink } from "lucide-react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { copilotApi } from "@/lib/api/copilot-api";
import { PlanCard } from "@/components/copilot/PlanCard";
import { CopilotHistory, CopilotView } from "@/components/copilot/CopilotView";
import { CopilotSideTabs } from "@/components/copilot/CopilotSideTabs";
import { CopilotAvatar } from "@/components/copilot/CopilotAvatar";
import { XupyUsage } from "@/components/copilot/XupyUsage";
import { useCopilot } from "@/components/copilot/CopilotProvider";
import { usePageTitle } from "@/components/ds/page-title";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { GuideLink } from "@/components/guides";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBrowserFullscreen } from "@/lib/browser-fullscreen";
import { conversationFromSearch } from "@/lib/copilot-layout";
import { isMac } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/** A plan opened from the approval inbox (?plan=...). */
function OpenedPlan({ id }: { id: string }) {
  const { workspaceId } = useWorkspace();
  const q = useQuery({ queryKey: ["copilot", workspaceId, "plan", id], queryFn: () => copilotApi.plan(id), enabled: !!workspaceId });
  if (q.isError) return <p className="mb-4 rounded-lg border px-4 py-3 text-sm text-muted-foreground">That plan was not found.</p>;
  if (!q.data) return null;
  return <div className="mb-4"><PlanCard planId={id} initial={q.data} /></div>;
}

function HeaderButton({ label, hint, onClick, pressed, children, className }: { label: string; hint?: string; onClick: () => void; pressed?: boolean; children: React.ReactNode; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className={cn("size-8", className)} aria-label={label} aria-pressed={pressed} onClick={onClick}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}{hint && <Kbd className="ml-2">{hint}</Kbd>}</TooltipContent>
    </Tooltip>
  );
}

export default function CopilotPage() {
  const { name, setTab, tab, chat, approvals, usage, focusMode, setFocusMode, returnTo, openPanel, briefingUnread } = usePageModel();
  const { workspaceId } = useWorkspace();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const fullscreen = useBrowserFullscreen();
  usePageTitle(name);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const mod = isMac() ? "⌘" : "Ctrl ";

  // deep links: ?tab=approvals | today | alerts, ?interview=, ?setup=, ?plan=, ?conversation=
  const tabParam = params.get("tab");
  const plan = params.get("plan");
  const interview = params.get("interview");
  const setup = params.get("setup");
  const paramConversation = conversationFromSearch(params.toString());
  useEffect(() => {
    if (interview) setTab("interview");
    else if (tabParam === "approvals") setTab("approvals");
    else if (tabParam === "alerts" || tabParam === "today" || setup) setTab("today");
    else setTab("chat");
    return () => setTab("chat");
  }, [tabParam, interview, setup, setTab]);
  useEffect(() => { if (tab !== "chat") setSideOpen(true); }, [tab]);

  // ?conversation=<id> opens that chat; the URL follows the chat you are in (see useConversationUrlSync)
  useConversationUrlSync({ workspaceId, paramConversation, chat, setParams });

  const dock = () => { openPanel("chat"); navigate(returnTo ?? "/"); };
  const toggleFocus = () => { if (focusMode) fullscreen.exit(); setFocusMode(!focusMode); };

  return (
    <div className={cn("mx-auto grid w-full max-w-6xl gap-6 px-4 pt-4 sm:px-6 sm:pt-6 grid-rows-[minmax(0,1fr)] lg:grid-cols-[15rem_minmax(0,1fr)]", focusMode ? "h-svh" : "h-[calc(100svh-5.5rem)]")} data-testid="copilot-page" data-focus={focusMode ? "true" : "false"}>
      {/* History (desktop) */}
      <aside className="hidden lg:block">
        <div className="h-full overflow-y-auto pb-4 pr-1"><CopilotHistory /></div>
      </aside>

      <section className="flex min-h-0 min-w-0 flex-col">
        <div className="mb-3 flex shrink-0 items-center gap-2">
          <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
            <Button variant="ghost" size="icon" className="size-8 shrink-0 lg:hidden" aria-label="History" onClick={() => setHistoryOpen(true)}><History /></Button>
            <SheetContent side="left" className="w-72">
              <SheetHeader className="text-left"><SheetTitle>Chats</SheetTitle><SheetDescription className="sr-only">Your previous conversations with {name}</SheetDescription></SheetHeader>
              <div className="mt-4"><CopilotHistory onPick={() => setHistoryOpen(false)} /></div>
            </SheetContent>
          </Sheet>
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <CopilotAvatar workspaceId={workspaceId} name={name} size={36} thinking={chat.busy} />
            <h1 className="min-w-0 truncate text-base font-semibold tracking-tight">{name}</h1>
            <XupyUsage usage={usage} variant="page" />
          </div>
          <Button variant="ghost" size="icon" className="size-8 shrink-0 lg:hidden" onClick={chat.newChat} aria-label="New chat"><MessageSquarePlus /></Button>
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="relative gap-1.5" onClick={() => setSideOpen(true)} aria-label="Briefing and approvals" data-tour="copilot-side">
                  <ClipboardCheck />
                  <span className="hidden md:inline">Briefing and approvals</span>
                  {(!!approvals?.total || briefingUnread) && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground" aria-label={approvals?.total ? `${approvals.total} waiting for you` : "A new briefing is ready"}>{approvals?.total ? (approvals.total > 99 ? "99+" : approvals.total) : ""}</span>}
                </Button>
              </TooltipTrigger>
              <TooltipContent>Briefing and approvals</TooltipContent>
            </Tooltip>
            <GuideLink slug="meet-copilot" variant="icon" />
            <HeaderButton label={focusMode ? "Exit focus mode" : "Focus mode"} hint={focusMode ? "Esc" : `${mod}.`} onClick={toggleFocus} pressed={focusMode} className={focusMode ? "bg-primary/10 text-primary" : undefined}>{focusMode ? <Shrink /> : <Focus />}</HeaderButton>
            {fullscreen.supported && <HeaderButton className="hidden sm:inline-flex" label={fullscreen.active ? "Leave browser full screen" : "Browser full screen"} onClick={fullscreen.toggle} pressed={fullscreen.active}>{fullscreen.active ? <Minimize /> : <Maximize />}</HeaderButton>}
            {returnTo && <HeaderButton className="hidden sm:inline-flex" label="Dock to the side panel" onClick={dock}><PanelRightClose /></HeaderButton>}
            <Tooltip>
              <TooltipTrigger asChild><Button asChild variant="ghost" size="icon" className="hidden size-8 sm:inline-flex"><Link to="/settings?tab=copilot" aria-label={`${name} settings`}><Settings2 /></Link></Button></TooltipTrigger>
              <TooltipContent>{name} settings</TooltipContent>
            </Tooltip>
          </div>
        </div>
        {/* a plan opened from the approval inbox sits at the head of the chat's scroll area: a capped box of its own cut the plan in half
            and left the lower half to an empty chat */}
        <div className="flex min-h-0 flex-1 flex-col" data-tour="copilot-chat"><CopilotView variant="page" top={plan ? <div data-testid="opened-plan" className="pt-1"><OpenedPlan id={plan} /></div> : undefined} /></div>
      </section>

      <CopilotSideTabs open={sideOpen} onOpenChange={(o) => { setSideOpen(o); if (!o) setTab("chat"); }} />
    </div>
  );
}

/** What the page reads from Xupy store, with the daily usage worked out. */
function usePageModel() {
  const c = useCopilot();
  return { ...c, usage: c.settings?.usage };
}
