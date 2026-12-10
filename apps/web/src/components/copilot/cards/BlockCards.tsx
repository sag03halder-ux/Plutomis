"use client";

/**
 * The cards the chat draws for a typed UI block (see services/agent/ui-blocks.ts on the server). One component per block kind. Each is plain React:
 * every string is rendered as text, links are in-app paths the server already checked, and buttons that "do" something send a normal chat message
 * (so the model answers with its own confirm card), they never write anything themselves. Long content collapses and every card works at phone width.
 */

import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle, ArrowRight, BarChart3, CalendarClock, CheckCircle2, ChevronDown, Circle, ClipboardList, FileText, Info, ListChecks, Megaphone, NotebookText, Sparkles, UserRound, Workflow,
} from "lucide-react";
import type { UiBlock, UiEntity, UiFinding, UiTone } from "@/lib/api/agent-api";
import { Card } from "@/components/agent/cards/shared";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface BlockProps<K extends UiBlock["kind"] = UiBlock["kind"]> {
  block: Extract<UiBlock, { kind: K }>;
  onAsk: (text: string) => void;
  busy: boolean;
}

const COLLAPSED = 5;

const ENTITY_ICON: Record<UiEntity, typeof FileText> = {
  campaign: Megaphone, lead_sheet: ListChecks, template: FileText, doc: FileText, file: FileText, person: UserRound, company: UserRound, deal: Workflow, task: ClipboardList,
  meeting: CalendarClock, note: NotebookText, playbook: Workflow, bot: Sparkles, generic: Info,
};

const TONE: Record<UiTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  good: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  warn: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  bad: "bg-red-500/10 text-red-700 dark:text-red-300",
  info: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
};
const SEVERITY_DOT: Record<UiFinding["severity"], string> = { high: "bg-red-500", medium: "bg-amber-500", low: "bg-blue-500", info: "bg-slate-400" };
const SEVERITY_LABEL: Record<UiFinding["severity"], string> = { high: "High", medium: "Medium", low: "Low", info: "Note" };

function ToneBadge({ label, tone }: { label: string; tone: UiTone }) {
  return <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", TONE[tone])}>{label}</span>;
}

function Shell({ title, icon: Icon, href, hrefLabel = "Open", children, testId }: { title: string; icon: typeof FileText; href?: string; hrefLabel?: string; children: ReactNode; testId: string }) {
  return (
    <Card className="w-full">
      <div data-testid={testId} className="contents">
        <div className="flex items-center justify-between gap-3 border-b px-4 py-2.5">
          <p className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{title}</span></p>
          {href && <Link to={href} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary hover:underline">{hrefLabel} <ArrowRight aria-hidden className="size-3" /></Link>}
        </div>
        {children}
      </div>
    </Card>
  );
}

/** Shows the first few rows and a toggle for the rest, so a long result never takes over the conversation. */
function Collapsible<T>({ items, render, limit = COLLAPSED, noun = "items" }: { items: T[]; render: (item: T, i: number) => ReactNode; limit?: number; noun?: string }) {
  const [open, setOpen] = useState(false);
  const shown = open ? items : items.slice(0, limit);
  return (
    <>
      {shown.map((it, i) => render(it, i))}
      {items.length > limit && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center justify-center gap-1 border-t px-4 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground">
          {open ? "Show fewer" : `Show all ${items.length} ${noun}`}
          <ChevronDown aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-180")} />
        </button>
      )}
    </>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-3 text-sm text-muted-foreground">{children}</p>;
}

export function ListBlock({ block }: BlockProps<"list">) {
  const Icon = ENTITY_ICON[block.entity] ?? Info;
  return (
    <Shell testId="block-list" title={block.total != null && block.total > block.items.length ? `${block.title} (${block.items.length} of ${block.total})` : block.title} icon={Icon} href={block.href} hrefLabel="Open all">
      {block.items.length === 0 ? <Empty>{block.empty ?? "Nothing to show."}</Empty> : (
        <ul className="divide-y">
          <Collapsible items={block.items} noun="rows" render={(it, i) => {
            const body = (
              <>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{it.title}</p>
                  {it.subtitle && <p className="truncate text-xs text-muted-foreground">{it.subtitle}</p>}
                  {it.meta && it.meta.length > 0 && <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">{it.meta.map((m) => <span key={m}>{m}</span>)}</p>}
                </div>
                {it.badge && <ToneBadge label={it.badge.label} tone={it.badge.tone} />}
              </>
            );
            return (
              <li key={`${it.title}-${i}`}>
                {it.href ? <Link to={it.href} className="flex items-start gap-3 px-4 py-2.5 transition-colors hover:bg-muted/50">{body}</Link> : <div className="flex items-start gap-3 px-4 py-2.5">{body}</div>}
              </li>
            );
          }} />
        </ul>
      )}
    </Shell>
  );
}

export function RecordBlock({ block }: BlockProps<"record">) {
  const Icon = ENTITY_ICON[block.entity] ?? Info;
  return (
    <Shell testId="block-record" title={block.entity.replace(/_/g, " ")} icon={Icon} href={block.href}>
      <div className="space-y-3 px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0"><p className="text-sm font-semibold">{block.title}</p>{block.subtitle && <p className="text-xs text-muted-foreground">{block.subtitle}</p>}</div>
          {block.status && <ToneBadge label={block.status.label} tone={block.status.tone} />}
        </div>
        {block.fields.length > 0 && (
          <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
            {block.fields.map((f) => <div key={f.label} className="contents"><dt className="text-xs text-muted-foreground sm:pt-0.5">{f.label}</dt><dd className="min-w-0 break-words">{f.value}</dd></div>)}
          </dl>
        )}
      </div>
      {block.checks && block.checks.length > 0 && (
        <ul className="space-y-1.5 border-t px-4 py-3" aria-label="Checks">
          {block.checks.map((c) => (
            <li key={c.label} className="flex items-start gap-2 text-xs">
              {c.ok ? <CheckCircle2 aria-label="Passed" className="mt-0.5 size-3.5 shrink-0 text-emerald-600" /> : <AlertTriangle aria-label="Needs attention" className="mt-0.5 size-3.5 shrink-0 text-amber-600" />}
              <span><span className="font-medium">{c.label}</span>{c.hint && <span className="text-muted-foreground"> {c.hint}</span>}</span>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

export function MetricsBlock({ block }: BlockProps<"metrics">) {
  return (
    <Shell testId="block-metrics" title={block.title} icon={BarChart3} href={block.href}>
      <dl className="grid grid-cols-2 gap-px bg-border sm:grid-cols-4">
        {block.items.map((m) => (
          <div key={m.label} className="bg-card px-4 py-3">
            <dt className="text-xs text-muted-foreground">{m.label}</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{m.value}</dd>
            {m.hint && <p className="text-xs text-muted-foreground">{m.hint}</p>}
          </div>
        ))}
      </dl>
      {block.note && <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">{block.note}</p>}
    </Shell>
  );
}

function FindingRow({ f }: { f: UiFinding }) {
  const body = (
    <>
      <span aria-hidden className={cn("mt-1.5 size-2 shrink-0 rounded-full", SEVERITY_DOT[f.severity])} />
      <div className="min-w-0 flex-1"><p className="text-sm"><span className="sr-only">{SEVERITY_LABEL[f.severity]} priority: </span>{f.title}</p>{f.detail && <p className="text-xs text-muted-foreground">{f.detail}</p>}</div>
      {f.href && <ArrowRight aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground" />}
    </>
  );
  return <li>{f.href ? <Link to={f.href} className="flex items-start gap-2.5 px-4 py-2.5 transition-colors hover:bg-muted/50">{body}</Link> : <div className="flex items-start gap-2.5 px-4 py-2.5">{body}</div>}</li>;
}

export function FindingsBlock({ block }: BlockProps<"findings">) {
  return (
    <Shell testId="block-findings" title={block.score != null ? `${block.title}, score ${Math.round(block.score)}` : block.title} icon={AlertTriangle} href={block.href}>
      {block.items.length === 0 ? <Empty>{block.empty ?? "Nothing found."}</Empty> : <ul className="divide-y"><Collapsible items={block.items} limit={4} noun="findings" render={(f, i) => <FindingRow key={`${f.title}-${i}`} f={f} />} /></ul>}
    </Shell>
  );
}

export function FunnelBlock({ block }: BlockProps<"funnel">) {
  const max = Math.max(1, ...block.stages.map((s) => s.count ?? 0));
  return (
    <Shell testId="block-funnel" title={`${block.title}${block.period ? `, ${block.period}` : ""}`} icon={BarChart3} href={block.href}>
      {block.stages.length === 0 ? <Empty>No funnel numbers yet.</Empty> : (
        <ol className="space-y-2.5 px-4 py-3" aria-label="Funnel stages">
          {block.stages.map((s) => (
            <li key={s.label}>
              <div className="flex items-baseline justify-between gap-3 text-xs"><span className="min-w-0 truncate font-medium">{s.label}</span><span className="shrink-0 tabular-nums text-muted-foreground">{s.count ?? "n/a"}{s.step_pct != null && <span className="ml-1.5 text-foreground">{s.step_pct}% of previous</span>}{s.note && <span className="ml-1.5">{s.note}</span>}</span></div>
              <div className="mt-1 h-2 overflow-hidden rounded-full bg-muted"><div role="presentation" className="h-full rounded-full bg-primary/70" style={{ width: `${Math.max(2, Math.round(((s.count ?? 0) / max) * 100))}%` }} /></div>
            </li>
          ))}
        </ol>
      )}
      {block.findings && block.findings.length > 0 && <ul className="divide-y border-t">{block.findings.map((f, i) => <FindingRow key={`${f.title}-${i}`} f={f} />)}</ul>}
    </Shell>
  );
}

export function ChecklistBlock({ block }: BlockProps<"checklist">) {
  const pct = block.score ?? (block.total ? Math.round(((block.done ?? 0) / block.total) * 100) : null);
  return (
    <Shell testId="block-checklist" title={block.title} icon={ListChecks} href={block.href}>
      {pct != null && (
        <div className="flex items-center gap-3 px-4 pt-3">
          <span className="text-2xl font-semibold tabular-nums">{Math.round(pct)}<span className="text-sm font-normal text-muted-foreground">/100</span></span>
          <div className="min-w-0 flex-1"><div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={block.title}><div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>{block.done != null && block.total != null && <p className="mt-1 text-xs text-muted-foreground">{block.done} of {block.total} done</p>}</div>
        </div>
      )}
      {block.next && <p className="px-4 pt-2 text-xs"><span className="font-medium">Next: </span><span className="text-muted-foreground">{block.next}</span></p>}
      <ul className="mt-1 divide-y">
        <Collapsible items={block.items} limit={6} noun="items" render={(it, i) => {
          const body = (
            <>
              {it.ok ? <CheckCircle2 aria-label="Done" className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <Circle aria-label="Not done" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
              <div className="min-w-0 flex-1"><p className={cn("text-sm", it.ok && "text-muted-foreground")}>{it.label}</p>{!it.ok && it.hint && <p className="text-xs text-muted-foreground">{it.hint}</p>}</div>
            </>
          );
          return <li key={`${it.label}-${i}`}>{it.href && !it.ok ? <Link to={it.href} className="flex items-start gap-2.5 px-4 py-2 transition-colors hover:bg-muted/50">{body}</Link> : <div className="flex items-start gap-2.5 px-4 py-2">{body}</div>}</li>;
        }} />
      </ul>
    </Shell>
  );
}

export function BriefingBlock({ block }: BlockProps<"briefing">) {
  return (
    <Shell testId="block-briefing" title={block.title} icon={Sparkles} href={block.href}>
      {block.summary && <p className="px-4 pt-3 text-sm leading-relaxed">{block.summary}</p>}
      {block.items.length === 0 ? <Empty>Nothing needs you today.</Empty> : (
        <ol className="mt-1 divide-y">
          <Collapsible items={block.items} limit={4} noun="items" render={(it, i) => {
            const body = <><span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">{i + 1}</span><div className="min-w-0 flex-1"><p className="text-sm font-medium">{it.title}</p>{it.detail && <p className="text-xs text-muted-foreground">{it.detail}</p>}</div></>;
            return <li key={`${it.title}-${i}`}>{it.href ? <Link to={it.href} className="flex items-start gap-2.5 px-4 py-2.5 transition-colors hover:bg-muted/50">{body}</Link> : <div className="flex items-start gap-2.5 px-4 py-2.5">{body}</div>}</li>;
          }} />
        </ol>
      )}
    </Shell>
  );
}

export function SlotsBlock({ block, onAsk, busy }: BlockProps<"slots">) {
  return (
    <Shell testId="block-slots" title={`${block.title}${block.timezone ? ` (${block.timezone})` : ""}`} icon={CalendarClock}>
      {block.slots.length === 0 ? <Empty>No free times in that range.</Empty> : (
        <div className="flex flex-wrap gap-2 px-4 py-3" role="list" aria-label="Free times">
          <Collapsible items={block.slots} limit={8} noun="times" render={(s) => (
            <Button key={s.starts_at} role="listitem" type="button" size="sm" variant="outline" disabled={busy} onClick={() => onAsk(`Prepare a booking for ${s.label}${block.timezone ? ` (${block.timezone})` : ""}, start ${s.starts_at}${block.meeting_type_id ? `, meeting type ${block.meeting_type_id}` : ""}. Ask me for anything missing.`)}>{s.label}</Button>
          )} />
        </div>
      )}
      <p className="border-t px-4 py-2 text-xs text-muted-foreground">{block.note ?? "Pick a time and I prepare the booking. You confirm it before anything is booked."}</p>
    </Shell>
  );
}

export function SegmentsBlock({ block, onAsk, busy }: BlockProps<"segments">) {
  return (
    <Shell testId="block-segments" title={block.title} icon={UserRound} href="/settings?tab=business-profile" hrefLabel="Business profile">
      <ul className="divide-y">
        {block.segments.map((s, i) => (
          <li key={`${s.name}-${i}`} className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0"><p className="text-sm font-semibold">{s.name}</p>{s.summary && <p className="text-xs text-muted-foreground">{s.summary}</p>}</div>
              <Button type="button" size="sm" disabled={busy} onClick={() => onAsk(`Add the audience segment "${s.name}" (titles: ${s.titles.join(", ") || "any"}; industries: ${s.industries.join(", ") || "any"}; company sizes: ${s.company_sizes.join(", ") || "any"}) to my business profile.`)}>Add to profile</Button>
            </div>
            <div className="flex flex-wrap gap-1.5 text-xs">
              {s.titles.map((t) => <span key={`t-${t}`} className="rounded-md bg-muted px-2 py-0.5">{t}</span>)}
              {s.industries.map((t) => <span key={`i-${t}`} className="rounded-md bg-blue-500/10 px-2 py-0.5 text-blue-700 dark:text-blue-300">{t}</span>)}
              {s.company_sizes.map((t) => <span key={`s-${t}`} className="rounded-md bg-violet-500/10 px-2 py-0.5 text-violet-700 dark:text-violet-300">{t}</span>)}
            </div>
            {s.evidence && s.evidence.length > 0 && <p className="text-xs text-muted-foreground">From your data: {s.evidence.join("; ")}.</p>}
          </li>
        ))}
      </ul>
      {block.note && <p className="border-t px-4 py-2 text-xs text-muted-foreground">{block.note}</p>}
    </Shell>
  );
}

export function GenericBlock({ block }: BlockProps<"generic">) {
  return (
    <Shell testId="block-generic" title={block.title} icon={Info} href={block.href}>
      <dl className="grid gap-x-4 gap-y-1.5 px-4 py-3 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
        {block.fields.map((f) => <div key={f.label} className="contents"><dt className="text-xs text-muted-foreground sm:pt-0.5">{f.label}</dt><dd className="min-w-0 break-words">{f.value}</dd></div>)}
      </dl>
    </Shell>
  );
}
