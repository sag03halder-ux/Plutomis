"use client";

/**
 * The Campaign Flow tab: the sequence of actions a campaign runs, shown as a timeline. This file owns the state, the
 * effects and the handlers (what is saved, and when). The pieces on screen live in ./flow/*, and the pure rules
 * (default steps, merging saved settings, the payload) in ./flow/flow-model.ts.
 */
import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { EmptyState } from "@/components/ds/EmptyState";
import { getEffectiveCampaignType, getCampaignTypeInfo, isInboundCampaignType, filterFlowStepsByCampaignType } from "@/lib/leadSheetType";
import FollowUpMessagesModal from "./FollowUpMessagesModal";
import EmailFollowUpMessagesModal from "./EmailFollowUpMessagesModal";
import { campaignsApi, accountsApi } from "@/lib/api";
import type { Campaign, CampaignAccount } from "./CampaignHeader";
import {
  buildDefaultSteps,
  buildFlowPayload,
  countStepsOn,
  isPremiumLike as accountIsPremiumLike,
  mergeSavedSteps,
  parseList,
  payloadToCampaignPatch,
  stepStatus,
  stepSummary,
  type FlowStep,
} from "./flow/flow-model";
import { StepCard, StepTimeline } from "./flow/StepTimeline";
import { FlowHeader, FlowSkeleton, type SaveState } from "./flow/FlowHeader";
import { InlineNotice } from "./flow/FlowParts";
import { DelayFields, WithdrawField } from "./flow/TimingFields";
import { FollowUpChannels } from "./flow/FollowUpChannels";
import { FollowUpReviewButton } from "./FollowUpReviewDialog";
import { InMailPanel } from "./flow/InMailPanel";
import { ConnectionNoteDialog } from "./flow/ConnectionNoteDialog";

export type { FlowStep, FlowStepSettings } from "./flow/flow-model";

interface LeadSheetLike {
  id: string;
  type?: string;
  source_type?: string;
}

interface AccountLike extends Partial<CampaignAccount> {
  is_premium?: boolean;
  workspace_id?: string;
}

export default function CampaignFlowTab({
  campaign,
  setCampaign,
  account,
  flowSteps: parentFlowSteps,
  setFlowSteps: parentSetFlowSteps,
  onFlowStepsChange,
  leadSheet,
}: {
  campaign: Campaign & Record<string, any>;
  setCampaign: (updater: (prev: any) => any) => void;
  account?: AccountLike | null;
  flowSteps: FlowStep[];
  setFlowSteps: React.Dispatch<React.SetStateAction<FlowStep[]>>;
  onFlowStepsChange?: (steps: FlowStep[]) => void;
  leadSheet?: LeadSheetLike | null;
}) {
  const [showConnectionConfig, setShowConnectionConfig] = useState(false);
  const [showFollowUpConfig, setShowFollowUpConfig] = useState(false);
  const [showEmailFollowUpConfig, setShowEmailFollowUpConfig] = useState(false);
  const [followUpMessages, setFollowUpMessages] = useState<any[]>([]);
  const [emailAccounts, setEmailAccounts] = useState<any[]>([]);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isInitializedRef = useRef(false);

  useEffect(
    () => () => {
      if (savedTimer.current) clearTimeout(savedTimer.current);
    },
    [],
  );

  // Load email accounts once for the modal selector.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const workspaceId =
          account?.workspace_id || campaign?.workspace_id || (typeof window !== "undefined" ? localStorage.getItem("current_workspace_id") : null);
        if (!workspaceId) return;
        const { data } = await accountsApi.listEmailAccounts(workspaceId);
        if (cancelled) return;
        const list = Array.isArray(data) ? data : Array.isArray((data as any)?.data) ? (data as any).data : [];
        setEmailAccounts(list);
      } catch (err) {
        console.error("Error loading email accounts:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account?.workspace_id, campaign?.workspace_id]);

  // Hydrate parent-managed follow_up_messages into local state for the modal.
  useEffect(() => {
    if (!campaign) return;
    try {
      const raw = campaign.follow_up_messages;
      const parsed = Array.isArray(raw) ? raw : typeof raw === "string" ? JSON.parse(raw || "[]") : [];
      if (Array.isArray(parsed) && parsed.length > 0) {
        setFollowUpMessages(parsed.map((m: any, i: number) => ({ ...m, id: m.id ?? `fu-${i}` })));
      } else {
        setFollowUpMessages([{ id: `fu-0`, delay: 1, message: "", isActive: true }]);
      }
    } catch (e) {
      console.error("Failed to parse follow_up_messages from campaign", e);
      setFollowUpMessages([{ id: `fu-0`, delay: 1, message: "", isActive: true }]);
    }
  }, [campaign]);

  // Build the default step list and merge with persisted flow_settings.
  useEffect(() => {
    if (!campaign) return;
    const merged = mergeSavedSteps(buildDefaultSteps(campaign), campaign.flow_settings);
    const effectiveType = getEffectiveCampaignType(campaign, leadSheet);
    const filtered = filterFlowStepsByCampaignType(merged as any, effectiveType) as FlowStep[];
    parentSetFlowSteps(filtered);
    isInitializedRef.current = true;
  }, [campaign?.id, campaign?.source_type, campaign?.lead_sheet_type, campaign?.flow_settings, leadSheet?.id, leadSheet?.source_type, leadSheet?.type]);

  // campaignsApi.update never throws: it returns { error }. The try/catch blocks below never caught
  // anything, so a failed save looked saved (modal closed, toggle on) and the campaign started unconfigured.
  const saveToCampaign = async (payload: Record<string, unknown>, failure: string): Promise<boolean> => {
    const { error } = await campaignsApi.update(campaign.id, payload as any);
    if (error) {
      toast.error(failure, { description: error.message });
      return false;
    }
    return true;
  };

  const persistFlowSteps = async (steps: FlowStep[]) => {
    if (!campaign?.id) return;
    if (savedTimer.current) clearTimeout(savedTimer.current);
    setSaveState("saving");
    try {
      const updatePayload = buildFlowPayload(steps);
      if (!(await saveToCampaign(updatePayload, "Couldn't save the campaign flow"))) {
        setSaveState("idle");
        return;
      }
      // Local campaign state uses the API's snake_case keys. PreviewTab and CampaignDetails save/start read these,
      // so camelCase keys here left them stale and Start could overwrite the toggles with old values.
      setCampaign((prev: any) => ({ ...prev, ...payloadToCampaignPatch(updatePayload) }));
      onFlowStepsChange?.(steps);
      setSaveState("saved");
      savedTimer.current = setTimeout(() => setSaveState("idle"), 2500);
    } catch (err) {
      console.error("Failed to update campaign flow settings:", err);
      setSaveState("idle");
    }
  };

  /** Apply a change to the steps; when `persist` is set, save it. Same order of effects as before the redesign. */
  const applySteps = (mapper: (prev: FlowStep[]) => FlowStep[], persist: boolean) => {
    parentSetFlowSteps((prev) => {
      const updated = mapper(prev);
      if (isInitializedRef.current) {
        onFlowStepsChange?.(updated);
        if (persist) void persistFlowSteps(updated);
      }
      return updated;
    });
  };

  const handleStepToggle = (stepId: FlowStep["id"]) =>
    applySteps((prev) => prev.map((step) => (step.id === stepId && !step.isRequired ? { ...step, isActive: !step.isActive } : step)), true);

  const handleNumericSettingChange = (stepId: FlowStep["id"], field: "days" | "hours", value: string) => {
    const parsed = parseInt(value, 10) || 0;
    applySteps((prev) => prev.map((step) => (step.id === stepId ? { ...step, settings: { ...(step.settings || {}), [field]: parsed } } : step)), true);
  };

  const handleInMailSubjectChange = (msg: string) => {
    applySteps((prev) => prev.map((s) => (s.id === "send_inmail" ? { ...s, settings: { ...(s.settings || {}), inmail_subject: msg } } : s)), false);
    setCampaign((prev: any) => ({ ...prev, inmail_subject: msg }));
  };

  const handleInMailBodyChange = (msg: string) => {
    setCampaign((prev: any) => ({ ...prev, inmail_body: msg }));
  };

  const handleSaveInMail = async (): Promise<boolean> => {
    try {
      if (!(await saveToCampaign({ inmailSubject: campaign.inmail_subject || "", inmailBody: campaign.inmail_body || "" }, "Couldn't save the InMail"))) return false;
      setCampaign((prev: any) => ({ ...prev, inmail_subject: campaign.inmail_subject || "", inmail_body: campaign.inmail_body || "" }));
      return true;
    } catch (err) {
      console.error("Failed to save InMail", err);
      return false;
    }
  };

  const handleSaveConnectionNote = async (message: string) => {
    try {
      if (!(await saveToCampaign({ messageTemplate: message }, "Couldn't save the connection note"))) return;
      setShowConnectionConfig(false);
      setCampaign((prev: any) => ({ ...prev, message_template: message }));
    } catch (err) {
      console.error("Failed to save connection note:", err);
    }
  };

  const handleSaveAllFollowUps = async (messagesToSave: any[]) => {
    try {
      // Strip the temporary React `id` field before persisting.
      const stripped = messagesToSave.map(({ id: _id, ...rest }) => rest);

      // Mirror agency: also stash messages inside flow_settings so they show up in the per-step subview.
      let flowSettingsArr: any[] = [];
      const raw = campaign.flow_settings;
      try {
        flowSettingsArr = typeof raw === "string" ? JSON.parse(raw || "[]") : Array.isArray(raw) ? raw : [];
      } catch {
        flowSettingsArr = [];
      }
      const updatedFlowSettings = flowSettingsArr.map((step) =>
        step.id === "follow_up" ? { ...step, settings: { ...(step.settings || {}), messages: messagesToSave } } : step,
      );

      if (!(await saveToCampaign({ followUpMessages: stripped, flowSettings: JSON.stringify(updatedFlowSettings) }, "Couldn't save the follow-up messages"))) return;

      parentSetFlowSteps((prev) =>
        prev.map((step) => (step.id === "follow_up" ? { ...step, settings: { ...(step.settings || {}), messages: messagesToSave } } : step)),
      );

      setCampaign((prev: any) => ({ ...prev, follow_up_messages: messagesToSave, flow_settings: JSON.stringify(updatedFlowSettings) }));
      setFollowUpMessages(messagesToSave);
      setShowFollowUpConfig(false);
    } catch (err) {
      console.error("Failed to save follow-up messages:", err);
    }
  };

  const handleSaveEmailFollowUps = async (messagesToSave: any[]) => {
    try {
      const stripped = messagesToSave.map(({ id: _id, ...rest }) => rest);
      if (!(await saveToCampaign({ emailFollowUpMessages: stripped }, "Couldn't save the email follow-ups"))) return;
      setCampaign((prev: any) => ({ ...prev, email_follow_up_messages: messagesToSave }));
      setShowEmailFollowUpConfig(false);
    } catch (err) {
      console.error("Failed to save email follow-ups:", err);
    }
  };

  const handleToggleEmail = async (checked: boolean) => {
    setCampaign((prev: any) => ({ ...prev, enable_email: checked }));
    try {
      if (!(await saveToCampaign({ enableEmail: checked }, "Couldn't update email follow-up"))) {
        setCampaign((prev: any) => ({ ...prev, enable_email: !checked }));
      }
    } catch (err) {
      console.error("Failed to update enable_email", err);
    }
  };

  if (!campaign) {
    return (
      <div className="mt-8">
        <EmptyState title="Campaign not loaded." description="Open the campaign again to edit its flow." />
      </div>
    );
  }

  const effectiveType = getEffectiveCampaignType(campaign, leadSheet);
  const typeInfo = getCampaignTypeInfo(effectiveType);
  const inbound = isInboundCampaignType(effectiveType);
  const premium = accountIsPremiumLike(account);
  const { on, total } = countStepsOn(parentFlowSteps);
  const emailAddress = (() => {
    const chosen = emailAccounts.find((a) => (a.id || a.$id) === campaign.email_account_id);
    return chosen ? chosen.email_address || chosen.name || null : null;
  })();

  return (
    <div className="mt-6 space-y-5 sm:mt-8 sm:space-y-6">
      <FlowHeader
        title={inbound ? "Accept Invitation & Follow Up" : "Campaign Flow"}
        subtitle={inbound ? "Configure how incoming connection requests are handled" : "Configure the sequence of actions for this campaign"}
        typeLabel={typeInfo.label}
        typeDescription={typeInfo.description}
        accountName={account?.account_name}
        accountPicture={account?.profile_picture_url}
        showAccount={!inbound}
        on={on}
        total={total}
        saveState={saveState}
      />

      {parentFlowSteps.length === 0 ? (
        <FlowSkeleton />
      ) : (
        <StepTimeline>
          {parentFlowSteps.map((step, i) => {
            const isConnection = step.id === "connection";
            const isFollowUp = step.id === "follow_up";
            const isPremiumLocked = !!step.premiumRequired && !premium;
            const status = stepStatus(step, isPremiumLocked);
            const lockId = `lock-${step.id}`;
            const note = typeof campaign.message_template === "string" ? campaign.message_template.trim() : "";

            const controls = isFollowUp ? null : (
              <>
                {isConnection && step.isActive && (
                  <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={() => setShowConnectionConfig(true)} disabled={isPremiumLocked} aria-label="Configure the connection note">
                    Configure
                  </Button>
                )}
                {!step.isRequired && (
                  <span className="grid size-11 place-items-center sm:size-auto">
                    <Switch
                      checked={step.isActive}
                      aria-label={step.title}
                      aria-describedby={isPremiumLocked ? lockId : undefined}
                      onCheckedChange={() => {
                        if (isPremiumLocked && !isConnection) return;
                        handleStepToggle(step.id);
                      }}
                      disabled={isConnection ? step.isRequired : step.isRequired || isPremiumLocked}
                    />
                  </span>
                )}
              </>
            );

            return (
              <StepCard
                key={step.id}
                id={step.id}
                position={i + 1}
                icon={step.icon}
                title={step.title}
                description={step.description}
                status={status}
                isLast={i === parentFlowSteps.length - 1}
                controls={controls}
              >
                {isPremiumLocked && (
                  <InlineNotice tone="warning" icon="lock" id={lockId} className="mt-3">
                    <p>
                      {isConnection ? "Connection notes restricted to Premium" : "Requires LinkedIn Premium account"}
                      {". "}
                      <Link to="/accounts" className="font-medium underline underline-offset-2">
                        Manage accounts
                      </Link>
                    </p>
                  </InlineNotice>
                )}

                {isConnection && step.isActive && (
                  <div className="mt-3 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
                    {note ? (
                      <>
                        <p className="mb-1 text-xs font-medium text-muted-foreground">Your note</p>
                        <p className="line-clamp-3 whitespace-pre-wrap break-words">{note}</p>
                      </>
                    ) : (
                      <p className="text-muted-foreground">{stepSummary(step, campaign)}</p>
                    )}
                  </div>
                )}

                {step.id === "accept_incoming" && step.isActive && <p className="mt-3 rounded-lg bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground">{stepSummary(step, campaign)}</p>}

                {step.id === "react_post" && step.isActive && (
                  <DelayFields step={step} title="React to post timing" daysFallback={0} hoursFallback={1} after="after reaching out" onChange={(f, v) => handleNumericSettingChange("react_post", f, v)} />
                )}

                {step.id === "endorse_skill" && step.isActive && (
                  <DelayFields step={step} title="Endorse after" daysFallback={0} hoursFallback={0} after="after the connection is accepted" onChange={(f, v) => handleNumericSettingChange("endorse_skill", f, v)} />
                )}

                {step.id === "withdraw_request" && step.isActive && <WithdrawField step={step} onChange={(v) => handleNumericSettingChange("withdraw_request", "days", v)} />}

                {step.id === "send_inmail" && step.isActive && (
                  <InMailPanel
                    campaign={campaign}
                    account={account}
                    premium={premium}
                    onSubjectChange={handleInMailSubjectChange}
                    onBodyChange={handleInMailBodyChange}
                    onSave={handleSaveInMail}
                  />
                )}

                {isFollowUp && (
                  <FollowUpChannels
                    linkedInMessages={followUpMessages}
                    emailMessages={parseList(campaign.email_follow_up_messages)}
                    emailEnabled={!!campaign.enable_email}
                    emailAccountLabel={emailAddress}
                    onConfigureLinkedIn={() => setShowFollowUpConfig(true)}
                    onConfigureEmail={() => setShowEmailFollowUpConfig(true)}
                    onToggleEmail={handleToggleEmail}
                  />
                )}

                {isFollowUp && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed p-3">
                    <p className="min-w-0 text-xs text-muted-foreground">AI written follow-ups that wait for your approval appear here before they are sent.</p>
                    <FollowUpReviewButton campaignId={campaign?.id} />
                  </div>
                )}
              </StepCard>
            );
          })}
        </StepTimeline>
      )}

      <ConnectionNoteDialog open={showConnectionConfig} onOpenChange={setShowConnectionConfig} campaign={campaign} account={account} onSave={handleSaveConnectionNote} />

      <FollowUpMessagesModal open={showFollowUpConfig} onOpenChange={setShowFollowUpConfig} initialMessages={followUpMessages} onSave={handleSaveAllFollowUps} account={account ?? undefined} campaignId={campaign?.id} />

      <EmailFollowUpMessagesModal
        open={showEmailFollowUpConfig}
        onOpenChange={setShowEmailFollowUpConfig}
        initialMessages={campaign.email_follow_up_messages || []}
        onSave={handleSaveEmailFollowUps}
        account={account ?? undefined}
        campaign={campaign as any}
        emailAccounts={emailAccounts}
        setCampaign={setCampaign}
      />
    </div>
  );
}
