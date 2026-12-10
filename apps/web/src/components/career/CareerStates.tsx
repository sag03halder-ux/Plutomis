import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CheckIcon, CopyIcon, Lock } from "lucide-react";
import { toast } from "sonner";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { failureOf, isUnavailable } from "./career-hooks";

/** A failed load is never shown as an empty list: the suite being off is a calm message, any other failure says so and offers Retry. */
export function CareerError({ error, what, onRetry }: { error: unknown; what: string; onRetry: () => void }) {
  if (isUnavailable(error) && failureOf(error).kind === "unavailable") {
    return <EmptyState icon={Lock} title="Career is not switched on for this workspace" description="Ask the Plutomis team to turn on Plutomis Career for your workspace." className="rounded-xl py-16" />;
  }
  return (
    <InlineNotice tone="danger" title={`Could not load ${what}`} action={<Button variant="outline" size="sm" onClick={onRetry} className="max-sm:h-11">Retry</Button>}>
      {error instanceof Error ? error.message : "Something went wrong. Try again."}
    </InlineNotice>
  );
}

/**
 * The answer to an action that did not work, with the way out: AI credits used (Settings > Usage), no own LinkedIn account (LinkedIn accounts page),
 * the daily LinkedIn budget or a slow-down (the server's message says when), anything else as the server said it.
 */
export function CareerNotice({ error, onDismiss, className }: { error: unknown; onDismiss?: () => void; className?: string }) {
  if (!error) return null;
  const f = failureOf(error);
  if (f.kind === "credits") {
    return (
      <InlineNotice tone="warning" title="Your workspace has used its AI credits" onDismiss={onDismiss} className={className} action={<Button asChild variant="outline" size="sm" className="max-sm:h-11"><Link to="/settings?tab=usage">See usage and credits</Link></Button>}>
        An owner or admin can add credits. Everything that does not use AI keeps working.
      </InlineNotice>
    );
  }
  if (f.kind === "no_account") {
    return (
      <InlineNotice tone="warning" title="Connect your own LinkedIn account" onDismiss={onDismiss} className={className} action={<Button asChild variant="outline" size="sm" className="max-sm:h-11"><Link to="/accounts">Open LinkedIn accounts</Link></Button>}>
        {f.message}
      </InlineNotice>
    );
  }
  if (f.kind === "budget" || f.kind === "rate") {
    return <InlineNotice tone="info" title="Paused to keep your LinkedIn account safe" onDismiss={onDismiss} className={className}>{f.message}</InlineNotice>;
  }
  return <InlineNotice tone="danger" title="That did not work" onDismiss={onDismiss} className={className}>{f.message}</InlineNotice>;
}

export function CardsSkeleton({ label, count = 3, className }: { label: string; count?: number; className?: string }) {
  return (
    <div className={cn("space-y-3", className)} aria-busy="true" aria-label={label} role="status">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2 rounded-xl border bg-card p-4"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-4/5" /></div>
      ))}
    </div>
  );
}

/** A calm line for a viewer: they can read their Career pages but the workspace role does not let them change anything. */
export function ReadOnlyNote({ children }: { children?: ReactNode }) {
  return <p className="text-sm text-muted-foreground" role="status">{children ?? "Your workspace role can view Career but not change it. Ask an owner to make you a member."}</p>;
}

/** Copies text and says so. */
export function CopyButton({ text, label = "Copy", what, className, size = "sm" }: { text: string; label?: string; what?: string; className?: string; size?: "sm" | "icon" }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      toast.success(what ? `${what} copied` : "Copied");
      setTimeout(() => setDone(false), 1500);
    } catch {
      toast.error("Could not copy. Select the text and copy it yourself.");
    }
  };
  const Icon = done ? CheckIcon : CopyIcon;
  if (size === "icon") {
    return (
      <Button type="button" variant="ghost" size="icon" onClick={copy} aria-label={what ? `Copy ${what.toLowerCase()}` : label} className={cn("size-8 max-sm:size-11", className)}>
        <Icon className="size-4" aria-hidden />
      </Button>
    );
  }
  return (
    <Button type="button" variant="outline" size="sm" onClick={copy} className={cn("gap-1.5 max-sm:h-11", className)} aria-label={what ? `Copy ${what.toLowerCase()}` : undefined}>
      <Icon className="size-3.5" aria-hidden /> {done ? "Copied" : label}
    </Button>
  );
}

/** "Uses AI credits": said next to every AI button, never hidden. */
export function AiCost({ className, children }: { className?: string; children?: ReactNode }) {
  return <span className={cn("text-xs text-muted-foreground", className)}>{children ?? "Uses AI credits"}</span>;
}
