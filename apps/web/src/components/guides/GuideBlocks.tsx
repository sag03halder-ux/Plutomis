import { Link } from "react-router-dom";
import { ArrowRightIcon, InfoIcon, LightbulbIcon, LinkIcon, PlayIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { Block, CalloutTone, Guide } from "@/content/guides/types";
import { cn } from "@/lib/utils";
import { Diagram } from "./diagrams";
import { Inline } from "./Inline";
import { useTourOptional } from "./TourProvider";

const CALLOUT: Record<CalloutTone, { label: string; icon: typeof InfoIcon; box: string; chip: string }> = {
  tip: { label: "Tip", icon: LightbulbIcon, box: "border-info/25 bg-info-bg", chip: "text-info-fg" },
  careful: { label: "Be careful", icon: TriangleAlertIcon, box: "border-warning/30 bg-warning-bg", chip: "text-warning-fg" },
  why: { label: "Why this matters", icon: InfoIcon, box: "border-primary/20 bg-primary/5", chip: "text-primary" },
};

export function Callout({ tone, title, text }: { tone: CalloutTone; title?: string; text: string }) {
  const c = CALLOUT[tone];
  const Icon = c.icon;
  return (
    <aside className={cn("rounded-xl border px-4 py-3.5", c.box)} data-tone={tone}>
      <p className={cn("flex items-center gap-2 text-sm font-semibold", c.chip)}>
        <Icon aria-hidden className="size-4 shrink-0" />
        <span className="sr-only">{c.label}: </span>
        {title ?? c.label}
      </p>
      <p className="mt-1 text-sm leading-relaxed text-foreground/90"><Inline text={text} /></p>
    </aside>
  );
}

function TryIt({ block }: { block: Extract<Block, { type: "tryIt" }> }) {
  const tour = useTourOptional();
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-card px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild>
          <Link to={block.to}>{block.label} <ArrowRightIcon /></Link>
        </Button>
        {block.tour && tour && (
          <Button type="button" variant="outline" onClick={() => tour.start(block.tour!)}>
            <PlayIcon /> Show me
          </Button>
        )}
      </div>
      {block.note && <p className="min-w-0 flex-1 basis-56 text-sm text-muted-foreground">{block.note}</p>}
    </div>
  );
}

function Checklist({ block, slug, index, checked, onCheck }: { block: Extract<Block, { type: "checklist" }>; slug: string; index: number; checked: string[]; onCheck: (item: string, on: boolean) => void }) {
  const done = block.items.filter((_, i) => checked.includes(`${index}:${i}`)).length;
  return (
    <section aria-label={block.title ?? "Checklist"} className="rounded-xl border bg-card px-4 py-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">{block.title ?? "Checklist"}</h3>
        <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">{done} of {block.items.length}</span>
      </div>
      <ul className="mt-3 space-y-2.5">
        {block.items.map((item, i) => {
          const id = `${slug}-check-${index}-${i}`;
          const on = checked.includes(`${index}:${i}`);
          return (
            <li key={item} className="flex items-start gap-3">
              <Checkbox id={id} checked={on} onCheckedChange={(v) => onCheck(`${index}:${i}`, v === true)} className="mt-0.5" />
              <label htmlFor={id} className={cn("cursor-pointer text-sm leading-snug", on && "text-muted-foreground line-through decoration-muted-foreground/50")}>{item}</label>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function Steps({ items }: { items: { title: string; body: string }[] }) {
  return (
    <ol className="space-y-4">
      {items.map((s, i) => (
        <li key={s.title} className="flex gap-3.5">
          <span aria-hidden className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold tabular-nums text-primary-foreground">{i + 1}</span>
          <div className="min-w-0">
            <p className="text-[0.95rem] font-semibold leading-7">{s.title}</p>
            <p className="text-sm leading-relaxed text-muted-foreground"><Inline text={s.body} /></p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Faq({ items }: { items: { q: string; a: string }[] }) {
  return (
    <div className="divide-y rounded-xl border bg-card">
      {items.map((f) => (
        <details key={f.q} className="group px-4 py-3">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
            {f.q}
            <span aria-hidden className="text-muted-foreground transition-transform group-open:rotate-45 motion-reduce:transition-none">+</span>
          </summary>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground"><Inline text={f.a} /></p>
        </details>
      ))}
    </div>
  );
}

export function GuideBlock({ block, slug, index, checked, onCheck }: { block: Block; slug: string; index: number; checked: string[]; onCheck: (item: string, on: boolean) => void }) {
  switch (block.type) {
    case "heading":
      return (
        <h2 id={block.id} className="group scroll-mt-24 pt-4 text-xl font-semibold tracking-tight first:pt-0">
          {block.text}
          <a href={`#${block.id}`} aria-label={`Link to ${block.text}`} className="ml-2 inline-flex align-middle text-muted-foreground/0 transition-colors group-hover:text-muted-foreground focus-visible:text-muted-foreground print:hidden"><LinkIcon className="size-4" /></a>
        </h2>
      );
    case "paragraph":
      return <p className="text-[0.95rem] leading-7 text-foreground/90"><Inline text={block.text} /></p>;
    case "list":
      return (
        <ul className="space-y-2.5">
          {block.items.map((it) => (
            <li key={it} className="flex gap-3 text-[0.95rem] leading-7 text-foreground/90">
              <span aria-hidden className="mt-[0.7rem] size-1.5 shrink-0 rounded-full bg-primary/60" />
              <span className="min-w-0"><Inline text={it} /></span>
            </li>
          ))}
        </ul>
      );
    case "steps": return <Steps items={block.items} />;
    case "callout": return <Callout tone={block.tone} title={block.title} text={block.text} />;
    case "checklist": return <Checklist block={block} slug={slug} index={index} checked={checked} onCheck={onCheck} />;
    case "tryIt": return <TryIt block={block} />;
    case "diagram": return <Diagram id={block.id} caption={block.caption} />;
    case "faq": return <Faq items={block.items} />;
  }
}

/** The whole body of a guide. Blocks are spaced evenly; a heading gets extra room above it. */
export function GuideBody({ guide, checked, onCheck }: { guide: Guide; checked: string[]; onCheck: (item: string, on: boolean) => void }) {
  return (
    <div className="space-y-5">
      {guide.blocks.map((b, i) => (
        <GuideBlock key={i} block={b} slug={guide.slug} index={i} checked={checked} onCheck={onCheck} />
      ))}
    </div>
  );
}
