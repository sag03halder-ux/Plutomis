"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Loader2, MoreHorizontal, Star, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Kbd } from "@/components/ui/kbd";
import { applyFix, checkTemplate, insertAt, lengthWithDeckLink, TEMPLATE_TYPES, typeLabel, usesDeckLink } from "@/lib/template-variables";
import { useHasDeck } from "@/components/raise/deck-hooks";
import type { MessageTemplateApiResponse } from "@/lib/api/templates-api";
import { ChecksPanel, CharCounter } from "./ChecksPanel";
import { HistoryPanel } from "./HistoryPanel";
import { PerformancePanel } from "./PerformancePanel";
import { PreviewPane, useSampleLeads, useSender, type PickedLead } from "./PreviewPane";
import { VariablePicker } from "./VariablePicker";
import { coverage } from "./library-model";
import { AttachFiles } from "@/components/attachments/AttachFiles";
import { contextOfTemplateType, type AttachmentRef } from "@/lib/message-attachments";

export interface Draft { name: string; type: string; subject: string; message: string; /** files attached to the template (references to workspace Files, or the current pitch deck) */ attachments?: AttachmentRef[] }

export const draftOf = (t: MessageTemplateApiResponse | null): Draft => ({ name: t?.name ?? "", type: t?.type ?? "connection_request", subject: t?.subject ?? "", message: t?.message ?? "", attachments: t?.attachments ?? [] });
const sameFiles = (a: AttachmentRef[] = [], b: AttachmentRef[] = []) => a.length === b.length && a.every((x, i) => x.kind === b[i]!.kind && x.file_id === b[i]!.file_id);
export const isDirty = (a: Draft, b: Draft) => a.name !== b.name || a.type !== b.type || a.subject !== b.subject || a.message !== b.message || !sameFiles(a.attachments, b.attachments);
/** A connection note and an InMail cannot carry a file: a template of that type with files listed cannot be saved until they are removed. */
export const filesBlockSave = (d: Draft) => (d.attachments?.length ?? 0) > 0 && ["connection_note", "inmail"].includes(contextOfTemplateType(d.type));

interface Props {
  /** null: a new message that is not saved yet */
  template: MessageTemplateApiResponse | null;
  draft: Draft;
  onChange: (d: Draft) => void;
  canWrite: boolean;
  saving: boolean;
  onSave: () => void;
  onRevert: () => void;
  onDuplicate: () => void;
  onSetDefault: () => void;
  onDelete: () => void;
  onRestored: () => void;
}

/** The writing surface: name, type, text with a variable picker and a character counter, checks, a preview with a real person, history and performance. */
export function TemplateEditor({ template, draft, onChange, canWrite, saving, onSave, onRevert, onDuplicate, onSetDefault, onDelete, onRestored }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [picked, setPicked] = useState<PickedLead | null>(null);
  const saved = useMemo(() => draftOf(template), [template]);
  const dirty = isDirty(saved, draft);
  const showSubject = draft.type === "inmail" || draft.type === "email";
  // asks whether a deck exists only when the text uses the pitch deck link
  const hasDeck = useHasDeck(usesDeckLink(draft.message) || usesDeckLink(draft.subject));
  const checks = useMemo(() => checkTemplate({ message: draft.message, subject: draft.subject, type: draft.type, hasDeck }), [draft.message, draft.subject, draft.type, hasDeck]);
  const sample = useSampleLeads("");
  const sender = useSender();
  const cov = useMemo(() => coverage(draft.message, (sample.data ?? []).map((l) => l.sample), sender), [draft.message, sample.data, sender]);

  const insert = useCallback(
    (token: string) => {
      const el = area.current;
      const start = el?.selectionStart ?? draft.message.length;
      const end = el?.selectionEnd ?? draft.message.length;
      const r = insertAt(draft.message, start, end, token);
      onChange({ ...draft, message: r.value });
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(r.caret, r.caret);
      });
    },
    [draft, onChange],
  );

  // Cmd or Ctrl + S saves, as in every editor; it works while typing in the text box
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (canWrite && dirty && draft.name.trim() && draft.message.trim() && !saving && !filesBlockSave(draft)) onSave();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canWrite, dirty, draft, saving, onSave]);

  const hasError = checks.some((c) => c.level === "error");
  const blocked = filesBlockSave(draft);
  const canSave = canWrite && dirty && !!draft.name.trim() && !!draft.message.trim() && !saving && !blocked;

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-lg font-semibold tracking-tight">{template ? template.name || "Untitled" : "New message"}</h2>
            {template?.is_default && <Badge variant="secondary" className="text-xs font-normal">Default for {typeLabel(template.type).toLowerCase()}</Badge>}
            {template && <Badge variant="outline" className="text-xs font-normal">Version {template.current_version ?? 1}</Badge>}
            {dirty && <span className="text-xs text-amber-700 dark:text-amber-400" role="status">Unsaved changes</span>}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {template && canWrite && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" aria-label="More actions"><MoreHorizontal /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={onDuplicate}><Copy /> Duplicate</DropdownMenuItem>
                {!template.is_default && <DropdownMenuItem onSelect={onSetDefault}><Star /> Make default for {typeLabel(template.type).toLowerCase()}</DropdownMenuItem>}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={onDelete}><Trash2 /> Delete</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {dirty && <Button variant="ghost" onClick={onRevert} disabled={saving}>Discard changes</Button>}
          <Button onClick={onSave} disabled={!canSave} title="Save (Ctrl or Cmd + S)">
            {saving ? <><Loader2 className="animate-spin" /> Saving</> : template ? "Save" : "Create message"}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_14rem]">
        <div className="space-y-1.5">
          <Label htmlFor="lib-name">Name</Label>
          <Input id="lib-name" value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} placeholder="For example, Short intro" disabled={!canWrite} maxLength={255} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="lib-type">Used for</Label>
          <Select value={draft.type} onValueChange={(v) => onChange({ ...draft, type: v })} disabled={!canWrite}>
            <SelectTrigger id="lib-type"><SelectValue /></SelectTrigger>
            <SelectContent>
              {TEMPLATE_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
              {!TEMPLATE_TYPES.some((t) => t.value === draft.type) && <SelectItem value={draft.type}>{typeLabel(draft.type)}</SelectItem>}
            </SelectContent>
          </Select>
        </div>
      </div>

      {showSubject && (
        <div className="space-y-1.5">
          <Label htmlFor="lib-subject">Subject</Label>
          <Input id="lib-subject" value={draft.subject} onChange={(e) => onChange({ ...draft, subject: e.target.value })} disabled={!canWrite} maxLength={500} />
        </div>
      )}

      <div className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <Label htmlFor="lib-message">Message</Label>
          <VariablePicker onInsert={insert} disabled={!canWrite} />
        </div>
        <Textarea
          id="lib-message"
          ref={area}
          value={draft.message}
          onChange={(e) => onChange({ ...draft, message: e.target.value })}
          placeholder="Hi {{first_name}}, ..."
          className="min-h-[9rem] resize-y text-sm leading-relaxed"
          disabled={!canWrite}
          aria-describedby="lib-counter"
        />
        <div id="lib-counter" className="flex flex-wrap items-center justify-between gap-2">
          <CharCounter length={lengthWithDeckLink(draft.message)} type={draft.type} />
          <span className="hidden text-xs text-muted-foreground sm:block"><Kbd>Ctrl</Kbd> <Kbd>S</Kbd> saves</span>
        </div>
      </div>

      <AttachFiles value={draft.attachments ?? []} onChange={(attachments) => onChange({ ...draft, attachments })} context={contextOfTemplateType(draft.type)} disabled={!canWrite} label="Attach files" />
      {blocked && <p className="-mt-3 text-xs text-muted-foreground" role="status">Remove the files, or change what this message is used for, to save it.</p>}

      <ChecksPanel checks={checks} coverage={cov} onFix={(fix) => onChange({ ...draft, message: applyFix(draft.message, fix), subject: applyFix(draft.subject, fix) })} disabled={!canWrite} />
      {hasError && dirty && <p className="-mt-3 text-xs text-muted-foreground">You can still save. The problems above are shown so you can fix them before a campaign uses this text.</p>}

      <Tabs defaultValue="preview" className="min-w-0">
        <TabsList>
          <TabsTrigger value="preview">Preview</TabsTrigger>
          <TabsTrigger value="history" disabled={!template}>History</TabsTrigger>
          <TabsTrigger value="performance" disabled={!template}>Performance</TabsTrigger>
        </TabsList>
        <TabsContent value="preview" className="mt-4">
          <PreviewPane message={draft.message} subject={draft.subject} showSubject={showSubject} picked={picked} onPick={setPicked} />
        </TabsContent>
        <TabsContent value="history" className="mt-4">
          {template && <HistoryPanel templateId={template.id} currentVersion={template.current_version ?? 1} canWrite={canWrite} onRestored={onRestored} dirty={dirty} />}
        </TabsContent>
        <TabsContent value="performance" className="mt-4">
          {template && <PerformancePanel templateId={template.id} />}
        </TabsContent>
      </Tabs>
    </div>
  );
}
