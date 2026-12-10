"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { accountsApi, type ConnectInviteExpiryHours, type CreatedConnectInvite } from "@/lib/api/accounts-api";
import { formatInviteDate } from "./connect-invite-model";

const EXPIRY: Array<{ hours: ConnectInviteExpiryHours; label: string }> = [
  { hours: 24, label: "1 day" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
];
export const LABEL_MAX = 80;

/** Copy to the clipboard; when the browser refuses, select the text in `fallback` and use the older copy command. */
async function copyText(text: string, fallback: HTMLInputElement | null): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    if (!fallback) return false;
    fallback.focus();
    fallback.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    }
  }
}

/**
 * Make a LinkedIn connect link: someone without a Plutomis account opens it, signs in to LinkedIn, and their account is connected to this
 * workspace (using a seat). The link itself is shown once, right after Create: the server keeps only a hash of it.
 */
export function ConnectInviteDialog({
  open,
  onOpenChange,
  workspaceId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string | null;
  onCreated: (invite: CreatedConnectInvite) => void;
}) {
  const [label, setLabel] = useState("");
  const [hours, setHours] = useState<ConnectInviteExpiryHours>(72);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedConnectInvite | null>(null);
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const linkRef = useRef<HTMLInputElement>(null);

  // A fresh form every time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setLabel("");
    setHours(72);
    setBusy(false);
    setError(null);
    setCreated(null);
    setCopied(null);
  }, [open]);

  useEffect(() => {
    if (copied !== "yes") return;
    const t = setTimeout(() => setCopied(null), 2500);
    return () => clearTimeout(t);
  }, [copied]);

  const create = async () => {
    if (!workspaceId || busy) return;
    setBusy(true);
    setError(null);
    const trimmed = label.trim().slice(0, LABEL_MAX);
    const { data, error: err } = await accountsApi.createConnectInvite({ workspace_id: workspaceId, expires_in_hours: hours, ...(trimmed ? { label: trimmed } : {}) });
    setBusy(false);
    const invite = data?.invite;
    if (err || !invite?.url) {
      // A seat refusal (409) and other refusals carry a message meant for the person: show it as it is.
      setError(err?.message && err.message !== "Request failed" ? err.message : "Could not make the link. Try again.");
      return;
    }
    setCreated(invite);
    onCreated(invite);
  };

  const copy = async () => {
    if (!created) return;
    setCopied((await copyText(created.url, linkRef.current)) ? "yes" : "failed");
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-w-[calc(100vw-2rem)] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Send connect link</DialogTitle>
          <DialogDescription>Send this link to someone so they can connect their LinkedIn account here. They do not need a Plutomis account.</DialogDescription>
        </DialogHeader>

        {created ? (
          <div className="grid gap-3">
            <Label htmlFor="connect-invite-url">Connect link</Label>
            <div className="flex gap-2">
              <Input id="connect-invite-url" ref={linkRef} readOnly value={created.url} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 font-mono text-xs" />
              <Button type="button" variant="outline" onClick={() => void copy()} aria-label={copied === "yes" ? "Copied" : "Copy link"} className="shrink-0">
                {copied === "yes" ? <Check aria-hidden /> : <Copy aria-hidden />}
                {copied === "yes" ? "Copied" : "Copy"}
              </Button>
            </div>
            {copied === "failed" && (
              <p role="alert" className="text-sm text-danger-fg">
                Could not copy. Select the link and copy it by hand.
              </p>
            )}
            <p className="text-sm text-muted-foreground">
              Works once. Expires {formatInviteDate(created.expires_at)}. Copy it now; you can always make a new one.
            </p>
          </div>
        ) : (
          <form
            id="connect-invite-form"
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="connect-invite-label">
                Who is it for? <span className="font-normal text-muted-foreground">(optional)</span>
              </Label>
              <Input id="connect-invite-label" value={label} maxLength={LABEL_MAX} onChange={(e) => setLabel(e.target.value)} placeholder="For example, a name or a team" autoComplete="off" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="connect-invite-expiry">Link works for</Label>
              <Select value={String(hours)} onValueChange={(v) => setHours(Number(v) as ConnectInviteExpiryHours)}>
                <SelectTrigger id="connect-invite-expiry" aria-label="Link works for">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY.map((o) => (
                    <SelectItem key={o.hours} value={String(o.hours)}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-sm text-muted-foreground">The account will be connected to this workspace and use a seat.</p>
            {error && (
              <p role="alert" className="rounded-md border border-danger/30 bg-danger-bg px-3 py-2 text-sm text-danger-fg">
                {error}
              </p>
            )}
          </form>
        )}

        <DialogFooter className="gap-2 sm:gap-0">
          {created ? (
            <Button type="button" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          ) : (
            <>
              <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" form="connect-invite-form" disabled={busy || !workspaceId}>
                {busy && <Loader2 className="animate-spin" aria-hidden />}
                Create link
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
