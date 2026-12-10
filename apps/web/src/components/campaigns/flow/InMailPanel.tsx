"use client";

/**
 * The InMail of the Send InMail step: a short summary on the step card, and the editors in a modal like the follow-up ones.
 * Subject and body edit the campaign locally as you type (closing the modal keeps them); Save InMail persists both and closes it.
 */
import { useEffect, useRef, useState } from "react";
import { Loader2, Mail, Pencil, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ds/StatusBadge";
import LexicalMessageEditor from "../LexicalMessageEditor";
import { ModalShell } from "./ModalShell";

export function InMailPanel({
  campaign,
  account,
  premium,
  onSubjectChange,
  onBodyChange,
  onSave,
}: {
  campaign: Record<string, any>;
  account?: unknown;
  premium: boolean;
  onSubjectChange: (value: string) => void;
  onBodyChange: (value: string) => void;
  /** Resolves true when the save went through. */
  onSave: () => Promise<boolean>;
}) {
  const subject: string = campaign.inmail_subject || "";
  const body: string = campaign.inmail_body || "";
  // What was last saved in this session (or loaded with the campaign): the footer says whether the editors differ from it.
  const saved = useRef({ subject, body });
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    saved.current = { subject: campaign.inmail_subject || "", body: campaign.inmail_body || "" };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign.id]);
  const dirty = subject !== saved.current.subject || body !== saved.current.body;

  const save = async () => {
    setSaving(true);
    try {
      if (await onSave()) {
        saved.current = { subject, body };
        setOpen(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const excerpt = body.trim();
  const footer = (
    <div className="flex items-center justify-between gap-2">
      <p className="min-h-5 text-sm" role="status">
        {dirty ? (
          <span className="inline-flex items-center gap-2 font-medium">
            <span aria-hidden className="size-2 rounded-full bg-warning" />
            Unsaved edits
          </span>
        ) : (
          <span className="hidden text-muted-foreground sm:inline">Nothing to save</span>
        )}
      </p>
      <div className="flex flex-1 gap-2 sm:flex-none">
        <Button variant="ghost" className="h-11 flex-1 sm:h-9 sm:flex-none" onClick={() => setOpen(false)}>
          Done
        </Button>
        <Button onClick={save} disabled={saving} className="h-11 flex-1 sm:h-9 sm:flex-none">
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          Save InMail
        </Button>
      </div>
    </div>
  );

  return (
    <>
      <section aria-labelledby="inmail-title" className="mt-4 rounded-xl border bg-background">
        <div className="flex flex-wrap items-start justify-between gap-3 p-4 sm:p-5">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Mail className="size-4" />
            </span>
            <div className="min-w-0">
              <h4 id="inmail-title" className="text-sm font-semibold leading-5">
                InMail message
              </h4>
              {subject || body ? (
                <>
                  <p className="mt-1 truncate text-sm font-medium" data-testid="inmail-summary-subject">{subject || "No subject yet"}</p>
                  <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{excerpt || "No message yet"}</p>
                </>
              ) : (
                <p className="mt-1 text-sm text-muted-foreground">Not written yet. Add a subject and a message to send InMails.</p>
              )}
              {dirty && (
                <p className="mt-2 inline-flex items-center gap-2 text-xs font-medium">
                  <span aria-hidden className="size-2 rounded-full bg-warning" />
                  Unsaved edits
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {!premium && <StatusBadge tone="warning">Premium required</StatusBadge>}
            <Button type="button" variant="outline" size="sm" className="h-11 gap-1.5 sm:h-9" onClick={() => setOpen(true)}>
              <Pencil className="size-4" aria-hidden />
              {subject || body ? "Edit InMail" : "Write InMail"}
            </Button>
          </div>
        </div>
      </section>

      <ModalShell
        open={open}
        onOpenChange={setOpen}
        icon={<Mail className="size-5" aria-hidden />}
        title="InMail message"
        description="Written once, personalised for every lead with variables."
        headerAside={!premium ? <StatusBadge tone="warning">Premium required</StatusBadge> : undefined}
        footer={footer}
      >
        <div className="space-y-5 p-4 sm:p-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-sm font-medium">Subject</Label>
              <span className="text-xs text-muted-foreground">Required for InMails</span>
            </div>
            <LexicalMessageEditor
              campaign={campaign as any}
              initialMessage={campaign.inmail_subject || ""}
              onMessageChange={onSubjectChange}
              account={account as any}
              charLimit={100}
              hideSaveButton
              compact
              singleLine
              hidePreview
              hideTemplates
            />
          </div>

          <div className="space-y-2">
            <Label className="text-sm font-medium">Message</Label>
            {/* min-h so the editor's inner `flex-1` live preview pane actually expands: without a sized parent the
                editor collapses to 0 and the preview pane is invisible. */}
            <div className="min-h-[300px]">
              <LexicalMessageEditor
                campaign={campaign as any}
                initialMessage={campaign.inmail_body || ""}
                onMessageChange={onBodyChange}
                account={account as any}
                charLimit={2000}
                hideSaveButton
                compact={false}
                previewSubject={campaign.inmail_subject || ""}
                hideTemplates
              />
            </div>
          </div>
        </div>
      </ModalShell>
    </>
  );
}
