import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CLIENT_REJECTION_REASONS, REJECTION_REASONS, type RejectionReason } from "@/lib/api/recruit-api";
import { REJECTION_LABEL } from "@/lib/recruit";
import { cn } from "@/lib/utils";

/** Rejecting asks why (one reason from a short list), so the job can later show where candidates drop out. Nothing is sent to the candidate. */
/** `client`: the client said no (agency mode): the client reasons, and the words say so. */
export function RejectDialog({ open, who, busy, onCancel, onConfirm, client = false }: { open: boolean; who: string; busy?: boolean; onCancel: () => void; onConfirm: (reason: RejectionReason) => void; client?: boolean }) {
  const reasons: readonly RejectionReason[] = client ? CLIENT_REJECTION_REASONS : REJECTION_REASONS;
  const [reason, setReason] = useState<RejectionReason | null>(null);
  useEffect(() => { if (open) setReason(null); }, [open]);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{client ? `The client said no to ${who}?` : `Reject ${who}?`}</DialogTitle>
          <DialogDescription>{client ? "Pick the client's main reason. Nothing is sent to the candidate." : "Pick the main reason. Nothing is sent to them; a running sequence on this job keeps its own rules."}</DialogDescription>
        </DialogHeader>
        <div role="radiogroup" aria-label="Rejection reason" className="grid grid-cols-2 gap-2">
          {reasons.map((r) => (
            <button
              key={r}
              type="button"
              role="radio"
              aria-checked={reason === r}
              onClick={() => setReason(r)}
              className={cn("rounded-md border px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:py-3", reason === r ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted")}
            >
              {REJECTION_LABEL[r]}
            </button>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel} className="max-sm:h-11">Cancel</Button>
          <Button disabled={!reason || busy} onClick={() => reason && onConfirm(reason)} className="max-sm:h-11">{client ? "Mark as client rejected" : "Reject"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
