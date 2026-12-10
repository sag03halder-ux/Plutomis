import { useEffect, useState } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { Guide } from "@/content/guides/types";
import { useStickyRails } from "@/components/ds/useStickyRails";
import { cn } from "@/lib/utils";

export const tocOf = (g: Guide) => g.blocks.flatMap((b) => (b.type === "heading" ? [{ id: b.id, text: b.text }] : []));

/** The heading currently near the top of the page, for the side table of contents. Quietly does nothing where observers are missing. */
function useActiveHeading(ids: string[]): string | null {
  const [active, setActive] = useState<string | null>(ids[0] ?? null);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || ids.length === 0) return;
    const seen = new Map<string, boolean>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set((e.target as HTMLElement).id, e.isIntersecting);
        const first = ids.find((id) => seen.get(id));
        if (first) setActive(first);
      },
      { rootMargin: "-80px 0px -65% 0px" },
    );
    ids.forEach((id) => { const el = document.getElementById(id); if (el) io.observe(el); });
    return () => io.disconnect();
  }, [ids]);
  return active;
}

/** "On this page": a sticky list beside the guide on wide screens, and a fold-out above it on a phone. */
export function GuideToc({ guide }: { guide: Guide }) {
  const items = tocOf(guide);
  const active = useActiveHeading(items.map((i) => i.id));
  useStickyRails(items.length >= 2);
  if (items.length < 2) return null;
  const list = (
    <ol className="space-y-0.5">
      {items.map((i) => (
        <li key={i.id}>
          <a
            href={`#${i.id}`}
            aria-current={active === i.id ? "location" : undefined}
            className={cn("block rounded-md border-l-2 px-3 py-1.5 text-sm leading-snug transition-colors hover:text-foreground", active === i.id ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground")}
          >
            {i.text}
          </a>
        </li>
      ))}
    </ol>
  );
  return (
    <>
      <details className="group rounded-xl border bg-card lg:hidden print:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
          On this page
          <ChevronDownIcon aria-hidden className="size-4 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none" />
        </summary>
        <nav aria-label="On this page" className="border-t p-2">{list}</nav>
      </details>
      <nav aria-label="On this page" className="sticky top-20 hidden max-h-[calc(100svh-6rem)] self-start overflow-y-auto lg:block print:hidden">
        <p className="mb-2 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">On this page</p>
        {list}
      </nav>
    </>
  );
}
