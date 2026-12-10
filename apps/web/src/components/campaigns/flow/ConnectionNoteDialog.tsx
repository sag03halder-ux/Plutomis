"use client";

/** The connection note editor. The editor keeps its own Save and Cancel; Save sends the text to onSave, Cancel closes. */
import { UserPlus } from "lucide-react";
import LexicalMessageEditor from "../LexicalMessageEditor";
import { ModalShell } from "./ModalShell";
import { InlineNotice } from "./FlowParts";
import { CONNECTION_NOTE_NOTICE } from "@/lib/message-attachments";

export function ConnectionNoteDialog({
  open,
  onOpenChange,
  campaign,
  account,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  campaign: Record<string, any>;
  account?: unknown;
  onSave: (message: string) => void | Promise<void>;
}) {
  return (
    <ModalShell
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      icon={<UserPlus className="size-5" aria-hidden />}
      title="Connection note"
      description="The short note that goes with each connection request. It can be up to 300 characters."
    >
      <div className="space-y-3 p-4 sm:p-6">
        <InlineNotice tone="info" id="connection-note-files">{CONNECTION_NOTE_NOTICE}</InlineNotice>
        <LexicalMessageEditor
          campaign={campaign as any}
          initialMessage={campaign.message_template || ""}
          onSave={onSave}
          onClose={() => onOpenChange(false)}
          account={account as any}
          charLimit={300}
          hideSaveButton={false}
          compact
          ariaLabel="Connection note"
          label="Note"
          saveLabel="Save note"
          templateFilesNote
        />
      </div>
    </ModalShell>
  );
}
