import { HeartIcon, Loader2Icon, ZapIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { initialsFor } from "../targeting-model";

export interface EngagerProfile {
  id: string;
  name: string;
  headline: string;
  profile_url: string;
  network_distance: string;
  reaction_type: string;
}

/**
 * The people found on a post: a preview, not a selection (everyone found is imported together). Header with how many are
 * shown of the total and the Import all button, then one row per person with how they engaged.
 */
export function EngagerPreview({
  engagers,
  total,
  busy,
  canImport,
  onImportAll,
}: {
  engagers: EngagerProfile[];
  total: number;
  busy: boolean;
  canImport: boolean;
  onImportAll: () => void;
}) {
  return (
    <section aria-labelledby="engagers-title" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4 md:px-5">
        <div className="min-w-0">
          <h3 id="engagers-title" className="text-base font-semibold leading-6">
            Engagers Preview
          </h3>
          <p className="text-sm text-muted-foreground tabular-nums">
            Showing {engagers.length} of {total} total engagers
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          onClick={onImportAll}
          disabled={busy || !canImport}
          title={total > 800 ? "Imports run in batches of up to 800" : undefined}
          className="max-sm:h-11"
        >
          {busy ? <Loader2Icon className="animate-spin motion-reduce:animate-none" aria-hidden /> : <ZapIcon aria-hidden />}
          {total > 800 ? "Import first 800" : `Import all ${total}`}
        </Button>
      </header>
      <ul className="max-h-96 divide-y overflow-y-auto border-t" aria-label="People who engaged with the post">
        {engagers.map((engager, i) => (
          <li key={engager.id || i} className="flex min-h-14 items-center gap-3 px-4 py-2.5 md:px-5">
            <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground">
              {initialsFor(engager.name)}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{engager.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{engager.headline}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs">
              <HeartIcon aria-hidden className="size-3" />
              {engager.reaction_type || "LIKE"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
