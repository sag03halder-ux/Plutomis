"use client";

import { useState } from "react";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { meetingNotesApi, meetingNotesErrorMessage, type Disclosure as DisclosureData } from "@/lib/api/meeting-notes-api";
import { useInvalidateMeetingNotes } from "@/hooks/useMeetingNotes";

/** The recording notice. Shown before the first recording or upload; accepting it is stored with the notice version. */
export function DisclosureCard({ disclosure, onAccepted, className }: { disclosure: DisclosureData; onAccepted?: () => void; className?: string }) {
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const invalidate = useInvalidateMeetingNotes();
  const accept = async () => {
    setBusy(true);
    try {
      await meetingNotesApi.acceptConsent(disclosure.version);
      await invalidate();
      onAccepted?.();
    } catch (e) {
      toast.error(meetingNotesErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={className} data-testid="disclosure">
      <h3 className="text-sm font-semibold">{disclosure.title}</h3>
      <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-muted-foreground">
        {disclosure.points.map((p) => <li key={p}>{p}</li>)}
      </ul>
      <div className="mt-3 flex items-start gap-2">
        <Checkbox id="mn-agree" checked={agree} onCheckedChange={(v) => setAgree(v === true)} className="mt-0.5" />
        <Label htmlFor="mn-agree" className="text-sm font-normal leading-5">{disclosure.accept_label}</Label>
      </div>
      <Button className="mt-3" size="sm" disabled={!agree || busy} onClick={accept}>{busy && <Loader2Icon className="animate-spin" />} Continue</Button>
    </div>
  );
}
