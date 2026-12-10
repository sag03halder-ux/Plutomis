"use client";

/** A list of short strings (keywords, job titles, industries) edited as chips. */

import { useState } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

/** Trim, collapse spaces, drop empties, dedupe case-insensitively (first casing wins). */
export function mergeChips(existing: string[], incoming: string[], max: number): string[] {
  const seen = new Set(existing.map((s) => s.toLowerCase()));
  const out = [...existing];
  for (const raw of incoming) {
    const v = raw.replace(/\s+/g, " ").trim();
    if (!v || seen.has(v.toLowerCase()) || out.length >= max) continue;
    seen.add(v.toLowerCase());
    out.push(v);
  }
  return out;
}

export function ChipInput({
  values,
  onChange,
  placeholder,
  max = 300,
  maxLength = 200,
  ariaLabel,
  disabled,
}: {
  values: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  max?: number;
  maxLength?: number;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState("");

  const commit = (text: string) => {
    const parts = text.split(/[\n,]/).map((p) => p.slice(0, maxLength));
    const next = mergeChips(values, parts, max);
    if (next.length !== values.length) onChange(next);
    setDraft("");
  };

  return (
    <div
      className={cn(
        "flex min-h-10 flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1.5",
        "focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2",
        disabled && "opacity-60",
      )}
    >
      {values.map((v) => (
        <span key={v} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
          {v}
          {!disabled && (
            <button
              type="button"
              aria-label={`Remove ${v}`}
              onClick={() => onChange(values.filter((x) => x !== v))}
              className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <X className="size-3" />
            </button>
          )}
        </span>
      ))}
      <input
        aria-label={ariaLabel}
        value={draft}
        disabled={disabled || values.length >= max}
        placeholder={values.length === 0 ? placeholder : ""}
        onChange={(e) => {
          const v = e.target.value;
          if (v.includes(",") || v.includes("\n")) commit(v);
          else setDraft(v);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (draft.trim()) commit(draft);
          } else if (e.key === "Backspace" && !draft && values.length > 0) {
            onChange(values.slice(0, -1));
          }
        }}
        onBlur={() => draft.trim() && commit(draft)}
        onPaste={(e) => {
          const text = e.clipboardData.getData("text");
          if (/[\n,]/.test(text)) {
            e.preventDefault();
            commit(draft + text);
          }
        }}
        className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}
