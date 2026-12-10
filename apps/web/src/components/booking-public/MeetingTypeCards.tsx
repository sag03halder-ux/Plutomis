"use client";

import { ArrowRightIcon, ClockIcon } from "lucide-react";
import type { PublicMeetingType } from "@/lib/api/booking-public-api";
import { hoursMinutesLabel } from "@/lib/calendar-time";
import { FOCUS_RING } from "@/components/calendar/calendar-ui";
import { cn } from "@/lib/utils";
import { usePageLayout } from "./layout";
import { LocationIcon, STEP_IN, StepHeading, locationLabel } from "./parts";

/**
 * The first screen when a host offers more than one meeting: one card each, with the icon of where it happens, the length,
 * what to expect, and an arrow. Text from the host is drawn as text.
 */
export function MeetingTypeCards({ types, title, intro, onChoose, focusHeading }: { types: Pick<PublicMeetingType, "key" | "name" | "description" | "duration_min" | "location_kind">[]; title?: string | null; intro?: string | null; onChoose: (key: string) => void; focusHeading?: boolean }) {
  const layout = usePageLayout();
  const phone = layout === "phone";
  return (
    <section className={cn("flex-1", phone ? "px-5 py-6" : "px-8 py-8", STEP_IN)} aria-labelledby="bk-types-h">
      <div className="max-w-2xl">
        <div id="bk-types-h"><StepHeading focusOnMount={focusHeading} className={phone ? "text-lg" : "text-2xl"}>{title?.trim() || "Choose a meeting"}</StepHeading></div>
        {intro ? <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-muted-foreground">{intro}</p> : <p className="mt-1.5 text-sm text-muted-foreground">Pick the one that fits. You choose the time next.</p>}
      </div>
      <ul className={cn("mt-6 grid gap-3", layout === "phone" ? "grid-cols-1" : "grid-cols-2 gap-4")} aria-label="Meeting types">
        {types.map((t) => (
          <li key={t.key} className="flex">
            <button
              type="button"
              onClick={() => onChoose(t.key)}
              className={cn("group flex w-full items-start gap-4 rounded-2xl border bg-card p-5 text-left shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-all duration-150 hover:border-foreground/25 hover:shadow-[0_8px_24px_-12px_rgb(0_0_0/0.25)] motion-reduce:transition-none", FOCUS_RING)}
            >
              <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-secondary text-foreground/80 transition-colors group-hover:bg-foreground group-hover:text-background"><LocationIcon kind={t.location_kind} className="size-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-base font-semibold leading-snug">{t.name}</span>
                <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5"><ClockIcon className="size-3.5" aria-hidden /> {hoursMinutesLabel(t.duration_min)}</span>
                  <span>{locationLabel(t.location_kind)}</span>
                </span>
                {t.description && <span className="mt-2.5 line-clamp-2 block break-words text-sm leading-relaxed text-foreground/70">{t.description}</span>}
              </span>
              <ArrowRightIcon className="mt-1 size-5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
