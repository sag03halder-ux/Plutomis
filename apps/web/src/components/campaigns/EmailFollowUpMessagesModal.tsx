"use client";

import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Plus, Mail, Braces, Sparkles } from "lucide-react";
import LexicalMessageEditor from "./LexicalMessageEditor";
import { templatesApi, accountsApi, campaignsApi } from "@/lib/api";
import { ModalShell } from "./flow/ModalShell";
import { SequenceRail } from "./flow/SequenceRail";
import { FollowUpDelay } from "./flow/DelayFields";
import { describeDelay, plural } from "./flow/flow-model";
import { InlineNotice } from "./flow/FlowParts";
import { SopModePanel, type FollowUpMode } from "./flow/SopModePanel";
import { GoalBanner, goalSaveReason } from "./flow/GoalNotices";
import { stepsNeedingGoal } from "@/lib/follow-up-goal";
import { toast } from "sonner";
import { AttachFiles } from "@/components/attachments/AttachFiles";
import { attachmentsFromTemplate, type AttachmentRef } from "@/lib/message-attachments";

export interface EmailFollowUpMessage {
  id?: string;
  delay: number;
  delay_hours?: number;
  subject?: string;
  message: string;
  /** "ai_sop" = written by the AI for each lead from the SOP; `subject` and `message` are then the fallback. Absent = the person's own email. */
  mode?: "ai_sop";
  ai_goal?: string;
  sop_doc_ids?: string[];
  review_before_send?: boolean;
  /** Files attached to this email: references to workspace Files (or the current pitch deck), read from storage when the email is sent. */
  file_attachments?: AttachmentRef[];
}

interface EmailAccount {
  id?: string;
  $id?: string;
  email_address?: string;
  name?: string;
}

interface CampaignLike {
  id: string;
  email_account_id?: string | null;
  email_follow_up_messages?: EmailFollowUpMessage[] | string | null;
}

export default function EmailFollowUpMessagesModal({
  open,
  onOpenChange,
  initialMessages = [],
  onSave,
  account,
  campaign,
  emailAccounts: emailAccountsProp = [],
  setCampaign,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialMessages?: EmailFollowUpMessage[] | string | null;
  onSave?: (messages: EmailFollowUpMessage[]) => void;
  account?: { account_name?: string; profile_picture_url?: string } | null;
  campaign?: CampaignLike | null;
  emailAccounts?: EmailAccount[];
  setCampaign?: (
    updater: (prev: CampaignLike) => CampaignLike,
  ) => void;
}) {
  const [messages, setMessages] = useState<EmailFollowUpMessage[]>([]);
  const [selectedMessageIndex, setSelectedMessageIndex] = useState(0);
  const [templates, setTemplates] = useState<
    { id: string; name: string; message: string; subject?: string | null; type?: string; attachments?: AttachmentRef[] }[]
  >([]);
  const [emailAccounts, setEmailAccounts] =
    useState<EmailAccount[]>(emailAccountsProp);
  const [emailAccountsError, setEmailAccountsError] = useState<string | null>(null);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(false);
  /** An AI written email with no fallback text, shown when saving is refused. */
  const [fallbackMissing, setFallbackMissing] = useState<number | null>(null);
  /** The editor was opened with AI steps that have no goal (set up before it was required): the banner and the errors show straight away. */
  const [openedWithoutGoal, setOpenedWithoutGoal] = useState(false);

  useEffect(() => {
    if (open) {
      setFallbackMissing(null);
      let parsed: EmailFollowUpMessage[] = [];
      if (typeof initialMessages === "string") {
        try {
          parsed = JSON.parse(initialMessages);
        } catch {
          parsed = [];
        }
      } else if (Array.isArray(initialMessages)) {
        parsed = initialMessages;
      }
      setMessages(parsed.length > 0 ? parsed : [
        { delay: 1, delay_hours: 0, subject: "", message: "" },
      ]);
      setOpenedWithoutGoal(stepsNeedingGoal(parsed).length > 0);
      setSelectedMessageIndex(0);
      loadTemplates();
      // Always sync from prop — CampaignFlowTab loads the accounts for us.
      // If prop is empty, the selector will simply show the empty state.
      if (emailAccountsProp.length > 0) {
        setEmailAccounts(emailAccountsProp);
      } else {
        console.log("[EmailFollowUp] prop is empty; attempting fallback fetch");
        loadEmailAccounts();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const loadTemplates = async () => {
    setIsLoadingTemplates(true);
    try {
      const workspaceId =
        (campaign as any)?.workspace_id ||
        (typeof window !== "undefined"
          ? localStorage.getItem("current_workspace_id")
          : null);
      if (workspaceId) {
        const { data } = await templatesApi.list(workspaceId);
        // The list() helper returns the bare array (per sitev2 request() wrapper).
        const list = Array.isArray(data)
          ? data
          : Array.isArray((data as any)?.data)
            ? (data as any).data
            : [];
        setTemplates(list);
      }
    } catch (err) {
      console.error("Failed to load templates:", err);
      setTemplates([]);
    } finally {
      setIsLoadingTemplates(false);
    }
  };

  const loadEmailAccounts = async () => {
    try {
      // Prefer the campaign's own workspace so accounts scoped to the same
      // workspace as the campaign are always visible. Falls back to localStorage
      // for cases where the modal is opened outside a campaign context.
      const workspaceId =
        (campaign as any)?.workspace_id ||
        (typeof window !== "undefined"
          ? localStorage.getItem("current_workspace_id")
          : null);
      if (!workspaceId) return;
      const { data, error } = await accountsApi.listEmailAccounts(workspaceId);
      // a failed read is not "no email accounts": the modal must not invite the person to connect one they already have
      setEmailAccountsError(error ? error.message : null);
      if (error) return;
      const list = Array.isArray(data)
        ? data
        : Array.isArray((data as any)?.data)
          ? (data as any).data
          : [];
      setEmailAccounts(list);
    } catch (err) {
      console.error("Failed to load email accounts:", err);
    }
  };

  const handleTemplateSelect = (templateId: string) => {
    const template = templates.find((t) => t.id === templateId);
    if (template) {
      handleUpdateMessage("message", template.message);
      if (template.subject) handleUpdateMessage("subject", template.subject);
      const files = attachmentsFromTemplate(template.type, template.attachments);
      if (files.length > 0) handleUpdateMessage("file_attachments", files);
    }
  };

  const handleAddMessage = () => {
    setMessages((prev) => [
      ...prev,
      { delay: 1, delay_hours: 0, subject: "", message: "" },
    ]);
    setSelectedMessageIndex(messages.length);
  };

  const handleRemoveMessage = (index: number) => {
    setMessages((prev) => prev.filter((_, i) => i !== index));
    setSelectedMessageIndex((prev) => {
      if (index === prev) return Math.max(0, index - 1);
      if (index < prev) return prev - 1;
      return prev;
    });
  };

  const handleUpdateMessage = (field: keyof EmailFollowUpMessage, value: unknown) => {
    setMessages((prev) => {
      const next = [...prev];
      if (next[selectedMessageIndex]) {
        next[selectedMessageIndex] = {
          ...next[selectedMessageIndex],
          [field]: value,
        };
      }
      return next;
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

  const handleEmailAccountChange = async (value: string) => {
    const newValue = value || null;
    const previous = campaign?.email_account_id ?? null;
    setCampaign?.((prev) => ({ ...prev, email_account_id: newValue }));
    if (campaign?.id) {
      // `campaignsApi` never throws, it answers { data, error }. The choice is shown at once, so a refused save has to put the old
      // one back and say so (it used to stay on screen as if saved).
      const { error } = await campaignsApi.update(campaign.id, {
        emailAccountId: newValue ?? undefined,
      });
      if (error) {
        setCampaign?.((prev) => ({ ...prev, email_account_id: previous }));
        toast.error("Could not change the email account", { description: error.message });
      }
    }
  };

  const selectedMessage = messages[selectedMessageIndex];

  const railItems = messages.map((msg, idx) => ({
    title: idx === 0 ? "Initial Follow-up" : `Email ${idx + 1}`,
    meta: `${describeDelay(msg.delay, msg.delay_hours || 0)} ${idx === 0 ? "after they connect" : "after the previous"}${msg.mode === "ai_sop" ? ", written by AI" : ""}`,
    empty: !msg.message || msg.message.trim() === "",
    needsGoal: needGoal.includes(idx),
  }));

  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      icon={<Mail className="size-5" aria-hidden />}
      title="Email follow-up messages"
      description="Sent by email, in order, once a lead accepts your connection request."
      headerAside={
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <Label htmlFor="modal-email-account" className="shrink-0 text-xs text-muted-foreground">
              Email account
            </Label>
            <Select value={campaign?.email_account_id ?? ""} onValueChange={handleEmailAccountChange}>
              <SelectTrigger id="modal-email-account" className="h-11 w-[15rem] max-w-full text-sm sm:h-9">
                <SelectValue placeholder="Select email account" />
              </SelectTrigger>
              <SelectContent>
                {emailAccounts.length === 0 ? (
                  <SelectItem value="none" disabled>
                    {emailAccountsError ? "Could not load email accounts" : "No email accounts available"}
                  </SelectItem>
                ) : (
                  emailAccounts.map((acc) => {
                    const id = acc.id || acc.$id || "";
                    return (
                      <SelectItem key={id} value={id}>
                        {acc.email_address || acc.name || "Unnamed Account"}
                      </SelectItem>
                    );
                  })
                )}
              </SelectContent>
            </Select>
          </div>
          {emailAccounts.length === 0 && emailAccountsError && (
            <p role="alert" className="text-xs text-destructive">
              Could not load your email accounts: {emailAccountsError}{" "}
              <button type="button" className="font-medium underline underline-offset-2" onClick={() => void loadEmailAccounts()}>Try again</button>
            </p>
          )}
          {emailAccounts.length === 0 && !emailAccountsError && (
            <Link to="/accounts?tab=email" className="text-xs font-medium text-primary underline underline-offset-2" onClick={() => onOpenChange(false)}>
              Connect an email account
            </Link>
          )}
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          {needGoal.length > 0 ? (
            <p id="goal-save-reason" className="text-sm text-warning-fg">
              {goalSaveReason(needGoal, "email")}
            </p>
          ) : (
            <p className="hidden text-sm text-muted-foreground sm:block">{plural(messages.length, "email")} in this sequence</p>
          )}
          <div className="flex flex-1 gap-2 sm:flex-none">
            <Button variant="ghost" className="h-11 flex-1 sm:h-9 sm:flex-none" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button className="h-11 flex-1 sm:h-9 sm:flex-none" onClick={handleSave} disabled={needGoal.length > 0} aria-describedby={needGoal.length > 0 ? "goal-save-reason" : undefined}>
              Save sequence
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex min-h-full flex-col md:flex-row">
        <SequenceRail heading="Email sequence" items={railItems} selected={selectedMessageIndex} addLabel="Add email" onSelect={setSelectedMessageIndex} onRemove={handleRemoveMessage} onAdd={handleAddMessage} />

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
                  <Label htmlFor="email-follow-up-template" className="mb-1.5 block text-xs font-medium text-muted-foreground">
                    Load template
                  </Label>
                  <Select onValueChange={handleTemplateSelect} disabled={isLoadingTemplates}>
                    <SelectTrigger id="email-follow-up-template" className="h-11 w-full sm:h-9" aria-label="Load template">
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
                  <p className="mt-1.5 text-xs text-muted-foreground">Replaces the subject and the text of this email.</p>
                </div>
              </div>

              {openedWithoutGoal && needGoal.length > 0 && <GoalBanner needIdx={needGoal} noun="email" onGo={setSelectedMessageIndex} />}

              <SopModePanel
                channel="email"
                mode={selectedMessage.mode === "ai_sop" ? "ai_sop" : "template"}
                onMode={setMode}
                goal={selectedMessage.ai_goal ?? ""}
                onGoal={(v) => handleUpdateMessage("ai_goal", v)}
                docIds={selectedMessage.sop_doc_ids}
                onDocIds={(ids) => handleUpdateMessage("sop_doc_ids", ids)}
                review={selectedMessage.review_before_send === true}
                onReview={(on) => handleUpdateMessage("review_before_send", on ? true : undefined)}
                campaignId={campaign?.id}
                showGoalError={openedWithoutGoal}
                stepIndex={selectedMessageIndex}
                fallbackText={selectedMessage.message || ""}
                fallbackSubject={selectedMessage.subject || ""}
              />

              {fallbackMissing === selectedMessageIndex && selectedMessage.mode === "ai_sop" && !selectedMessage.message?.trim() && (
                <InlineNotice tone="danger" role="alert">
                  Write the fallback text for email {selectedMessageIndex + 1}. It is sent whenever the AI cannot write a safe email for a lead.
                </InlineNotice>
              )}

              <div className="space-y-1.5">
                <Label htmlFor="email-follow-up-subject" className="text-xs font-medium text-muted-foreground">
                  {selectedMessage.mode === "ai_sop" ? "Fallback subject line" : "Subject line"}
                </Label>
                <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                  <Input
                    id="email-follow-up-subject"
                    placeholder="e.g. Quick question about our connection"
                    value={selectedMessage.subject || ""}
                    onChange={(e) => handleUpdateMessage("subject", e.target.value)}
                    className="h-11 min-w-0 flex-1 basis-full sm:h-9 sm:basis-auto"
                  />
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="outline" size="sm" className="h-11 shrink-0 gap-1.5 px-3 sm:h-9">
                        <Braces className="size-3.5" aria-hidden /> Insert variable
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-64 p-2" align="end">
                      <div className="mb-2 px-1 text-xs font-medium text-muted-foreground">Variables</div>
                      {SUBJECT_TAGS.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            const cur = selectedMessage.subject || "";
                            handleUpdateMessage("subject", `${cur}{{${tag}}}`);
                          }}
                          className="block min-h-9 w-full rounded px-2 py-1 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {`{{${tag}}}`}
                        </button>
                      ))}
                    </PopoverContent>
                  </Popover>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="outline" size="sm" className="h-11 shrink-0 gap-1.5 px-3 sm:h-9">
                        <Sparkles className="size-3.5" aria-hidden /> AI variation
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-72 p-2" align="end">
                      <AIVariationPopover onApply={(newTag) => handleUpdateMessage("subject", newTag)} />
                    </PopoverContent>
                  </Popover>
                </div>
              </div>

              <div className="flex min-h-[360px] flex-1 flex-col">
                <LexicalMessageEditor
                  key={selectedMessageIndex}
                  initialMessage={selectedMessage.message || ""}
                  onMessageChange={(val) => handleUpdateMessage("message", val)}
                  account={account ?? undefined}
                  campaign={campaign as any}
                  charLimit={2000}
                  hideSaveButton
                  hideTemplates
                  compact={false}
                  previewSubject={selectedMessage.subject || ""}
                  ariaLabel={`Email ${selectedMessageIndex + 1} text`}
                  label={selectedMessage.mode === "ai_sop" ? "Fallback message" : "Message"}
                />
              </div>

              <AttachFiles
                value={selectedMessage.file_attachments ?? []}
                onChange={(next) => handleUpdateMessage("file_attachments", next.length > 0 ? next : undefined)}
                context="email"
                label="Attach files to this email"
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed p-10 text-center">
              <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Mail className="size-5" aria-hidden />
              </span>
              <div>
                <p className="font-medium">No follow-up emails yet</p>
                <p className="mt-1 max-w-sm text-sm text-muted-foreground">Add the first email. It goes out after a lead accepts your connection request.</p>
              </div>
              <Button onClick={handleAddMessage} variant="outline" className="h-11 sm:h-9">
                <Plus className="size-4" aria-hidden /> Add email
              </Button>
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
}

const SUBJECT_TAGS = [
  "Lead First Name",
  "Lead Last Name",
  "Lead Full Name",
  "Lead Job Title",
  "Lead Company Name",
  "Lead Location",
  "Sender First Name",
  "Sender Company",
];

// AI Variation popover — generates an AI tag for the subject field
function AIVariationPopover({ onApply }: { onApply: (newTag: string) => void }) {
  const [prompt, setPrompt] = useState("");

  const handleApply = () => {
    const id = Math.random().toString(36).slice(2, 10);
    const tag = `{{AI:${id}:${prompt.trim() || "Write a short subject line"}}}`;
    onApply(tag);
    setPrompt("");
  };

  return (
    <div className="space-y-2">
      <div className="px-1 text-xs font-medium text-muted-foreground">AI variation</div>
      <Textarea
        placeholder="Describe what the AI should write (e.g. 'A short subject asking about their growth')"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        className="min-h-[80px] text-sm"
      />
      <Button
        type="button"
        size="sm"
        onClick={handleApply}
        className="w-full"
      >
        <Sparkles className="mr-1 size-3.5" aria-hidden />
        Insert AI Tag
      </Button>
    </div>
  );
}
