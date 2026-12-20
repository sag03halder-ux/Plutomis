import { ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** "Was this helpful?" Stored on this device only: nothing is sent anywhere, and the message says so. */
export function HelpfulVote({ vote, onVote }: { vote: "yes" | "no" | null; onVote: (v: "yes" | "no" | null) => void }) {
  return (
    <section aria-label="Was this helpful?" className="rounded-xl border bg-card px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">Was this helpful?</h2>
        <div className="flex gap-2" role="group" aria-label="Was this helpful?">
          <Button type="button" size="sm" variant={vote === "yes" ? "default" : "outline"} aria-pressed={vote === "yes"} onClick={() => onVote(vote === "yes" ? null : "yes")}><ThumbsUpIcon /> Yes</Button>
          <Button type="button" size="sm" variant={vote === "no" ? "default" : "outline"} aria-pressed={vote === "no"} onClick={() => onVote(vote === "no" ? null : "no")}><ThumbsDownIcon /> Not really</Button>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground" aria-live="polite">
        {vote === "no" ? "Thanks. Try the search on the Guides page, or ask Pluto. Your answer stays on this device." : vote === "yes" ? "Glad it helped. Your answer stays on this device." : "Your answer stays on this device. Nothing is sent."}
      </p>
    </section>
  );
}
