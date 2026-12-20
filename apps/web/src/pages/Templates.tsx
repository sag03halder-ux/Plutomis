"use client";

/**
 * Message Library (the Templates page). A list of messages on the left grouped by what they are for, the editor on the right:
 * text with a variable picker and a character counter for the channel, checks while typing, a preview filled in for a real person,
 * version history with restore, and where the message is used. Every action of the old page is here: create, edit, duplicate,
 * set as default, delete, preview, search and filter.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ShowMeBanner } from "@/components/copilot/ShowMeBanner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, FileText, Loader2, Plus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { PageContainer, PageHeader } from "@/components/ds";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { TemplateEditor, draftOf, isDirty, type Draft } from "@/components/library/TemplateEditor";
import { TemplateList } from "@/components/library/TemplateList";
import { usePerformance } from "@/components/library/PerformancePanel";
import { STARTERS, copyName, filterTemplates, idOf } from "@/components/library/library-model";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { templatesApi, type MessageTemplateApiResponse } from "@/lib/api/templates-api";

type Selection = { kind: "existing"; id: string } | { kind: "new"; draft: Draft } | null;

export default function TemplatesPage() {
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  // the message list stays in view beside a long editor
  useStickyRails();
  const qc = useQueryClient();
  const listKey = ["message-library", workspaceId, "list"] as const;

  const list = useQuery({
    queryKey: listKey,
    enabled: !!workspaceId,
    queryFn: async () => {
      const { data, error } = await templatesApi.list(workspaceId!);
      if (error || !data) throw new Error(error?.message ?? "Could not load messages");
      return data;
    },
  });
  const templates = useMemo(() => list.data ?? [], [list.data]);

  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const visible = useMemo(() => filterTemplates(templates, search, type), [templates, search, type]);

  const [selection, setSelection] = useState<Selection>(null);
  const [draft, setDraft] = useState<Draft>(draftOf(null));
  const [mobileEditing, setMobileEditing] = useState(false);
  const [pending, setPending] = useState<Selection | "none">("none"); // a selection waiting on the discard question
  const [deleting, setDeleting] = useState(false);

  const current = useMemo(() => (selection?.kind === "existing" ? templates.find((t) => idOf(t) === selection.id) ?? null : null), [selection, templates]);
  const saved = useMemo(() => (selection?.kind === "new" ? selection.draft : draftOf(current)), [selection, current]);
  const dirty = !!selection && isDirty(saved, draft);

  // The first message opens by itself on a wide screen, so the page is never an empty editor beside a full list.
  // opened by Pluto ("show me"): /templates?template=<id> selects that message
  const [params] = useSearchParams();
  const wantedId = params.get("template");
  useEffect(() => {
    const wanted = wantedId ? templates.find((t) => idOf(t) === wantedId) : null;
    if (wanted && !(selection?.kind === "existing" && selection.id === idOf(wanted))) {
      setSelection({ kind: "existing", id: idOf(wanted) });
      setDraft(draftOf(wanted));
      setMobileEditing(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantedId, templates]);

  useEffect(() => {
    if (!selection && !wantedId && templates.length > 0 && window.matchMedia("(min-width: 1024px)").matches) {
      const first = templates[0]!;
      setSelection({ kind: "existing", id: idOf(first) });
      setDraft(draftOf(first));
    }
  }, [selection, templates]);

  const open = useCallback((next: Selection) => {
    setSelection(next);
    setDraft(next?.kind === "new" ? next.draft : next?.kind === "existing" ? draftOf(templates.find((t) => idOf(t) === next.id) ?? null) : draftOf(null));
    setMobileEditing(true);
  }, [templates]);
  const request = (next: Selection) => (dirty ? setPending(next) : open(next));

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: draft.name.trim(), message: draft.message.trim(), type: draft.type, subject: draft.type === "inmail" || draft.type === "email" ? draft.subject.trim() : undefined, attachments: draft.attachments ?? [] };
      const res = selection?.kind === "existing"
        ? await templatesApi.update(selection.id, { ...body, subject: body.subject ?? "" })
        : await templatesApi.create({ ...body, workspace_id: workspaceId! });
      if (res.error || !res.data) throw new Error(res.error?.message ?? "Request failed");
      return res.data;
    },
    onSuccess: (t) => {
      toast.success(selection?.kind === "existing" ? "Message saved" : "Message created");
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId] });
      qc.setQueryData<MessageTemplateApiResponse[]>(listKey, (cur) => (cur ? (selection?.kind === "existing" ? cur.map((x) => (idOf(x) === idOf(t) ? t : x)) : [t, ...cur]) : cur));
      setSelection({ kind: "existing", id: idOf(t) });
      setDraft(draftOf(t));
    },
    onError: (e: Error) => toast.error(selection?.kind === "existing" ? "Could not save the message" : "Could not create the message", { description: e.message }),
  });

  const setDefault = useMutation({
    mutationFn: async (t: MessageTemplateApiResponse) => {
      const { error } = await templatesApi.setDefault(idOf(t));
      if (error) throw new Error(error.message);
      return t;
    },
    onSuccess: (t) => {
      toast.success(`"${t.name ?? "Message"}" is now the default`);
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId, "list"] });
    },
    onError: (e: Error) => toast.error("Could not set the default", { description: e.message }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await templatesApi.delete(id, workspaceId!);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast.success("Message deleted");
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId] });
      setDeleting(false);
      setSelection(null);
      setDraft(draftOf(null));
      setMobileEditing(false);
    },
    onError: (e: Error) => toast.error("Could not delete the message", { description: e.message }),
  });

  const starters = useMutation({
    mutationFn: async () => {
      for (const s of STARTERS) {
        const { error } = await templatesApi.create({ name: s.name, type: s.type, message: s.message, workspace_id: workspaceId! });
        if (error) throw new Error(error.message);
      }
    },
    onSuccess: () => {
      toast.success("Added three starter messages");
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId] });
    },
    onError: (e: Error) => {
      toast.error("Could not add the starter messages", { description: e.message });
      qc.invalidateQueries({ queryKey: ["message-library", workspaceId] });
    },
  });

  const startNew = (d: Draft = draftOf(null)) => request({ kind: "new", draft: d });

  const empty = !list.isLoading && !list.isError && templates.length === 0;
  const showEditor = !!selection;

  return (
    <PageContainer width="wide">
      <ShowMeBanner hint="Have a look at the text and change anything you like." />
      <PageHeader
        title="Message Library"
        description="Write a message once, check it against what LinkedIn allows, try it on a real person and reuse it across campaigns."
        actions={canWrite ? <Button onClick={() => startNew()}><Plus /> New message</Button> : undefined}
      />

      {list.isError ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <span>{(list.error as Error).message}</span>
          <Button variant="outline" size="sm" onClick={() => list.refetch()}>Retry</Button>
        </div>
      ) : empty && !showEditor ? (
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon"><FileText /></EmptyMedia>
            <EmptyTitle>No messages yet</EmptyTitle>
            <EmptyDescription>Start with three written to fit LinkedIn's limits, or write your own.</EmptyDescription>
          </EmptyHeader>
          {canWrite && (
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => starters.mutate()} disabled={starters.isPending}>{starters.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />} Add three starter messages</Button>
              <Button variant="outline" onClick={() => startNew()}>Write my own</Button>
            </div>
          )}
        </Empty>
      ) : (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <div className={mobileEditing && showEditor ? "hidden lg:block" : "block"}>
            <div className="lg:sticky lg:top-4 lg:max-h-[calc(100svh-2rem)] lg:overflow-y-auto lg:pr-1">
              <TemplateList
                templates={visible}
                loading={list.isLoading}
                selectedId={selection?.kind === "existing" ? selection.id : null}
                search={search}
                onSearch={setSearch}
                type={type}
                onType={setType}
                onSelect={(t) => request({ kind: "existing", id: idOf(t) })}
              />
            </div>
          </div>
          <div className={mobileEditing && showEditor ? "block min-w-0" : "hidden min-w-0 lg:block"}>
            {showEditor ? (
              <div className="min-w-0 rounded-xl border bg-card p-4 sm:p-6">
                <Button variant="ghost" size="sm" className="-ml-2 mb-3 lg:hidden" onClick={() => request(null)}><ArrowLeft /> All messages</Button>
                <TemplateEditor
                  key={selection!.kind === "existing" ? selection!.id : "new"}
                  template={current}
                  draft={draft}
                  onChange={setDraft}
                  canWrite={canWrite}
                  saving={save.isPending}
                  onSave={() => save.mutate()}
                  onRevert={() => setDraft(saved)}
                  onDuplicate={() => current && startNew({ name: copyName(current.name), type: current.type ?? "connection_request", subject: current.subject ?? "", message: current.message })}
                  onSetDefault={() => current && setDefault.mutate(current)}
                  onDelete={() => setDeleting(true)}
                  onRestored={() => {
                    list.refetch().then((r) => {
                      const t = r.data?.find((x) => selection?.kind === "existing" && idOf(x) === selection.id);
                      if (t) setDraft(draftOf(t));
                    });
                  }}
                />
              </div>
            ) : (
              <Empty className="rounded-xl border border-dashed py-16">
                <EmptyHeader>
                  <EmptyMedia variant="icon"><FileText /></EmptyMedia>
                  <EmptyTitle>Pick a message</EmptyTitle>
                  <EmptyDescription>Choose one on the left to edit it, or start a new one.</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </div>
        </div>
      )}

      <AlertDialog open={pending !== "none"} onOpenChange={(o) => !o && setPending("none")}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your changes?</AlertDialogTitle>
            <AlertDialogDescription>This message has changes that are not saved. Moving on throws them away.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction onClick={() => { const n = pending; setPending("none"); if (n !== "none") { if (n === null) { setSelection(null); setMobileEditing(false); } else open(n); } }}>Discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {current && <DeleteDialog open={deleting} onOpenChange={setDeleting} template={current} busy={remove.isPending} onConfirm={() => remove.mutate(idOf(current))} />}
    </PageContainer>
  );
}

function DeleteDialog({ open, onOpenChange, template, busy, onConfirm }: { open: boolean; onOpenChange: (o: boolean) => void; template: MessageTemplateApiResponse; busy: boolean; onConfirm: () => void }) {
  const perf = usePerformance(open ? idOf(template) : null);
  const used = perf.data?.used_in.length ?? 0;
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete "{template.name || "Untitled"}"?</AlertDialogTitle>
          <AlertDialogDescription>
            {perf.isLoading ? "Checking where it is used." : used > 0 ? `It is used in ${used} campaign${used === 1 ? "" : "s"}. They keep the text they already have. ` : ""}
            This also deletes its version history and cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" disabled={busy} onClick={(e) => { e.preventDefault(); onConfirm(); }}>{busy ? "Deleting" : "Delete"}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
