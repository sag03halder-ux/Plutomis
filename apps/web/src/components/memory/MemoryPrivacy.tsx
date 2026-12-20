"use client";

/** Settings and data controls: who may add team memories (owner or admin), export and erase (compliance). */
import { useState } from "react";
import { Download, ShieldCheck, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const ERASE_PHRASE = "ERASE ALL MEMORIES";

export function MemoryPrivacy({
  isAdmin, sharedAllowed, onToggleShared, togglePending, onExport, onErase,
}: {
  isAdmin: boolean;
  sharedAllowed: boolean;
  onToggleShared: (allowed: boolean) => void;
  togglePending: boolean;
  onExport: (mode: "mine" | "workspace") => void;
  onErase: (mode: "mine" | "workspace", confirm?: string) => void;
}) {
  const [erase, setErase] = useState<null | "mine" | "workspace">(null);
  const [phrase, setPhrase] = useState("");
  const close = () => { setErase(null); setPhrase(""); };

  return (
    <section aria-labelledby="memory-data-title" className="space-y-4 rounded-lg border bg-card p-4">
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-4 text-muted-foreground" />
        <h2 id="memory-data-title" className="text-sm font-medium">Sharing and your data</h2>
      </div>

      {isAdmin ? (
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-0.5">
            <Label htmlFor="members-share" className="text-sm">Members can add team memories</Label>
            <p className="text-xs text-muted-foreground">Team memories shape Pluto&apos;s answers for everyone. When this is off, only owners and admins can add them; members still keep personal memories.</p>
          </div>
          <Switch id="members-share" checked={sharedAllowed} disabled={togglePending} onCheckedChange={onToggleShared} />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{sharedAllowed ? "Members of this workspace can add team memories." : "Only owners and admins can add team memories here. Your personal memories stay yours."}</p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => onExport("mine")}><Download /> Export my memories</Button>
        <Button size="sm" variant="outline" onClick={() => setErase("mine")}><Trash2 /> Erase my memories</Button>
        {isAdmin && <Button size="sm" variant="outline" onClick={() => onExport("workspace")}><Download /> Export team memories</Button>}
        {isAdmin && <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" onClick={() => setErase("workspace")}><Trash2 /> Erase all memories</Button>}
      </div>
      <p className="text-xs text-muted-foreground">Erasing deletes the memories for good, it is not the same as archiving. Chats are kept for 30 days; memories stay until you archive or erase them.</p>

      <AlertDialog open={erase !== null} onOpenChange={(o) => !o && close()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{erase === "workspace" ? "Erase every memory in this workspace?" : "Erase your personal memories?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {erase === "workspace"
                ? "This permanently deletes team memories and everyone's personal ones, and cannot be undone."
                : "This permanently deletes the memories you keep just for yourself. Team memories you wrote stay, without your name."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {erase === "workspace" && (
            <div className="space-y-1.5">
              <Label htmlFor="erase-phrase">Type {ERASE_PHRASE} to confirm</Label>
              <Input id="erase-phrase" value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={erase === "workspace" && phrase !== ERASE_PHRASE}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (erase) onErase(erase, erase === "workspace" ? phrase : undefined); close(); }}
            >
              Erase
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
