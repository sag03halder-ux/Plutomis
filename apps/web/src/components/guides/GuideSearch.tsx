import { Link } from "react-router-dom";
import { SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ds";
import { TOPICS } from "@/content/guides";
import type { SearchHit } from "@/lib/guides/search";
import { GUIDE_ICONS } from "./icons";

export function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div role="search" className="relative">
      <SearchIcon aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape" && value) { e.preventDefault(); onChange(""); } }}
        placeholder="Search the guides"
        aria-label="Search the guides"
        className="h-11 w-full rounded-xl border bg-card pl-10 pr-10 text-sm shadow-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-ring/40 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <Button type="button" variant="ghost" size="icon" className="absolute right-1.5 top-1/2 size-8 -translate-y-1/2 text-muted-foreground" aria-label="Clear the search" onClick={() => onChange("")}><XIcon /></Button>
      )}
    </div>
  );
}

/** Results for a query: the guide, where in it the words were found and a short passage. */
export function SearchResults({ hits, query, onClear, onAsk }: { hits: SearchHit[]; query: string; onClear: () => void; onAsk?: () => void }) {
  if (hits.length === 0) {
    return (
      <EmptyState
        variant="no-results"
        title={`No guide mentions "${query.trim()}"`}
        description="Try a shorter or simpler word, or look through the topics."
        action={{ label: "Clear the search", onClick: onClear }}
        secondary={onAsk ? { label: "Ask Pluto", onClick: onAsk } : undefined}
        className="rounded-xl border"
      />
    );
  }
  return (
    <section aria-label="Search results">
      <p className="mb-2 text-sm text-muted-foreground" role="status">{hits.length} {hits.length === 1 ? "guide matches" : "guides match"} "{query.trim()}"</p>
      <ul className="divide-y rounded-xl border bg-card">
        {hits.map(({ guide, snippet, section }) => {
          const Icon = GUIDE_ICONS[guide.icon];
          const topic = TOPICS.find((t) => t.id === guide.topic)?.label;
          return (
            <li key={guide.slug}>
              <Link to={`/guides/${guide.slug}`} className="flex gap-3.5 p-4 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Icon className="size-[18px]" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-x-2 text-sm font-semibold">{guide.title}<span className="text-xs font-normal text-muted-foreground">{topic}</span></span>
                  {snippet && <span className="mt-0.5 block text-sm leading-snug text-muted-foreground">{section ? <span className="font-medium text-foreground/80">{section}: </span> : null}{snippet}</span>}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
