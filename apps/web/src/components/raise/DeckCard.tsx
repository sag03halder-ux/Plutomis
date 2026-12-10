import { useRef, useState, type DragEvent } from "react";
import { Copy, Download, ExternalLink, FileText, Link2, Loader2, MoreHorizontal, Plus, Replace, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog, SectionCard, StatusBadge } from "@/components/ds";
import { formatDay } from "@/components/crm/crm-format";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fetchDeckBlob, type DeckLink } from "@/lib/api/funding-raise-deck-api";
import { DECK_ACCEPT, EXPIRY_OPTIONS, KIND_LABEL, STATUS_LABEL, deckFileProblem, deckLinkUrl, formatBytes, viewsText } from "@/lib/raise-deck";
import { deckViews } from "@/lib/funding-raise";
import { cn } from "@/lib/utils";
import { useCreateLink, useRaiseDeck, useRemoveDeck, useRevokeLink, useUploadDeck } from "./deck-hooks";
import { isUnavailable } from "./raise-hooks";
import { RaiseError } from "./RaiseStates";

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const TONE: Record<DeckLink["status"], "success" | "neutral" | "warning"> = { active: "success", expired: "warning", revoked: "neutral" };

function LinkRow({ link, canWrite, onRevoke }: { link: DeckLink; canWrite: boolean; onRevoke: (l: DeckLink) => void }) {
  const url = deckLinkUrl(window.location.origin, link);
  const active = link.status === "active";
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3" data-testid="deck-link" data-status={link.status}>
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">{link.label || "Share link"}</span>
          <StatusBadge tone={TONE[link.status]}>{STATUS_LABEL[link.status]}</StatusBadge>
        </div>
        <p className="text-xs text-muted-foreground">
          {viewsText(link.view_count)}
          {link.last_viewed_at ? `, last viewed ${formatDay(link.last_viewed_at)}` : ", not viewed yet"}
          {". "}
          {link.status === "revoked" ? `Switched off ${formatDay(link.revoked_at)}.` : link.expires_at ? `${link.status === "expired" ? "Expired" : "Expires"} ${formatDay(link.expires_at)}.` : "No expiry."}
        </p>
      </div>
      {active && (
        <div className="flex gap-2">
          <Button type="button" size="sm" variant="outline" className="max-sm:h-11" onClick={async () => (await copyText(url)) ? toast.success("Link copied") : toast.error("Could not copy. Select the link and copy it by hand.", { description: url })}><Copy aria-hidden /> Copy link</Button>
          {canWrite && <Button type="button" size="sm" variant="ghost" className="text-destructive hover:text-destructive max-sm:h-11" onClick={() => onRevoke(link)}>Revoke</Button>}
        </div>
      )}
    </li>
  );
}

/**
 * The pitch deck on the raise profile. One row for the deck with ONE main action (Preview for a PDF, Download for a PowerPoint) and the rest (download,
 * replace, delete) in a menu, so the row reads at a glance. With no deck the card is a drop zone. Share links sit below with their view counts; a new link
 * is made from a small form that opens on demand.
 */
export function DeckCard({ canWrite }: { canWrite: boolean }) {
  const q = useRaiseDeck();
  const [progress, setProgress] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const upload = useUploadDeck((f) => setProgress(f));
  const remove = useRemoveDeck();
  const revoke = useRevokeLink();
  const create = useCreateLink();
  const input = useRef<HTMLInputElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [toRevoke, setToRevoke] = useState<DeckLink | null>(null);
  const [label, setLabel] = useState("");
  const [expiry, setExpiry] = useState("none");
  const [opening, setOpening] = useState<"preview" | "download" | null>(null);
  const [newLink, setNewLink] = useState(false);
  const [over, setOver] = useState(false);

  // when the suite is off the profile form already says so
  if (q.isError) return isUnavailable(q.error) ? null : <RaiseError error={q.error} what="your pitch deck" onRetry={() => q.refetch()} />;
  if (q.isLoading || !q.data) {
    return (
      <SectionCard title="Pitch deck">
        <div className="flex items-center gap-3" aria-busy="true" aria-label="Loading your pitch deck"><Skeleton className="size-10 rounded-md" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-3 w-1/2" /></div></div>
      </SectionCard>
    );
  }
  const { deck, links, limits } = q.data;
  const uploading = upload.isPending;
  const views = deckViews(links);

  const pick = (file: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!file) return;
    const p = deckFileProblem(file, limits.max_upload_mb);
    setProblem(p);
    if (p) return;
    setProgress(0);
    upload.mutate(file, { onSettled: () => setProgress(null) });
  };
  const drop = canWrite && !uploading
    ? {
        onDragOver: (e: DragEvent) => { e.preventDefault(); setOver(true); },
        onDragLeave: () => setOver(false),
        onDrop: (e: DragEvent) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files?.[0]); },
      }
    : {};
  const open = async (mode: "preview" | "download") => {
    if (!deck) return;
    setOpening(mode);
    // a tab opened in the click itself is not blocked as a pop-up; it is pointed at the file once the bytes arrive
    const tab = mode === "preview" ? window.open("about:blank", "_blank") : null;
    try {
      const blob = await fetchDeckBlob(mode === "preview" ? "inline" : "attachment");
      if (mode === "preview" && tab) { tab.location.href = URL.createObjectURL(blob); } else saveBlob(blob, deck.name);
    } catch (e) {
      tab?.close();
      toast.error("Could not open the deck", { description: (e as Error).message });
    } finally {
      setOpening(null);
    }
  };
  const main = deck?.kind === "pdf" ? "preview" : "download";

  return (
    <SectionCard
      title={<span id="deck">Pitch deck</span>}
      description={`Upload your deck once, then share it with investors by email and LinkedIn. PDF or PowerPoint (.pptx), up to ${limits.max_upload_mb} MB. Private to your workspace.`}
    >
      <div className="space-y-5" data-testid="deck-card">
        <input ref={input} type="file" accept={DECK_ACCEPT} className="sr-only" tabIndex={-1} aria-label="Choose your pitch deck file" data-testid="deck-input" onChange={(e) => pick(e.target.files?.[0])} />

        {deck ? (
          <div className={cn("flex flex-wrap items-center gap-3 rounded-lg border p-3 transition-colors", over && "border-primary bg-primary/5")} data-testid="deck-current" {...drop}>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden><FileText className="size-5" /></span>
            <div className="min-w-0 flex-1 basis-48">
              <p className="truncate text-sm font-medium" title={deck.name}>{deck.name}</p>
              <p className="text-xs text-muted-foreground">{KIND_LABEL[deck.kind]}, {formatBytes(deck.size_bytes)}, uploaded {formatDay(deck.uploaded_at)}</p>
              <p className="text-xs text-muted-foreground" data-testid="deck-views">{viewsText(views.views)} across your links{views.last ? `, last ${formatDay(views.last)}` : ""}</p>
            </div>
            <div className="flex items-center gap-2 max-sm:w-full">
              <Button type="button" size="sm" variant="outline" className="max-sm:h-11 max-sm:flex-1" disabled={opening !== null} onClick={() => open(main)}>
                {opening === main ? <Loader2 className="animate-spin" aria-hidden /> : main === "preview" ? <ExternalLink aria-hidden /> : <Download aria-hidden />} {main === "preview" ? "Preview" : "Download"}
              </Button>
              {(main === "preview" || canWrite) && <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" size="icon" variant="ghost" className="size-8 max-sm:size-11" aria-label="More deck actions"><MoreHorizontal aria-hidden /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  {main === "preview" && <DropdownMenuItem disabled={opening !== null} onSelect={() => open("download")}><Download aria-hidden /> Download</DropdownMenuItem>}
                  {canWrite && <DropdownMenuItem disabled={uploading} onSelect={() => input.current?.click()}><Replace aria-hidden /> Replace</DropdownMenuItem>}
                  {canWrite && <><DropdownMenuSeparator /><DropdownMenuItem disabled={uploading} className="text-destructive focus:text-destructive" onSelect={() => setConfirmDelete(true)}><Trash2 aria-hidden /> Delete</DropdownMenuItem></>}
                </DropdownMenuContent>
              </DropdownMenu>}
            </div>
          </div>
        ) : (
          <div className={cn("rounded-lg border border-dashed p-6 text-center transition-colors", over && "border-primary bg-primary/5")} data-testid="deck-empty" {...drop}>
            <Upload className="mx-auto size-6 text-muted-foreground" aria-hidden />
            <p className="mt-2 text-sm font-medium">No deck uploaded yet</p>
            <p className="mt-1 text-sm text-muted-foreground">{canWrite ? "Drop your deck here, or choose the file. It is then ready to share from every investor in your pipeline." : "An owner or member can upload the deck."}</p>
            {canWrite && <Button type="button" className="mt-3 max-sm:h-11" disabled={uploading} onClick={() => input.current?.click()}><Upload aria-hidden /> Upload deck</Button>}
          </div>
        )}

        {uploading && (
          <div className="space-y-1.5" role="status" aria-live="polite">
            <p className="text-sm text-muted-foreground">Uploading {Math.round((progress ?? 0) * 100)}%</p>
            <Progress value={Math.round((progress ?? 0) * 100)} className="h-2" aria-label="Upload progress" />
          </div>
        )}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        {deck && <p className="text-xs text-muted-foreground">A replaced deck is what your existing links show from then on. Email cannot carry attachments yet, so emails carry a private link to the deck.</p>}

        {deck && (
          <section aria-label="Share links" className="space-y-3 border-t pt-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-medium">Share links</h3>
                <p className="text-xs text-muted-foreground">Anyone with a link can open the deck without logging in. You see how many times it was opened and when, nothing about who.</p>
              </div>
              {canWrite && !newLink && <Button type="button" size="sm" variant="outline" className="max-sm:h-11" onClick={() => setNewLink(true)}><Plus aria-hidden /> New link</Button>}
            </div>
            {canWrite && newLink && (
              <div className="flex flex-wrap items-end gap-3 rounded-lg bg-muted/40 p-3" data-testid="new-link-form">
                <div className="min-w-0 flex-1 basis-48 space-y-1.5">
                  <Label htmlFor="deck-link-label">Name (optional)</Label>
                  <Input id="deck-link-label" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="For example, Seed list" className="bg-background max-sm:h-11" autoFocus />
                </div>
                <div className="w-36 space-y-1.5">
                  <Label htmlFor="deck-link-expiry">Expires</Label>
                  <Select value={expiry} onValueChange={setExpiry}>
                    <SelectTrigger id="deck-link-expiry" className="bg-background max-sm:h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>{EXPIRY_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="flex gap-2">
                  <Button type="button" variant="ghost" className="max-sm:h-11" onClick={() => { setNewLink(false); setLabel(""); }}>Cancel</Button>
                  <Button type="button" className="max-sm:h-11" disabled={create.isPending} onClick={() => create.mutate({ label: label.trim() || null, expires_in_days: EXPIRY_OPTIONS.find((o) => o.value === expiry)?.days ?? null }, { onSuccess: () => { setLabel(""); setNewLink(false); } })}>
                    {create.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Link2 aria-hidden />} Create link
                  </Button>
                </div>
              </div>
            )}
            {links.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="deck-no-links">No share links yet. Opening an investor in your pipeline also makes one for them.</p>
            ) : (
              <ul className="divide-y rounded-lg border px-3" aria-label="Share links list">{links.map((l) => <LinkRow key={l.id} link={l} canWrite={canWrite} onRevoke={setToRevoke} />)}</ul>
            )}
          </section>
        )}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete your pitch deck?"
        description="The file is removed and every share link stops working. Investors who open an old link see that it is not valid."
        confirmLabel="Delete deck"
        destructive
        onConfirm={async () => { await remove.mutateAsync().catch(() => undefined); setConfirmDelete(false); }}
      />
      <ConfirmDialog
        open={!!toRevoke}
        onOpenChange={(o) => { if (!o) setToRevoke(null); }}
        title={`Switch off ${toRevoke?.label ? `"${toRevoke.label}"` : "this link"}?`}
        description="Anyone who opens it afterwards sees that it is not valid. You can make a new link at any time."
        confirmLabel="Revoke link"
        destructive
        onConfirm={async () => { if (toRevoke) await revoke.mutateAsync(toRevoke.id).catch(() => undefined); setToRevoke(null); }}
      />
    </SectionCard>
  );
}
