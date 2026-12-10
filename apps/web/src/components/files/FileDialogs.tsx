"use client";

/** Small dialogs for the Files page: name a folder, rename a file, move a file, confirm a delete. */

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { FolderNode } from "@/components/files/file-model";
import { flattenTree } from "@/components/files/file-model";

const TOP = "__top__";

/** One text field and a confirm button. Used for new folders, folder renames and file renames. */
export function NameDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  initial,
  confirmLabel,
  busy,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description?: string;
  label: string;
  initial: string;
  confirmLabel: string;
  busy?: boolean;
  onSubmit: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    if (open) setValue(initial);
  }, [open, initial]);
  const trimmed = value.trim();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (trimmed && !busy) onSubmit(trimmed);
          }}
          className="space-y-4"
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="files-name-input">{label}</Label>
            <Input id="files-name-input" autoFocus value={value} onChange={(e) => setValue(e.target.value)} maxLength={255} onFocus={(e) => e.currentTarget.select()} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!trimmed || busy}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MoveDialog({
  open,
  onOpenChange,
  tree,
  currentFolderId,
  fileName,
  busy,
  onMove,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  tree: FolderNode[];
  currentFolderId: string | null;
  fileName: string;
  busy?: boolean;
  onMove: (folderId: string | null) => void;
}) {
  const [target, setTarget] = useState<string>(currentFolderId ?? TOP);
  useEffect(() => {
    if (open) setTarget(currentFolderId ?? TOP);
  }, [open, currentFolderId]);
  const unchanged = target === (currentFolderId ?? TOP);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Move file</DialogTitle>
          <DialogDescription className="break-words">Choose where to put {fileName}.</DialogDescription>
        </DialogHeader>
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger aria-label="Destination folder">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={TOP}>Top level</SelectItem>
            {flattenTree(tree).map((f) => (
              <SelectItem key={f.id} value={f.id}>
                <span style={{ paddingLeft: f.depth * 12 }}>{f.name}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={unchanged || busy} onClick={() => onMove(target === TOP ? null : target)}>
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ConfirmDelete({
  open,
  onOpenChange,
  title,
  description,
  warning,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  /** Shown under the description in its own box (for example where a file is used). Never blocks the delete. */
  warning?: string | null;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
          {warning && (
            <p role="status" data-testid="delete-usage-warning" className="rounded-md border border-warning/50 bg-warning-bg/60 px-3 py-2 text-sm text-warning-fg">
              {warning}
            </p>
          )}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={onConfirm}>
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
