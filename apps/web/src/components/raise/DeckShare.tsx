import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Linkedin, Loader2, Mail } from "lucide-react";
import { toast } from "sonner";
import { formatDay } from "@/components/crm/crm-format";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { getTargetDeckLink, type DeckLink } from "@/lib/api/funding-raise-deck-api";
import { queryKeys } from "@/lib/query";
import { buildDeckDraft, deckLinkUrl, type DraftChannel } from "@/lib/raise-deck";
import { useRaiseDeck } from "./deck-hooks";
import { copyText } from "./DeckCard";

const CHANNEL: Record<DraftChannel, { label: string; field: string }> = {
  email: { label: "Email draft", field: "deck-draft-email" },
  linkedin: { label: "LinkedIn message draft", field: "deck-draft-linkedin" },
};

/**
 * In the investor drawer: share the deck with this investor. "Attach deck" (email) and "Add deck link" (LinkedIn) each make this investor their own
 * private link (or reuse it) and write a short message that carries it. The message is a draft in a box: read it, change it, copy it and send it yourself.
 * Nothing is sent from here, and no sending limit, working hour or message check is involved.
 */
export function DeckShare({ targetId, canWrite }: { targetId: string; canWrite: boolean }) {
  const deck = useRaiseDeck();
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [made, setMade] = useState<{ channel: DraftChannel; link: DeckLink; subject: string | null; body: string } | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  const make = useMutation({
    mutationFn: async (channel: DraftChannel) => ({ channel, ...(await getTargetDeckLink(targetId)) }),
    onSuccess: ({ channel, link }) => {
      const draft = buildDeckDraft(channel, deckLinkUrl(window.location.origin, link));
      setMade({ channel, link, ...draft });
      setSubject(draft.subject ?? "");
      setBody(draft.body);
      qc.invalidateQueries({ queryKey: queryKeys.fundingRaise.deck(workspaceId) });
    },
    onError: (e: Error) => toast.error("Could not make the draft", { description: e.message }),
  });
  const copy = async (what: string, text: string) => {
    if (await copyText(text)) {
      setCopied(what);
      toast.success("Copied");
      window.setTimeout(() => setCopied((c) => (c === what ? null : c)), 2000);
    } else toast.error("Could not copy. Select the text and copy it by hand.");
  };

  if (deck.isLoading) return <section aria-label="Pitch deck" className="text-sm text-muted-foreground" aria-busy="true">Checking for your pitch deck...</section>;
  if (deck.isError || !deck.data) return null;
  if (!deck.data.deck) {
    return (
      <section aria-label="Pitch deck" className="space-y-1 rounded-lg border border-dashed p-3 text-sm" data-testid="deck-share-none">
        <p className="font-medium">Pitch deck</p>
        <p className="text-muted-foreground">Upload your deck on the <Link to="/raise/profile" className="font-medium text-primary underline-offset-2 hover:underline">Raise profile</Link> to share it with this investor by email or LinkedIn.</p>
      </section>
    );
  }
  const d = deck.data.deck;
  return (
    <section aria-label="Pitch deck" className="space-y-3 rounded-lg border p-3" data-testid="deck-share">
      <div>
        <h3 className="text-sm font-medium">Share your deck</h3>
        <p className="text-xs text-muted-foreground">{d.name}. Each investor gets their own private link, so you can see when it was opened.</p>
      </div>
      {canWrite ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button type="button" variant="outline" className="w-full sm:w-auto max-sm:h-11" disabled={make.isPending} onClick={() => make.mutate("email")}>
            {make.isPending && make.variables === "email" ? <Loader2 className="animate-spin" aria-hidden /> : <Mail aria-hidden />} Attach deck (email draft)
          </Button>
          <Button type="button" variant="outline" className="w-full sm:w-auto max-sm:h-11" disabled={make.isPending} onClick={() => make.mutate("linkedin")}>
            {make.isPending && make.variables === "linkedin" ? <Loader2 className="animate-spin" aria-hidden /> : <Linkedin aria-hidden />} Add deck link (LinkedIn draft)
          </Button>
        </div>
      ) : <p className="text-xs text-muted-foreground">You can view the deck. Ask an owner or member to make a draft.</p>}
      <p className="text-xs text-muted-foreground">Email cannot carry attachments yet, so the email carries the private link. Nothing is sent: you read the draft, change it and send it yourself.</p>

      {made && (
        <div className="space-y-3" data-testid="deck-draft" data-channel={made.channel}>
          <p className="text-xs text-muted-foreground" data-testid="deck-draft-link-info">
            {made.link.expires_at ? `This link works until ${formatDay(made.link.expires_at)}.` : "This link does not expire."} Opened {made.link.view_count === 1 ? "1 time" : `${made.link.view_count} times`} so far. You can switch it off on the Raise profile.
          </p>
          {made.channel === "email" && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="deck-draft-subject">Subject</Label>
                <Button type="button" size="sm" variant="outline" onClick={() => copy("subject", subject)}>{copied === "subject" ? <Check aria-hidden /> : <Copy aria-hidden />} {copied === "subject" ? "Copied" : "Copy"}</Button>
              </div>
              <input id="deck-draft-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11" />
            </div>
          )}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={CHANNEL[made.channel].field}>{CHANNEL[made.channel].label}</Label>
              <Button type="button" size="sm" variant="outline" onClick={() => copy("body", body)}>{copied === "body" ? <Check aria-hidden /> : <Copy aria-hidden />} {copied === "body" ? "Copied" : "Copy"}</Button>
            </div>
            <Textarea id={CHANNEL[made.channel].field} rows={8} value={body} onChange={(e) => setBody(e.target.value)} className="min-h-40 resize-y" />
          </div>
        </div>
      )}
    </section>
  );
}
