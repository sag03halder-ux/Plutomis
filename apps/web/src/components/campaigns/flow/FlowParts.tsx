"use client";

/** Small shared pieces of the campaign flow screens: an inline notice, a labelled number field, a section frame. */
import type { ReactNode } from "react";
import { AlertTriangle, CheckCircle2, Info, Lock, XCircle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { toneBorder, toneSurface, type Tone } from "@/components/ds/tone";

const NOTICE_ICON = { warning: AlertTriangle, danger: XCircle, info: Info, success: CheckCircle2, neutral: Info } as const;

/** A message that sits inside a card: tinted, with an icon and words (colour never carries the meaning alone). */
export function InlineNotice({
  tone = "info",
  icon,
  id,
  role,
  className,
  children,
}: {
  tone?: Tone;
  icon?: "lock" | "none";
  id?: string;
  role?: "alert" | "status";
  className?: string;
  children: ReactNode;
}) {
  const Icon = icon === "lock" ? Lock : NOTICE_ICON[tone];
  return (
    <div id={id} role={role} className={cn("flex items-start gap-2 rounded-lg border px-3 py-2 text-sm leading-5", toneSurface[tone], toneBorder[tone], className)}>
      {icon !== "none" && <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A number input with its unit inside the field. 44 px tall on phones. */
export function NumberField({
  id,
  label,
  unit,
  value,
  min,
  max,
  onChange,
  className,
}: {
  id: string;
  label: string;
  unit: string;
  value: number | string;
  min: number;
  max?: number;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <div className={cn("grid gap-1.5", className)}>
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </Label>
      <div className="relative">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-11 pr-14 tabular-nums sm:h-9"
        />
        <span aria-hidden className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
          {unit}
        </span>
      </div>
    </div>
  );
}

/** The inset panel a step's settings sit in. */
export function SettingsPanel({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("mt-3 rounded-lg border bg-muted/40 p-3 sm:p-4", className)}>
      <p className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}
