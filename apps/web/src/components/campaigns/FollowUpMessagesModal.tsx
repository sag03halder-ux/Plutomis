"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { MessageSquare, Plus } from "lucide-react";
import LexicalMessageEditor from "./LexicalMessageEditor";
import { MessageTemplate } from "@/api/entities";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModalShell } from "./flow/ModalShell";
import { SequenceRail } from "./flow/SequenceRail";
import { FollowUpDelay } from "./flow/DelayFields";
import { AttachFiles } from "@/components/attachments/AttachFiles";
import { attachmentsFromTemplate, type AttachmentRef } from "@/lib/message-attachments";
import { InlineNotice } from "./flow/FlowParts";
import { SopModePanel, type FollowUpMode } from "./flow/SopModePanel";
import { GoalBanner, goalSaveReason } from "./flow/GoalNotices";
import { stepsNeedingGoal } from "@/lib/follow-up-goal";
import { describeDelay, plural } from "./flow/flow-model";

export interface FollowUpAttachment {
  bucketId: string;
  fileId: string;
  name: string;
  mimeType: string;
  isVoice?: boolean;
  isVideo?: boolean;
}

export interface FollowUpMessage {
  delay: number;
  delay_hours?: number;
  message: string;
  /** Files attached to this follow-up: references to workspace Files (or the current pitch deck), read from storage when the message is sent. */
  file_attachments?: AttachmentRef[];
  /** The old attachment list (Appwrite bucket ids). Nothing sends it; kept only so a stored step is saved back unchanged. */
  attachments?: FollowUpAttachment[];
  /** "ai_sop" = written by the AI for each lead from the SOP; `message` is then the fallback text. Absent = the person's own text. */
  mode?: "ai_sop";
  /** What an AI written message should achieve (up to 300 characters). */
  ai_goal?: string;
  /** Narrow the SOP to these docs. Absent = every doc marked for the follow-ups job. */
  sop_doc_ids?: string[];
  /** "Review each message before it is sent": the AI text waits in Follow-ups to review. Absent = sent automatically. */
  review_before_send?: boolean;
}

interface AccountInfo {
  account_name?: string;
  profile_picture_url?: string;
  first_name?: string;
  last_name?: string;
  occupation?: string;
  location?: string;
  current_company?: string;
}

export default function FollowUpMessagesModal({
  open,
  onOpenChange,
  initialMessages = [],
  onSave,
  account,
  campaignId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMessages?: FollowUpMessage[];
  onSave?: (messages: FollowUpMessage[]) => void;
  account?: AccountInfo;
  /** The campaign these follow-ups belong to: the preview of an AI written message uses its leads. */
  campaignId?: string;
}) {
  const [messages, setMessages] = useState<FollowUpMessage[]>([]);
  const [selectedMessageIndex, setSelectedMessageIndex] = useState(0);
  const [templates, setTemplates] = useState<
    Array<{ id: string; name: string; message: string; type?: string; attachments?: AttachmentRef[] }>
  >([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);
  /** An AI written message with no fallback text, shown when saving is refused. */
  const [fallbackMissing, setFallbackMissing] = useState<number | null>(null);
  /** The editor was opened with AI steps that have no goal (set up before it was required): the banner and the errors show straight away. */
  const [openedWithoutGoal, setOpenedWithoutGoal] = useState(false);

  useEffect(() => {
    if (open) {
      setFallbackMissing(null);
      setMessages(initialMessages ?? []);
      setOpenedWithoutGoal(stepsNeedingGoal(initialMessages ?? []).length > 0);
      setSelectedMessageIndex(0);
      loadTemplates();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialMessages]);

  const loadTemplates = async () => {
    setIsLoadingTemplates(true);
    try {
      const currentWorkspaceId =
        typeof window !== "undefined"
          ? window.localStorage.getItem("current_workspace_id")
          : null;
      const filter: Record<string, unknown> = {};
      if (currentWorkspaceId) filter.workspace_id = currentWorkspaceId;
      const data = await MessageTemplate.filter(filter);
      setTemplates((data as Array<{ id: string; name: string; message: string; type?: string; attachments?: AttachmentRef[] }>) || []);
    } catch (error) {
      console.error("Failed to load templates:", error);
      setTemplates([]);
    } finally {
      setIsLoadingTemplates(false);
    }
  };

  const handleTemplateSelect = (templateId: string) => {
    const template = templates.find((t) => t.id === templateId);
    if (template) {
      handleUpdateMessage("message", template.message);
      // a template's files come with its text (a template of a type that cannot carry files brings none)
      const files = attachmentsFromTemplate(template.type, template.attachments);
      if (files.length > 0) handleUpdateMessage("file_attachments", files);
    }
  };

  const handleAddMessage = () => {
    setMessages((prev) => [
      ...prev,
      { message: "", delay: 1, delay_hours: 0 },
    ]);
    setSelectedMessageIndex(messages.length);
  };

  const handleRemoveMessage = (index: number) => {
    const newMessages = messages.filter((_, i) => i !== index);
    setMessages(newMessages);
    if (index === selectedMessageIndex) {
      setSelectedMessageIndex(Math.max(0, index - 1));
    } else if (index < selectedMessageIndex) {
      setSelectedMessageIndex(selectedMessageIndex - 1);
    }
  };

  const handleUpdateMessage = (
    field: keyof FollowUpMessage,
    value: unknown,
  ) => {
    setMessages((prev) => {
      const newMessages = [...prev];
      if (newMessages[selectedMessageIndex]) {
        newMessages[selectedMessageIndex] = {
          ...newMessages[selectedMessageIndex],
          [field]: value,
        };
      }
      return newMessages;
    });
  };

  /** Switching back to "Write it myself" drops the AI settings so nothing stale is saved. */
  const setMode = (mode: FollowUpMode) => {
    setFallbackMissing(null);
    setMessages((prev) =>
      prev.map((m, i) => {
        if (i !== selectedMessageIndex) return m;
        if (mode === "ai_sop") return { ...m, mode: "ai_sop" };
        const { mode: _mode, ai_goal: _goal, sop_doc_ids: _docs, review_before_send: _review, ...rest } = m;
        return rest;
      }),
    );
  };

  const needGoal = stepsNeedingGoal(messages);

  const handleSave = () => {
    if (needGoal.length > 0) {
      setSelectedMessageIndex(needGoal[0]!);
      return;
    }
    const missing = messages.findIndex((m) => m.mode === "ai_sop" && !m.message?.trim());
    if (missing >= 0) {
      setSelectedMessageIndex(missing);
      setFallbackMissing(missing);
      return;
    }
    // the goal is saved trimmed
    onSave?.(messages.map((m) => (m.mode === "ai_sop" ? { ...m, ai_goal: (m.ai_goal ?? "").trim() } : m)));
  };

  const selectedMessage = messages[selectedMessageIndex];

  const railItems = (messages || []).map((msg, idx) => ({
    title: idx === 0 ? "Initial Follow-up" : `Message ${idx + 1}`,
    meta: `${describeDelay(msg.delay, msg.delay_hours || 0)} ${idx === 0 ? "after they connect" : "after the previous"}${msg.mode === "ai_sop" ? ", written by AI" : ""}`,
    empty: !msg.message || msg.message.trim() === "",
    needsGoal: needGoal.includes(idx),
  }));

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      icon={<MessageSquare className="size-5" aria-hidden />}
      title="Follow-up messages"
      description="Sent on LinkedIn, in order, once a lead accepts your connection request."
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          {needGoal.length > 0 ? (
            <p id="goal-save-reason" className="text-sm text-warning-fg">
              {goalSaveReason(needGoal, "message")}
            </p>
          ) : (
            <p className="hidden text-sm text-muted-foreground sm:block">{plural(messages.length, "message")} in this sequence</p>
          )}
          <div className="flex flex-1 gap-2 sm:flex-none">
            <Button variant="ghost" className="h-11 flex-1 sm:h-9 sm:flex-none" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button className="h-11 flex-1 sm:h-9 sm:flex-none" onClick={handleSave} disabled={needGoal.length > 0} aria-describedby={needGoal.length > 0 ? "goal-save-reason" : undefined}>
              Save follow-ups
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-full flex-col md:flex-row">
        <SequenceRail
          heading="Sequence"
          items={railItems}
          selected={selectedMessageIndex}
          addLabel="Add message"
          onSelect={setSelectedMessageIndex}
          onRemove={handleRemoveMessage}
          onAdd={handleAddMessage}
        />

        <div className="flex min-w-0 flex-1 flex-col gap-5 p-4 sm:p-6">
          {selectedMessage ? (
            <>
              <div className="grid gap-4 md:grid-cols-2">
                <FollowUpDelay
                  index={selectedMessageIndex}
                  days={selectedMessage.delay}
                  hours={selectedMessage.delay_hours || 0}
                  onDays={(v) => handleUpdateMessage("delay", parseInt(v) || 0)}
                  onHours={(v) => handleUpdateMessage("delay_hours", parseInt(v) || 0)}
                />
                <div>
                  <Label htmlFor="follow-up-template" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                    Load template
                  </Label>
                  <Select onValueChange={handleTemplateSelect} disabled={isLoadingTemplates}>
                    <SelectTrigger id="follow-up-template" className="h-11 w-full sm:h-9" aria-label="Load template">
                      <SelectValue placeholder="Select a template..." />
                    </SelectTrigger>
                    <SelectContent>
                      {templates.length > 0 ? (
                        templates.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                          </SelectItem>
                        ))
                      ) : (
                        <div className="p-2 text-center text-sm text-muted-foreground">No templates found</div>
                      )}
                    </SelectContent>
                  </Select>
                  <p className="mt-1.5 text-xs text-muted-foreground">Replaces the text of this message, and its files when the template has any.</p>
                </div>
              </div>

              {openedWithoutGoal && needGoal.length > 0 && <GoalBanner needIdx={needGoal} noun="message" onGo={setSelectedMessageIndex} />}

              <SopModePanel
                mode={selectedMessage.mode === "ai_sop" ? "ai_sop" : "template"}
                onMode={setMode}
                goal={selectedMessage.ai_goal ?? ""}
                onGoal={(v) => handleUpdateMessage("ai_goal", v)}
                docIds={selectedMessage.sop_doc_ids}
                onDocIds={(ids) => handleUpdateMessage("sop_doc_ids", ids)}
                review={selectedMessage.review_before_send === true}
                onReview={(on) => handleUpdateMessage("review_before_send", on ? true : undefined)}
                showGoalError={openedWithoutGoal}
                campaignId={campaignId}
                stepIndex={selectedMessageIndex}
                fallbackText={selectedMessage.message || ""}
              />

              {fallbackMissing === selectedMessageIndex && selectedMessage.mode === "ai_sop" && !selectedMessage.message?.trim() && (
                <InlineNotice tone="danger" role="alert">
                  Write the fallback text for message {selectedMessageIndex + 1}. It is sent whenever the AI cannot write a safe message for a lead.
                </InlineNotice>
              )}

              <div className="flex min-h-[360px] flex-1 flex-col">
                <LexicalMessageEditor
                  key={selectedMessageIndex}
                  initialMessage={selectedMessage.message || ""}
                  onMessageChange={(val) => handleUpdateMessage("message", val)}
                  account={account}
                  campaign={undefined}
                  charLimit={2000}
                  hideSaveButton={true}
                  hideTemplates={true}
                  compact={false}
                  ariaLabel={`Message ${selectedMessageIndex + 1} text`}
                  label={selectedMessage.mode === "ai_sop" ? "Fallback message" : "Message"}
                />
              </div>

              <AttachFiles
                value={selectedMessage.file_attachments ?? []}
                onChange={(next) => handleUpdateMessage("file_attachments", next.length > 0 ? next : undefined)}
                context="linkedin_message"
                label="Attach files to this message"
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-10 text-center">
              <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <MessageSquare className="size-5" aria-hidden />
              </span>
              <div>
                <p className="font-medium">No follow-up messages yet</p>
                <p className="mt-1 max-w-sm text-sm text-muted-foreground">Add the first message. It goes out after a lead accepts your connection request.</p>
              </div>
              <Button onClick={handleAddMessage} variant="outline" className="h-11 sm:h-9">
                <Plus className="size-4" aria-hidden /> Add message
              </Button>
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
}
