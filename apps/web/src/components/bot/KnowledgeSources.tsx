/**
 * The sources a bot may use: SOP documents, Docs and Files. A member attaches them on purpose (nothing is visible to the
 * bot until then) and marks each shareable or internal. Files that came from leads never appear in the picker.
 */
import { useMemo, useState } from "react";
import { FileTextIcon, FolderOpenIcon, BookOpenIcon, PlusIcon, SearchIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAttachable, type useBotActions } from "@/hooks/useBot";
import type { Attachable, Classification, SourceType, SourceView } from "@/lib/api/bot-api";
import { CLASS_INFO, SOURCE_TYPE_LABEL } from "@/lib/bot";
import { ClassBadge } from "./BotBits";
import { Badge } from "@/components/ui/badge";

const TYPE_ICON: Partial<Record<SourceType, typeof FileTextIcon>> = { sop_document: FileTextIcon, doc: BookOpenIcon, file: FolderOpenIcon };
export const DOCUMENT_TYPES: SourceType[] = ["sop_document", "doc", "file"];

type Actions = ReturnType<typeof useBotActions>;

/** One row per attached source: what it is, its class, an on/off switch and remove. */
export function SourceRows(props: { sources: SourceView[]; actions: Actions; canEdit: boolean; emptyText: string; loading?: boolean }) {
  if (props.loading) return <div className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>;
  if (props.sources.length === 0)
    return (
      <Empty className="border border-dashed py-8">
        <EmptyHeader>
          <EmptyMedia variant="icon"><FileTextIcon /></EmptyMedia>
          <EmptyTitle>No sources yet</EmptyTitle>
          <EmptyDescription>{props.emptyText}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  return (
    <ul className="divide-y rounded-lg border">
      {props.sources.map((s) => {
        const Icon = TYPE_ICON[s.source_type] ?? FileTextIcon;
        return (
          <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1 basis-48">
              <p className="truncate text-sm font-medium">{s.title}</p>
              <p className="truncate text-xs text-muted-foreground">
                {SOURCE_TYPE_LABEL[s.source_type]}
                {s.detail ? `, ${s.detail}` : ""}
                {!s.available ? ", no longer available" : ""}
              </p>
            </div>
            {props.canEdit ? (
              <Select
                value={s.classification ?? undefined}
                onValueChange={(v) => props.actions.updateSource.mutate({ id: s.id, classification: v as Classification })}
              >
                <SelectTrigger className="h-8 w-36" aria-label={`Class of ${s.title}`}>
                  <SelectValue placeholder="Choose a class" />
                </SelectTrigger>
                <SelectContent>
                  {(["shareable", "internal"] as Classification[]).map((c) => (
                    <SelectItem key={c} value={c}>
                      {CLASS_INFO[c].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <ClassBadge classification={s.classification} />
            )}
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch checked={s.enabled} disabled={!props.canEdit} onCheckedChange={(on) => props.actions.updateSource.mutate({ id: s.id, enabled: on })} aria-label={`Use ${s.title}`} />
              {s.enabled ? "On" : "Off"}
            </label>
            {props.canEdit && (
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove ${s.title}`} onClick={() => props.actions.detach.mutate(s.id)}>
                <Trash2Icon />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The dialog to attach documents. Several can be added at once with one class. */
export function SourcePicker(props: { campaignId: string | null; open: boolean; onOpenChange: (open: boolean) => void; actions: Actions }) {
  const [type, setType] = useState<"sop_document" | "doc" | "file">("sop_document");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Record<string, Attachable>>({});
  const [classification, setClassification] = useState<Classification>("shareable");
  const [busy, setBusy] = useState(false);
  const params = useMemo(() => ({ type, q: q.trim() || undefined }), [type, q]);
  const list = useAttachable(props.campaignId, params, props.open);
  const keyOf = (a: Attachable) => `${a.source_type}:${a.source_id}`;
  const count = Object.keys(picked).length;

  const add = async () => {
    setBusy(true);
    try {
      for (const a of Object.values(picked)) await props.actions.attach.mutateAsync({ source_type: a.source_type, source_id: a.source_id, classification });
      setPicked({});
      props.onOpenChange(false);
    } catch {
      /* the mutation already showed the error; keep the dialog open so nothing is lost */
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(o) => { props.onOpenChange(o); if (!o) setPicked({}); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Add knowledge</DialogTitle>
          <DialogDescription>The bot only sees what you add here. Files received from leads can never be added.</DialogDescription>
        </DialogHeader>
        <Tabs value={type} onValueChange={(v) => setType(v as typeof type)}>
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="sop_document">SOP documents</TabsTrigger>
            <TabsTrigger value="doc">Docs</TabsTrigger>
            <TabsTrigger value="file">Files</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input aria-label="Search sources" className="pl-9" placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="max-h-72 overflow-y-auto rounded-lg border" aria-live="polite">
          {list.isPending ? (
            <div className="space-y-2 p-3"><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /></div>
          ) : list.isError ? (
            <p role="alert" className="p-4 text-sm text-destructive">We could not load your {SOURCE_TYPE_LABEL[type].toLowerCase()}s. <button className="underline" onClick={() => list.refetch()}>Try again</button></p>
          ) : (list.data?.items.length ?? 0) === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              {q ? "Nothing matches that search." : type === "sop_document" ? "No SOP documents yet. Upload one in a campaign's legacy settings or the Files page." : type === "doc" ? "No Docs can be added yet. Only Docs shared with the workspace and open to AI appear here." : "No Files yet. Files received from leads are never listed."}
            </p>
          ) : (
            <ul className="divide-y">
              {list.data!.items.map((a) => (
                <li key={keyOf(a)}>
                  <label className={`flex items-center gap-3 px-3 py-2.5 text-sm ${a.attached ? "opacity-60" : "cursor-pointer hover:bg-muted/50"}`}>
                    <Checkbox
                      checked={a.attached || keyOf(a) in picked}
                      disabled={a.attached}
                      onCheckedChange={(on) => setPicked((p) => { const n = { ...p }; if (on) n[keyOf(a)] = a; else delete n[keyOf(a)]; return n; })}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{a.title}</span>
                      {a.detail && <span className="block truncate text-xs text-muted-foreground">{a.detail}</span>}
                    </span>
                    {a.attached && <Badge variant="outline">Added</Badge>}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Add as</span>
          <Select value={classification} onValueChange={(v) => setClassification(v as Classification)}>
            <SelectTrigger className="h-8 w-40" aria-label="Class for the added sources"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(["shareable", "internal"] as Classification[]).map((c) => <SelectItem key={c} value={c}>{CLASS_INFO[c].label}</SelectItem>)}
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">{CLASS_INFO[classification].hint}</span>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => props.onOpenChange(false)}>Cancel</Button>
          <Button disabled={count === 0 || busy} onClick={add}>
            <PlusIcon /> {busy ? "Adding" : count > 0 ? `Add ${count} source${count === 1 ? "" : "s"}` : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
