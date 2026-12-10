"use client";

/**
 * The cards of the campaign setup flow (server: services/agent/ui-blocks.ts, tools-copilot-flow.ts):
 *  - QuietBlock / QuietGroup: a read that carries no decision is one muted line ("Checked your docs: none found"); consecutive ones are grouped;
 *  - QuestionBlock: ONE question card before anything is created, with radio-style options built by the server from the person's own records,
 *    a "Something else" box, and an answered state. The answer goes back as a normal chat message (the server checks every id).
 * Plain React: every string is rendered as text, nothing is markup.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, CheckCircle2, ChevronDown, CircleHelp, Search, TriangleAlert } from "lucide-react";
import { OTHER_OPTION_ID, type QuestionAnswer, type QuestionChoice, type UiQuestion, type UiQuestionOption } from "@/lib/api/agent-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { BlockProps } from "./BlockCards";

export interface QuietLine { text: string; tone?: "neutral" | "bad" }

// ─── Quiet lines ────────────────────────────────────────────────────────────

/** One or more muted lines for reads that carry no decision. More than two collapse behind a toggle. */
export function QuietGroup({ lines }: { lines: QuietLine[] }) {
  const [open, setOpen] = useState(false);
  if (lines.length === 0) return null;
  const shown = open || lines.length <= 2 ? lines : lines.slice(0, 1);
  const hidden = lines.length - shown.length;
  return (
    <div data-testid="quiet-group" className="space-y-1 text-xs text-muted-foreground">
      <ul className="space-y-1">
        {shown.map((l, i) => (
          <li key={`${l.text}-${i}`} className={cn("flex items-start gap-1.5", l.tone === "bad" && "text-red-700 dark:text-red-300")}>
            {l.tone === "bad" ? <TriangleAlert aria-hidden className="mt-0.5 size-3 shrink-0" /> : <Search aria-hidden className="mt-0.5 size-3 shrink-0 opacity-70" />}
            <span className="min-w-0 [overflow-wrap:anywhere]">{l.text}</span>
          </li>
        ))}
      </ul>
      {lines.length > 2 && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="inline-flex items-center gap-1 rounded text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {open ? "Show fewer" : `and ${hidden} more check${hidden === 1 ? "" : "s"}`}
          <ChevronDown aria-hidden className={cn("size-3 transition-transform", open && "rotate-180")} />
        </button>
      )}
    </div>
  );
}

export function QuietBlock({ block }: BlockProps<"quiet">) {
  return <QuietGroup lines={[{ text: block.text, tone: block.tone }]} />;
}

// ─── The question card ──────────────────────────────────────────────────────

const TOPIC_LABEL: Record<UiQuestion["topic"], string> = { campaign: "Campaign", lead_sheet: "Lead sheet", sender: "Sender", follow_up_mode: "Follow-ups" };
const OTHER_MAX = 200;

type Pick = { id: string; other: string };

function Option({ option, selected, disabled, onSelect, onKeyNav, tabbable, index }: {
  option: UiQuestionOption; selected: boolean; disabled: boolean; onSelect: () => void; onKeyNav: (dir: 1 | -1) => void; tabbable: boolean; index: number;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={tabbable ? 0 : -1}
      disabled={disabled}
      data-option-index={index}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); onKeyNav(1); }
        else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); onKeyNav(-1); }
      }}
      className={cn(
        "flex min-h-11 w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default",
        selected ? "border-primary bg-primary/5" : "bg-background hover:bg-muted/50 disabled:hover:bg-background",
      )}
    >
      <span aria-hidden className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50")}>
        {selected && <Check className="size-2.5" strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-medium leading-5 [overflow-wrap:anywhere]">{option.label}</span>
          {option.recommended && <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">Suggested</span>}
          {option.kind === "new" && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">New</span>}
        </span>
        {option.detail && <span className="mt-0.5 block text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">{option.detail}</span>}
        {option.meta && option.meta.length > 0 && (
          <span className="mt-1 flex flex-wrap gap-1">{option.meta.map((m) => <span key={m} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{m}</span>)}</span>
        )}
      </span>
    </button>
  );
}

function QuestionGroup({ q, pick, onPick, disabled, qi }: { q: UiQuestion; pick: Pick | undefined; onPick: (p: Pick) => void; disabled: boolean; qi: number }) {
  const all: UiQuestionOption[] = useMemo(() => [...q.options, { id: OTHER_OPTION_ID, label: "Something else", detail: "Tell me in your own words." }], [q.options]);
  const selectedIndex = pick ? all.findIndex((o) => o.id === pick.id) : -1;
  const groupRef = useRef<HTMLDivElement>(null);
  const move = (from: number, dir: 1 | -1) => {
    const next = (from + dir + all.length) % all.length;
    onPick({ id: all[next]!.id, other: pick?.other ?? "" });
    groupRef.current?.querySelector<HTMLButtonElement>(`[data-option-index="${next}"]`)?.focus();
  };
  const tabIndexOf = (i: number) => (selectedIndex === -1 ? i === 0 : i === selectedIndex);
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium leading-snug">{q.prompt}</legend>
      {q.reason && <p className="text-xs text-muted-foreground">{q.reason}</p>}
      <div ref={groupRef} role="radiogroup" aria-label={q.prompt} className="space-y-1.5">
        {all.map((o, i) => (
          <Option key={o.id} option={o} index={i} selected={pick?.id === o.id} disabled={disabled} tabbable={tabIndexOf(i)} onSelect={() => onPick({ id: o.id, other: pick?.other ?? "" })} onKeyNav={(d) => move(i, d)} />
        ))}
      </div>
      {pick?.id === OTHER_OPTION_ID && !disabled && (
        <div className="grid gap-1">
          <label htmlFor={`other-${qi}`} className="sr-only">Your answer</label>
          <Input id={`other-${qi}`} value={pick.other} maxLength={OTHER_MAX} placeholder="Your answer" onChange={(e) => onPick({ id: OTHER_OPTION_ID, other: e.target.value })} />
        </div>
      )}
    </fieldset>
  );
}

/** The answer line once a question was answered: "Campaign: Q4 Founders". */
export function answerSummary(answers: QuestionAnswer[]): string[] {
  return answers.map((a) => `${TOPIC_LABEL[a.topic] ?? a.topic}: ${a.label}`);
}

export function QuestionBlock({ block, busy, onAnswer, answers }: BlockProps<"question"> & { onAnswer?: (questionId: string, choices: QuestionChoice[]) => void; answers?: QuestionAnswer[] }) {
  const answered = answers && answers.length > 0 ? answers : null;
  const initial = useMemo(() => {
    const m: Record<number, Pick> = {};
    block.questions.forEach((q, i) => {
      const rec = q.options.find((o) => o.recommended);
      if (rec) m[i] = { id: rec.id, other: "" };
    });
    return m;
  }, [block.questions]);
  const [picks, setPicks] = useState<Record<number, Pick>>(initial);
  useEffect(() => setPicks(initial), [initial]);

  if (answered) {
    return (
      <div data-testid="question-answered" className="overflow-hidden rounded-xl border bg-card">
        <div className="flex items-center gap-2 border-b px-4 py-2.5 text-xs font-medium text-muted-foreground">
          <CheckCircle2 aria-hidden className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span className="min-w-0 flex-1 truncate">{block.title}: answered</span>
        </div>
        <ul className="space-y-1 px-4 py-3 text-sm">
          {answerSummary(answered).map((l) => <li key={l} className="[overflow-wrap:anywhere]">{l}</li>)}
        </ul>
      </div>
    );
  }

  const complete = block.questions.every((_q, i) => {
    const p = picks[i];
    return !!p && (p.id !== OTHER_OPTION_ID || p.other.trim().length > 0);
  });
  const submit = () => {
    if (!complete || busy || !onAnswer) return;
    onAnswer(block.id, block.questions.map((q, i) => {
      const p = picks[i]!;
      return { topic: q.topic, id: p.id, ...(p.id === OTHER_OPTION_ID ? { other: p.other.trim() } : {}) };
    }));
  };

  return (
    <section data-testid="question-card" aria-label={block.title} className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center gap-2 border-b px-4 py-2.5 text-xs font-medium text-muted-foreground">
        <CircleHelp aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{block.title}</span>
      </div>
      <div className="space-y-4 px-4 py-3">
        {block.intro && <p className="text-sm leading-relaxed text-muted-foreground">{block.intro}</p>}
        {block.questions.map((q, i) => (
          <QuestionGroup key={`${q.topic}-${i}`} q={q} qi={i} pick={picks[i]} disabled={busy} onPick={(p) => setPicks((s) => ({ ...s, [i]: p }))} />
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-2.5">
        <p className="text-xs text-muted-foreground">Nothing is created until you confirm the plan.</p>
        <Button size="sm" disabled={!complete || busy || !onAnswer} onClick={submit}>Continue</Button>
      </div>
    </section>
  );
}
