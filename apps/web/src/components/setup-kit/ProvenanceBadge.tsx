import { LinkIcon, PencilLineIcon, SparklesIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Where a value comes from, in words (colour is only a hint):
 *   ai          "AI-created": an AI made it; a person can read and change it
 *   inherited   "Inherited from your Business Profile" (or any `from`): follows the source until someone says otherwise
 *   overridden  "Different here": this screen holds its own value instead of the inherited one
 */
export type Provenance = "ai" | "inherited" | "overridden";

const STYLE: Record<Provenance, string> = {
  ai: "border-violet-300 bg-violet-50 text-violet-800 dark:border-violet-500/40 dark:bg-violet-500/10 dark:text-violet-200",
  inherited: "border-border bg-muted text-muted-foreground",
  overridden: "border-primary/30 bg-primary/10 text-primary",
};

export function provenanceLabel(kind: Provenance, from = "your Business Profile"): string {
  if (kind === "ai") return "AI-created";
  if (kind === "overridden") return "Different here";
  return `Inherited from ${from}`;
}

export function ProvenanceBadge({ kind, from, className, title }: { kind: Provenance; from?: string; className?: string; title?: string }) {
  const Icon = kind === "ai" ? SparklesIcon : kind === "overridden" ? PencilLineIcon : LinkIcon;
  return (
    <span
      data-provenance={kind}
      title={title}
      className={cn("inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium", STYLE[kind], className)}
    >
      <Icon className="size-3" aria-hidden />
      {provenanceLabel(kind, from)}
    </span>
  );
}
