import { LinkIcon, XIcon } from "lucide-react";
import { middleTruncate } from "../targeting-model";

/**
 * The search addresses added so far. Each is shortened in the middle (so the start and the search words both stay visible),
 * keeps its full text as a tooltip, and has a remove button that names the address it removes.
 */
export function UrlList({ urls, onRemove }: { urls: string[]; onRemove: (url: string) => void }) {
  if (urls.length === 0) return null;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">
        {urls.length} search URL{urls.length !== 1 ? "s" : ""} added
      </h4>
      <ul className="space-y-2">
        {urls.map((url) => {
          const short = middleTruncate(url, 72);
          return (
            <li key={url} className="flex items-center gap-2 rounded-lg border bg-muted/30 py-1.5 pl-3 pr-1.5">
              <LinkIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 break-all text-xs text-foreground sm:break-normal" title={url}>
                {short}
              </span>
              <button
                type="button"
                onClick={() => onRemove(url)}
                aria-label={`Remove ${short}`}
                className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:size-11"
              >
                <XIcon aria-hidden className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
