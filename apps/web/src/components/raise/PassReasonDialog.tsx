import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { PassReason } from "@/lib/api/funding-raise-api";
import { PASS_REASONS, PASS_REASON_LABEL } from "@/lib/funding-raise";

/** Marking an investor as passed asks why, from a short list, so the funnel can show what put investors off. */
export function PassReasonDialog({ open, fundName, initial, busy, onCancel, onConfirm }: { open: boolean; fundName: string; initial?: PassReason | null; busy?: boolean; onCancel: () => void; onConfirm: (reason: PassReason) => void }) {
  const [reason, setReason] = useState<PassReason | null>(initial ?? null);
  useEffect(() => { if (open) setReason(initial ?? null); }, [open, initial]);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Why did {fundName} pass?</DialogTitle>
          <DialogDescription>Pick the closest reason. It shows up in your funnel, so you can see what to change in your pitch.</DialogDescription>
        </DialogHeader>
        <fieldset className="space-y-1.5">
          <legend className="sr-only">Reason</legend>
          {PASS_REASONS.map((r) => (
            <label key={r} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
              <input type="radio" name="pass-reason" value={r} checked={reason === r} onChange={() => setReason(r)} className="size-4 accent-primary" />
              {PASS_REASON_LABEL[r]}
            </label>
          ))}
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button onClick={() => reason && onConfirm(reason)} disabled={!reason || busy}>Mark as passed</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
