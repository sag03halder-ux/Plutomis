import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { AlertCircle, Check, Copy, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SETTINGS_USAGE_PATH } from "@/components/credits/format";
import { ApiError } from "@/lib/api/http";
import { isCreditsExhausted } from "@/lib/api/ai-credits-api";
import { fundraisingIntroApi, type IntroDraft, type IntroRoute } from "@/lib/api/fundraising-intro-api";

/** What the person reads when a draft could not be written. The words never include the server's raw error. */
export function draftErrorText(err: unknown): { kind: "credits" | "limit" | "other"; text: string } {
  if (isCreditsExhausted(err)) return { kind: "credits", text: "Your AI credits are used up, so Xupy cannot write drafts right now." };
  if (err instanceof ApiError && err.status === 429) return { kind: "limit", text: "Too many drafts this hour. Try again later." };
  if (err instanceof ApiError && err.status === 400 && err.message) return { kind: "other", text: err.message };
  return { kind: "other", text: "Could not write the drafts. Please try again." };
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function DraftField({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={async () => {
            if (await copyText(value)) {
              setCopied(true);
              toast.success("Copied");
              window.setTimeout(() => setCopied(false), 2000);
            } else toast.error("Could not copy. Select the text and copy it by hand.");
          }}
        >
          {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <Textarea id={id} value={value} onChange={(e) => onChange(e.target.value)} rows={6} className="min-h-32 resize-y" />
    </div>
  );
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  leadId: string;
  investorName: string;
  /** the routes that name a person the founder could ask (portfolio founders and colleagues who are connected) */
  connectors: IntroRoute[];
}

/** Two drafts for asking for an introduction. They are text to read, edit and copy: nothing is saved and nothing is sent. */
export function IntroDraftDialog({ open, onOpenChange, leadId, investorName, connectors }: Props) {
  const [connectorId, setConnectorId] = useState<string>(connectors[0]?.lead_id ?? "");
  const [message, setMessage] = useState("");
  const [blurb, setBlurb] = useState("");
  const [missingProfile, setMissingProfile] = useState(false);
  const write = useMutation({
    mutationFn: () => fundraisingIntroApi.draft(leadId, connectorId || connectors[0]?.lead_id || null),
    onSuccess: (d: IntroDraft) => {
      setMessage(d.message_to_connector);
      setBlurb(d.forwardable_blurb);
      setMissingProfile(d.missing_profile);
    },
  });
  const written = write.isSuccess;
  const err = write.isError ? draftErrorText(write.error) : null;
  const connector = connectors.find((c) => c.lead_id === connectorId) ?? connectors[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Draft an intro to {investorName}</DialogTitle>
          <DialogDescription>Xupy writes two short messages from facts in your workspace. Nothing is sent: read them, change them, and send them yourself.</DialogDescription>
        </DialogHeader>

        {connectors.length > 1 && (
          <div className="space-y-1.5">
            <Label htmlFor="intro-connector">Who to ask</Label>
            <select
              id="intro-connector"
              value={connectorId}
              onChange={(e) => setConnectorId(e.target.value)}
              disabled={write.isPending}
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {connectors.map((c) => (
                <option key={c.lead_id} value={c.lead_id}>
                  {c.name}
                  {c.kind === "portfolio_founder" && c.company ? `, founder of ${c.company}` : c.kind === "colleague" ? `, at the fund` : ""}
                </option>
              ))}
            </select>
          </div>
        )}
        {connectors.length === 1 && connector && <p className="text-sm text-muted-foreground">{connector.why}</p>}

        {err && (
          <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <div>
              <p>{err.text}</p>
              {err.kind === "credits" && <Link to={SETTINGS_USAGE_PATH} className="mt-1 inline-block font-medium underline underline-offset-2">See usage and credits</Link>}
            </div>
          </div>
        )}

        {write.isPending && <p aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Xupy is writing the drafts</p>}

        {written && (
          <div className="space-y-4">
            {missingProfile && (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm">
                Your business profile does not say what your company does, so these drafts stay general.{" "}
                <Link to="/settings?tab=business-profile" className="font-medium underline underline-offset-2">Add it in your business profile</Link>
              </p>
            )}
            <DraftField id="intro-message" label={`Message to ${connector?.name ?? "your contact"}`} value={message} onChange={setMessage} />
            <DraftField id="intro-blurb" label="Note they can forward" value={blurb} onChange={setBlurb} />
          </div>
        )}

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
          <Button type="button" onClick={() => write.mutate()} disabled={write.isPending || connectors.length === 0}>
            {write.isPending ? <Loader2 className="animate-spin" /> : <Sparkles />} {written ? "Write again" : "Write drafts"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
