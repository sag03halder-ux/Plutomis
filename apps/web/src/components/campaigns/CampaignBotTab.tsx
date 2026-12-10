"use client";

/**
 * The Bot tab of a campaign (replaces the AI Conversation tab). A campaign either uses the workspace bot or has its own.
 * Every setting shows where its value comes from (inherited, overridden, locked) with a reset to the inherited value.
 * Safety settings can only get stricter than the workspace. Save makes changes live; Advanced (collapsed) holds the summary, a test chat,
 * Performance and History. The platform checks the live bot by itself.
 *
 * The working level (Off, Suggest, Assist, Autopilot, under Safety) is the only on/off switch of the bot: there is no separate enable switch
 * (2026-11-18). The old "Enable AI Conversation" controls show only for a campaign that still uses the legacy AI reply (that switch on and no
 * bot setup of its own); the pause switch is at the top for every campaign.
 */

import { useState } from "react";
import { AlertCircleIcon, InboxIcon, TriangleAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { BehaviourFields } from "@/components/bot/BehaviourFields";
import { DraftBar, OptionCards, Section } from "@/components/bot/BotBits";
import { EffectiveSummary } from "@/components/bot/EffectiveSummary";
import { AssistPanel } from "@/components/bot/AssistPanel";
import { KnowledgePanel } from "@/components/bot/KnowledgePanel";
import { PerformancePanel } from "@/components/bot/PerformancePanel";
import { SafetyFields } from "@/components/bot/SafetyFields";
import { SandboxPanel } from "@/components/bot/SandboxPanel";
import { useBotWaiting } from "@/hooks/useBotQueue";
import { useAutonomyStatus } from "@/hooks/useBotAutonomy";
import { runningLine } from "@/components/bot/AssistPanel";
import { AutopilotPanel } from "@/components/bot/AutopilotPanel";
import { Link } from "react-router-dom";
import { VersionsPanel } from "@/components/bot/VersionsPanel";
import { BotAdvanced } from "@/components/bot/BotAdvanced";
import { useBotDraft } from "@/components/bot/useBotDraft";
import type { BotMode } from "@/lib/api/bot-api";
import AIConversationTab from "./AIConversationTab";
import BotPauseControl from "./BotPauseControl";
import type { Campaign } from "./CampaignHeader";


export default function CampaignBotTab({ campaign, setCampaign }: { campaign: Campaign; setCampaign?: (c: Campaign | ((prev: Campaign) => Campaign)) => void }) {
  const d = useBotDraft(campaign.id);
  const waiting = useBotWaiting(campaign.id);
  const [tab, setTab] = useState<string>("behaviour");
  const status = useAutonomyStatus(campaign.id);
  // the Autopilot tab is there while Autopilot is the saved level of this campaign (and its engine exists)
  const autopilotTab = !!d.meta?.autopilot_engine && status.data?.status.configured === "autopilot";

  if (d.configQuery.isError) {
    return (
      <div className="mt-6 space-y-6">
        <Alert variant="destructive">
          <AlertCircleIcon className="size-4" />
          <AlertTitle>We could not load the bot settings for this campaign</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            Your saved settings are safe. Try again.
            <Button variant="outline" size="sm" onClick={() => d.configQuery.refetch()}>Retry</Button>
          </AlertDescription>
        </Alert>
        <BotPauseControl campaignId={campaign.id} />
      </div>
    );
  }

  const loading = d.configQuery.isPending || !d.draft || !d.server;
  const canEdit = d.permissions?.can_edit_campaign ?? false;
  const ctx = d.draft
    ? { scope: "campaign" as const, campaignId: campaign.id, draft: d.draft, update: d.update, canEdit, errors: d.errors, canChangeDisclosure: d.permissions?.role === "owner" || d.permissions?.role === "admin" }
    : null;
  const legacy = d.effective?.legacy ?? null;
  // still on the legacy AI reply: the old switch is on and the campaign has no bot setup of its own (campaign-bot-route.ts on the server)
  const isLegacy = !!d.server && !d.server.exists && Boolean(legacy?.live_loop_enabled);
  const botOff = !isLegacy && d.effective?.fields.autonomy_level.value === "off";

  return (
    <div className="mt-6 space-y-6">
      {loading ? (
        <div className="space-y-4"><Skeleton className="h-28 w-full" /><Skeleton className="h-10 w-96" /><Skeleton className="h-64 w-full" /></div>
      ) : (
        <>
          <Section
            title="Bot for this campaign"
            description="Answers replies and books meetings for this campaign. Settings marked Inherited follow the workspace bot."
          >
            <OptionCards<BotMode>
              name="bot-mode"
              legend="Which bot this campaign uses"
              columns={2}
              value={d.draft!.mode}
              disabled={!canEdit}
              onChange={(m) => d.update({ mode: m })}
              options={[
                { value: "inherit", label: "Use the workspace bot", summary: "Persona, goal, tone, knowledge and hours come from the workspace. You can still lower autonomy and limits." },
                { value: "own", label: "This campaign has its own bot", summary: "Its own persona, goal and knowledge set, for example its own SOP. Safety limits still cannot be looser than the workspace." },
              ]}
            />
            {!canEdit && <p className="text-sm text-muted-foreground" role="note">You can read these settings but not change them.</p>}
          </Section>

          {(waiting.data?.drafts ?? 0) + (waiting.data?.handoffs ?? 0) > 0 && (
            <Alert>
              <InboxIcon className="size-4" />
              <AlertTitle>
                {waiting.data!.drafts > 0 ? `${waiting.data!.drafts} draft${waiting.data!.drafts === 1 ? "" : "s"} waiting for you` : ""}
                {waiting.data!.drafts > 0 && waiting.data!.handoffs > 0 ? " and " : ""}
                {waiting.data!.handoffs > 0 ? `${waiting.data!.handoffs} handoff${waiting.data!.handoffs === 1 ? "" : "s"}` : ""}
              </AlertTitle>
              <AlertDescription>
                Nothing is sent until you approve it.{" "}
                <Link className="font-medium text-primary underline underline-offset-2" to={`/bot/review?campaign=${encodeURIComponent(campaign.id)}${waiting.data!.drafts === 0 ? "&tab=handoffs" : ""}`}>
                  Open the review queue
                </Link>
              </AlertDescription>
            </Alert>
          )}

          <AutoSendStatus campaignId={campaign.id} onOpen={() => setTab("assist")} />

          <BotPauseControl campaignId={campaign.id} />

          {botOff && (
            <Alert data-testid="bot-off">
              <TriangleAlertIcon className="size-4" />
              <AlertTitle>The bot is off for this campaign</AlertTitle>
              <AlertDescription>
                Replies are not answered or drafted.{" "}
                <button type="button" className="font-medium text-primary underline underline-offset-2" onClick={() => setTab("safety")}>Choose Suggest, Assist or Autopilot under Safety</button>{" "}
                to turn it on.
              </AlertDescription>
            </Alert>
          )}

          {isLegacy && (
            <Alert data-testid="bot-legacy">
              <TriangleAlertIcon className="size-4" />
              <AlertTitle>This campaign still replies with its legacy AI settings</AlertTitle>
              <AlertDescription>
                Save a setting on this tab, or turn the legacy switch below off, to move the campaign to the bot. It then works at the level chosen under Safety.
              </AlertDescription>
            </Alert>
          )}

          <Tabs value={tab === "autopilot" && !autopilotTab ? "behaviour" : tab} onValueChange={setTab}>
            <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <TabsList className="h-auto w-max min-w-full justify-start sm:w-auto sm:min-w-0">
              <TabsTrigger value="behaviour" className="h-9 shrink-0">Behaviour</TabsTrigger>
              <TabsTrigger value="knowledge" className="h-9 shrink-0">Knowledge</TabsTrigger>
              <TabsTrigger value="safety" className="h-9 shrink-0">Safety</TabsTrigger>
              <TabsTrigger value="assist" className="h-9 shrink-0">Assist</TabsTrigger>
              {autopilotTab && <TabsTrigger value="autopilot" className="h-9 shrink-0">Autopilot</TabsTrigger>}
            </TabsList>
            </div>
            <TabsContent value="behaviour" className="mt-4">
              <BehaviourFields ctx={ctx!} effective={d.effective} meta={d.meta} />
            </TabsContent>
            <TabsContent value="knowledge" className="mt-4">
              <KnowledgePanel campaignId={campaign.id} draft={d.draft!} update={d.update} effective={d.effective} canEdit={canEdit} canPreview={canEdit} />
            </TabsContent>
            <TabsContent value="safety" className="mt-4">
              <SafetyFields ctx={ctx!} effective={d.effective} meta={d.meta} />
            </TabsContent>
            <TabsContent value="assist" className="mt-4">
              <AssistPanel campaignId={campaign.id} canManage={d.permissions?.role === "owner" || d.permissions?.role === "admin"} canMark={canEdit} />
            </TabsContent>
            {autopilotTab && (
              <TabsContent value="autopilot" className="mt-4">
                <AutopilotPanel campaignId={campaign.id} canManage={d.permissions?.role === "owner" || d.permissions?.role === "admin"} />
              </TabsContent>
            )}
          </Tabs>
          <BotAdvanced
            tabs={[
              { value: "summary", label: "Summary", content: <EffectiveSummary effective={d.effective} loading={d.effectiveQuery.isPending} /> },
              { value: "try", label: "Try your bot", content: <SandboxPanel campaignId={campaign.id} canRun={canEdit} canEditCases={canEdit} /> },
              { value: "performance", label: "Performance", content: <PerformancePanel campaignId={campaign.id} /> },
              { value: "history", label: "History", content: <VersionsPanel campaignId={campaign.id} config={d.server} actions={d.actions} canEdit={canEdit} unsavedChanges={d.changes} /> },
            ]}
          />
          <DraftBar changes={d.changes} waiting={d.waiting} saving={d.saving} canEdit={canEdit} onSave={() => void d.save()} onDiscard={d.discard} className="bottom-20" />
        </>
      )}
      {isLegacy && <LegacySection campaign={campaign} setCampaign={setCampaign} />}
    </div>
  );
}

/** One line on the campaign's Bot tab: does this campaign send by itself, and how much of today's limit is used. */
function AutoSendStatus({ campaignId, onOpen }: { campaignId: string; onOpen: () => void }) {
  const q = useAutonomyStatus(campaignId);
  if (!q.data) return null;
  const s = q.data.status;
  if (s.configured !== "assist" && !(s.configured === "autopilot" && s.autopilot?.engine_on)) return null;
  const line = runningLine(s);
  const c = s.caps.auto_sends.campaign;
  return (
    <Alert data-testid="auto-send-status">
      <InboxIcon className="size-4" />
      <AlertTitle>{line.tone === "ok" ? "Auto-send is on for this campaign" : line.tone === "neutral" ? "Auto-send is getting ready for this campaign" : "Auto-send is on hold for this campaign"}</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {line.text}
        {c && <span>Today: {c.used} of {c.limit} automatic replies.</span>}
        <button type="button" className="font-medium text-primary underline underline-offset-2" onClick={onOpen}>Open the Assist tab</button>
      </AlertDescription>
    </Alert>
  );
}

/** The old AI Conversation controls, only for a campaign that still uses the legacy AI reply. */
function LegacySection({ campaign, setCampaign }: { campaign: Campaign; setCampaign?: (c: Campaign | ((prev: Campaign) => Campaign)) => void }) {
  return (
    <section aria-labelledby="legacy-ai-heading" className="rounded-xl border border-dashed bg-muted/20 p-4 sm:p-5">
      <div className="space-y-1">
        <h2 id="legacy-ai-heading" className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight">
          Legacy AI replies
          <Badge variant="default">Live today</Badge>
        </h2>
        <p className="text-sm text-muted-foreground">
          This campaign still uses the old AI replies with these settings. Turning the switch off moves it to the bot above, at the level chosen under Safety.
        </p>
      </div>
      <div className="-mt-2">
        <AIConversationTab campaign={campaign} setCampaign={setCampaign} />
      </div>
    </section>
  );
}
