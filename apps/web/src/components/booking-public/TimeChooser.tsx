"use client";

import { safeExternalUrl } from "@/lib/safe-link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowRightIcon, CalendarDaysIcon, CalendarOffIcon, ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, RefreshCwIcon, WifiOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCUS_RING } from "@/components/calendar/calendar-ui";
import { PublicApiError, type PublicSlot } from "@/lib/api/booking-public-api";
import { sampleSlots } from "@/lib/booking-sample-slots";
import { type SafeLink, zoneShort } from "@/lib/booking-public-media";
import { addDays, addMonths, formatClock, formatDayLong, localDateOf, monthLong, parseDate, startOfWeek, weekdayLong, weekdayOf, weekdayShort } from "@/lib/calendar-time";
import { groupSlotsByDate, monthCells, monthRange, monthStart } from "@/lib/public-booking";
import { cn } from "@/lib/utils";
import { LinkChips } from "./BookingPageHero";
import { usePageLayout } from "./layout";
import { STEP_IN, StepHeading, useOnline } from "./parts";

export interface RangeResult {
  slots: PublicSlot[];
  degraded: boolean;
  linkOnlyUrl: string | null;
  /** the host's own zone, when the API tells us (shown next to the visitor's time) */
  hostTimeZone?: string | null;
}

export interface TimeChooserProps {
  /** changes when the meeting type or the link changes, so cached months are not reused */
  scope: string;
  tz: string;
  hour12: boolean;
  loadRange: (range: { from: string; to: string }, tz: string) => Promise<RangeResult>;
  /** called with a slot when one is picked, and with null when the day changes away from it */
  onSelect: (slot: PublicSlot | null) => void;
  selected?: PublicSlot | null;
  /** bumped after a taken time so the months are fetched again */
  refreshKey?: number;
  /** the settings preview: made-up times, no network at all */
  sample?: boolean;
  durationMin?: number;
  /** the button under the time list (tablet and desktop; on a phone the sticky bottom bar of the flow does this) */
  onContinue?: () => void;
  continueLabel?: string;
  hostName?: string;
  hostLinks?: SafeLink[];
  onHostZone?: (zone: string) => void;
  /** the heading of the step takes focus when this is true (set after the first step change) */
  focusHeading?: boolean;
  heading?: string;
}

const MAX_MONTHS_AHEAD = 6;

// ---------------------------------------------------------------------------------------------------------------------
// state shared by the two sources of times

function useMonthState(tz: string) {
  const nowMs = useRef(Date.now()).current;
  const today = localDateOf(nowMs, tz);
  const [month, setMonth] = useState(() => monthStart(today));
  const [moved, setMoved] = useState(false);
  const advanced = useRef(0);
  /** a month with nothing open at the start moves on to the next one (twice at most), so the visitor is not shown an empty grid */
  const [exhausted, setExhausted] = useState(false);
  const settle = (loaded: boolean, empty: boolean) => {
    if (!loaded || moved || exhausted) return;
    if (!empty) return;
    if (advanced.current >= 2) setExhausted(true);
    else {
      advanced.current += 1;
      setMonth((m) => addMonths(m, 1));
    }
  };
  return { nowMs, today, month, setMonth, moved, setMoved, exhausted, settle };
}

type Source = {
  loading: boolean;
  fetching: boolean;
  error: Error | null;
  retry: () => void;
  data: RangeResult | null;
};

export function TimeChooser(props: TimeChooserProps) {
  return props.sample ? <SampleChooser {...props} /> : <LiveChooser {...props} />;
}

function LiveChooser(props: TimeChooserProps) {
  const m = useMonthState(props.tz);
  const { scope, tz, loadRange, refreshKey = 0, onHostZone } = props;
  const q = useQuery({
    queryKey: ["public-slots", scope, m.month, tz, refreshKey],
    retry: false,
    staleTime: 0,
    queryFn: async (): Promise<RangeResult> => {
      const range = monthRange(m.month, tz, Date.now());
      if (!range) return { slots: [], degraded: false, linkOnlyUrl: null };
      return loadRange(range, tz);
    },
  });
  const empty = !!q.data && q.data.slots.length === 0 && !q.data.degraded && !q.data.linkOnlyUrl;
  useEffect(() => {
    m.settle(!!q.data, empty);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data, empty]);
  useEffect(() => {
    if (q.data?.hostTimeZone && onHostZone) onHostZone(q.data.hostTimeZone);
  }, [q.data, onHostZone]);
  const source: Source = { loading: q.isPending, fetching: q.isFetching, error: q.isError ? (q.error as Error) : null, retry: () => void q.refetch(), data: q.data ?? null };
  return <ChooserView {...props} {...m} source={source} />;
}

function SampleChooser(props: TimeChooserProps) {
  const m = useMonthState(props.tz);
  const { tz, durationMin = 30 } = props;
  const data = useMemo<RangeResult>(() => {
    const range = monthRange(m.month, tz, Date.now());
    return { slots: range ? sampleSlots(range, tz, durationMin) : [], degraded: false, linkOnlyUrl: null };
  }, [m.month, tz, durationMin]);
  useEffect(() => {
    m.settle(true, data.slots.length === 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);
  return <ChooserView {...props} {...m} source={{ loading: false, fetching: false, error: null, retry: () => undefined, data }} />;
}

// ---------------------------------------------------------------------------------------------------------------------
// the view

type ViewProps = TimeChooserProps & ReturnType<typeof useMonthState> & { source: Source };

function ChooserView({ tz, hour12, onSelect, selected, onContinue, continueLabel = "Continue", hostName, hostLinks = [], focusHeading, heading = "Select a date and time", today, nowMs, month, setMonth, setMoved, exhausted, source }: ViewProps) {
  const layout = usePageLayout();
  const phone = layout === "phone";
  const online = useOnline();
  const [day, setDay] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);

  const slots = source.data?.slots;
  const grouped = useMemo(() => groupSlotsByDate(slots ?? [], tz), [slots, tz]);

  // the chosen day: keep it while it has times, else the day of the selection, else the first day with times
  useEffect(() => {
    if (day && grouped.has(day)) return;
    const sel = selected ? localDateOf(Date.parse(selected.starts_at), tz) : null;
    setDay(sel && grouped.has(sel) ? sel : [...grouped.keys()][0] ?? null);
  }, [grouped, day, selected, tz]);

  // when the connection comes back, ask again without making the visitor press anything
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current && source.error) source.retry();
    wasOnline.current = online;
  }, [online, source]);

  const thisMonth = monthStart(today);
  const maxMonth = monthStart(addMonths(today, MAX_MONTHS_AHEAD));
  const canPrev = month > thisMonth;
  const canNext = month < maxMonth;
  const changeMonth = (m: string) => {
    if (m < thisMonth || m > maxMonth) return;
    setMoved(true);
    setMonth(m);
    setDay(null);
  };
  const pickDay = (d: string) => {
    setDay(d);
    if (selected && localDateOf(Date.parse(selected.starts_at), tz) !== d) onSelect(null);
  };
  const times = day ? grouped.get(day) ?? [] : [];

  // ---- whole-chooser states
  if (source.error) {
    const offline = !online || (source.error instanceof PublicApiError && source.error.code === "network");
    return (
      <section className={cn("flex flex-col items-center gap-3 rounded-2xl border border-dashed px-6 py-12 text-center", STEP_IN)} role="alert">
        <span className="flex size-12 items-center justify-center rounded-full bg-secondary text-muted-foreground">{offline ? <WifiOffIcon className="size-5" aria-hidden /> : <CalendarOffIcon className="size-5" aria-hidden />}</span>
        <h2 className="text-base font-semibold">{offline ? "You seem to be offline" : "We could not load the times"}</h2>
        <p className="max-w-sm text-sm text-muted-foreground">{offline ? "Check your connection. The times load again as soon as you are back online." : "Something went wrong on our side. Try again in a moment."}</p>
        <Button size="sm" variant="outline" onClick={source.retry}><RefreshCwIcon /> Try again</Button>
      </section>
    );
  }
  if (exhausted && source.data && grouped.size === 0 && !source.data.degraded && !source.data.linkOnlyUrl) {
    return <NoTimesAtAll hostName={hostName} links={hostLinks} />;
  }

  const { y, m: mo } = parseDate(month);
  const stripDays = (() => {
    const list = [...grouped.keys()].slice(0, 14);
    if (day && !list.includes(day)) list.push(day);
    return list.sort();
  })();
  const calendar = (
    <MonthCalendar month={month} today={today} grouped={grouped} loading={source.loading} busy={source.fetching} day={day} canPrev={canPrev} canNext={canNext} onMonth={changeMonth} onPick={(d) => { pickDay(d); setSheet(false); }} minMonth={thisMonth} maxMonth={maxMonth} />
  );

  return (
    <section className={cn("min-w-0", STEP_IN)} aria-labelledby="bk-pick-h">
      <div id="bk-pick-h"><StepHeading focusOnMount={focusHeading} className={phone ? "text-lg" : undefined}>{heading}</StepHeading></div>

      <div className={cn("mt-5", phone ? "" : "grid grid-cols-[minmax(0,1fr)_15rem] gap-8")}>
        {phone ? (
          <div>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-semibold" aria-live="polite">{monthLong(mo)} {y}</h3>
              <button type="button" onClick={() => setSheet(true)} className={cn("-mr-2 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-foreground/80 hover:text-foreground", FOCUS_RING)}>
                <CalendarDaysIcon className="size-4" aria-hidden /> Pick another month
              </button>
            </div>
            <DateStrip loading={source.loading} days={stripDays} grouped={grouped} day={day} today={today} onPick={pickDay} onMore={() => setSheet(true)} />
            <Sheet open={sheet} onOpenChange={setSheet}>
              <SheetContent side="bottom" className="rounded-t-3xl px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
                <SheetHeader className="text-left">
                  <SheetTitle>Pick a date</SheetTitle>
                  <SheetDescription className="sr-only">Days with open times are filled in.</SheetDescription>
                </SheetHeader>
                <div className="mt-4">{calendar}</div>
              </SheetContent>
            </Sheet>
          </div>
        ) : (
          <div className="min-w-0">{calendar}</div>
        )}

        <div className={cn("min-w-0", phone && "mt-6")}>
          <TimesPane
            loading={source.loading}
            data={source.data}
            noneInMonth={grouped.size === 0}
            day={day}
            times={times}
            tz={tz}
            hour12={hour12}
            nowMs={nowMs}
            selected={selected ?? null}
            onSelect={onSelect}
            onContinue={!phone ? onContinue : undefined}
            continueLabel={continueLabel}
            phone={phone}
          />
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// month grid with arrow key navigation

interface MonthCalendarProps {
  month: string;
  today: string;
  grouped: Map<string, PublicSlot[]>;
  loading: boolean;
  busy: boolean;
  day: string | null;
  canPrev: boolean;
  canNext: boolean;
  minMonth: string;
  maxMonth: string;
  onMonth: (month: string) => void;
  onPick: (date: string) => void;
}

export function MonthCalendar({ month, today, grouped, loading, busy, day, canPrev, canNext, minMonth, maxMonth, onMonth, onPick }: MonthCalendarProps) {
  const { y, m } = parseDate(month);
  const cells = useMemo(() => monthCells(month, new Set(grouped.keys())), [month, grouped]);
  const [focusDate, setFocusDate] = useState<string>(() => day ?? (month === monthStart(today) ? today : month));
  const gridRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef(false);

  // the focusable day follows the chosen day and the month on show
  useEffect(() => {
    setFocusDate((f) => {
      if (day && day.startsWith(month.slice(0, 7))) return day;
      if (f.startsWith(month.slice(0, 7))) return f;
      return month === monthStart(today) ? today : month;
    });
  }, [day, month, today]);
  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-date="${focusDate}"]`)?.focus();
  }, [focusDate, month]);

  const moveTo = (date: string) => {
    const target = monthStart(date);
    if (target < minMonth || target > maxMonth) return;
    pendingFocus.current = true;
    setFocusDate(date);
    if (target !== month) onMonth(target);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    let next: string | null = null;
    const f = focusDate;
    switch (e.key) {
      case "ArrowLeft": next = addDays(f, -1); break;
      case "ArrowRight": next = addDays(f, 1); break;
      case "ArrowUp": next = addDays(f, -7); break;
      case "ArrowDown": next = addDays(f, 7); break;
      case "Home": next = startOfWeek(f, 1); break;
      case "End": next = addDays(startOfWeek(f, 1), 6); break;
      case "PageUp": next = addMonths(f, e.shiftKey ? -12 : -1); break;
      case "PageDown": next = addMonths(f, e.shiftKey ? 12 : 1); break;
      default: return;
    }
    e.preventDefault();
    moveTo(next);
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-base font-semibold" aria-live="polite" id={`bk-month-${month}`}>{monthLong(m)} {y}</h3>
        <div className="flex gap-1">
          <Button type="button" variant="ghost" size="icon" className="size-11 rounded-xl sm:size-9" aria-label="Previous month" disabled={!canPrev} onClick={() => onMonth(addMonths(month, -1))}><ChevronLeftIcon /></Button>
          <Button type="button" variant="ghost" size="icon" className="size-11 rounded-xl sm:size-9" aria-label="Next month" disabled={!canNext} onClick={() => onMonth(addMonths(month, 1))}><ChevronRightIcon /></Button>
        </div>
      </div>
      <div ref={gridRef} role="grid" aria-labelledby={`bk-month-${month}`} aria-busy={busy || loading} onKeyDown={onKeyDown}>
        <div role="row" className="grid grid-cols-7 text-center text-xs font-medium text-muted-foreground">
          {cells.slice(0, 7).map((c) => (
            <div key={c.date} role="columnheader" aria-label={weekdayLong(weekdayOf(c.date))} className="py-2">{weekdayShort(weekdayOf(c.date))}</div>
          ))}
        </div>
        {Array.from({ length: 6 }, (_, r) => {
          const row = cells.slice(r * 7, r * 7 + 7);
          if (row.every((c) => !c.inMonth)) return null;
          return (
            <div role="row" key={r} className="grid grid-cols-7">
              {row.map((c) => {
                if (!c.inMonth) return <div key={c.date} role="gridcell" aria-hidden="true" className="h-12" />;
                const n = grouped.get(c.date)?.length ?? 0;
                const sel = c.date === day;
                const isToday = c.date === today;
                const label = `${formatDayLong(c.date)}, ${loading ? "loading" : n > 0 ? `${n} time${n === 1 ? "" : "s"} open` : "no times"}`;
                return (
                  <div key={c.date} role="gridcell" aria-selected={sel} className="flex h-12 items-center justify-center p-0.5">
                    {loading ? (
                      <Skeleton className="size-10 rounded-xl bg-foreground/[0.09]" />
                    ) : (
                      <button
                        type="button"
                        data-date={c.date}
                        tabIndex={c.date === focusDate ? 0 : -1}
                        aria-disabled={!c.available}
                        aria-current={isToday ? "date" : undefined}
                        aria-label={label}
                        onFocus={() => setFocusDate(c.date)}
                        onClick={() => c.available && onPick(c.date)}
                        className={cn(
                          "relative flex size-full max-w-12 items-center justify-center rounded-xl text-[15px] tabular-nums transition-colors duration-150 motion-reduce:transition-none",
                          FOCUS_RING,
                          sel ? "bg-primary font-semibold text-primary-foreground shadow-sm" : c.available ? "bg-foreground/[0.06] font-semibold text-foreground hover:bg-foreground/[0.12]" : "cursor-default text-muted-foreground/55",
                        )}
                      >
                        {parseDate(c.date).d}
                        {isToday && <span className={cn("absolute bottom-1 size-1 rounded-full", sel ? "bg-primary-foreground" : "bg-foreground/50")} aria-hidden />}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// phone: a strip of the next days that have times

function DateStrip({ loading, days, grouped, day, today, onPick, onMore }: { loading: boolean; days: string[]; grouped: Map<string, PublicSlot[]>; day: string | null; today: string; onPick: (d: string) => void; onMore: () => void }) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    el?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [day]);
  if (loading) {
    return (
      <div className="-mx-5 flex gap-2 overflow-hidden px-5" aria-busy="true" aria-label="Loading dates">
        {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[76px] w-14 shrink-0 rounded-2xl bg-foreground/[0.09]" />)}
      </div>
    );
  }
  if (days.length === 0) return <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">No open days this month. Try another month.</p>;
  return (
    <ul ref={ref} className="bk-strip -mx-5 flex snap-x scroll-px-5 gap-2 overflow-x-auto px-5 pb-1" aria-label="Days with open times">
      {days.map((d) => {
        const sel = d === day;
        const n = grouped.get(d)?.length ?? 0;
        const { m, d: dn } = parseDate(d);
        return (
          <li key={d} className="snap-start">
            <button
              type="button"
              aria-pressed={sel}
              aria-label={`${formatDayLong(d)}, ${n} time${n === 1 ? "" : "s"} open`}
              onClick={() => onPick(d)}
              className={cn("flex h-[76px] w-14 flex-col items-center justify-center rounded-2xl border text-center transition-colors duration-150", FOCUS_RING, sel ? "border-primary bg-primary text-primary-foreground shadow-sm" : "bg-card hover:bg-secondary")}
            >
              <span className={cn("text-xs font-medium", sel ? "text-primary-foreground/85" : "text-muted-foreground")}>{d === today ? "Today" : weekdayShort(weekdayOf(d))}</span>
              <span className="text-xl font-semibold leading-tight tabular-nums">{dn}</span>
              <span className={cn("text-xs", sel ? "text-primary-foreground/85" : "text-muted-foreground")}>{monthLong(m).slice(0, 3)}</span>
            </button>
          </li>
        );
      })}
      <li className="snap-start">
        <button type="button" onClick={onMore} className={cn("flex h-[76px] w-16 flex-col items-center justify-center gap-1 rounded-2xl border border-dashed text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground", FOCUS_RING)}>
          <CalendarDaysIcon className="size-4" aria-hidden /> More
        </button>
      </li>
    </ul>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// the times of the picked day, a radio group

function TimesPane({ loading, data, noneInMonth, day, times, tz, hour12, nowMs, selected, onSelect, onContinue, continueLabel, phone }: { loading: boolean; data: RangeResult | null; noneInMonth: boolean; day: string | null; times: PublicSlot[]; tz: string; hour12: boolean; nowMs: number; selected: PublicSlot | null; onSelect: (s: PublicSlot | null) => void; onContinue?: () => void; continueLabel: string; phone: boolean }) {
  if (loading) {
    return (
      <div aria-busy="true" aria-label="Loading times" className="space-y-2.5">
        <Skeleton className="mb-4 h-5 w-32 bg-foreground/[0.09]" />
        {Array.from({ length: phone ? 6 : 5 }, (_, i) => <Skeleton key={i} className="h-12 w-full rounded-xl bg-foreground/[0.09]" />)}
      </div>
    );
  }
  if (data?.linkOnlyUrl) {
    return (
      <div className="rounded-2xl border p-5 text-sm">
        <p className="font-medium">Booked on another page</p>
        <Button asChild className="mt-3 w-full"><a href={safeExternalUrl(data.linkOnlyUrl) ?? undefined} target="_blank" rel="noopener noreferrer"><ExternalLinkIcon /> Open the booking page</a></Button>
      </div>
    );
  }
  if (noneInMonth) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed px-5 py-8 text-center">
        <CalendarOffIcon className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium">{data?.degraded ? "Times are not available right now" : "No times open this month"}</p>
        <p className="text-xs text-muted-foreground">{data?.degraded ? "Please try again in a little while, or contact the host directly." : "Try the next month, or contact the host and ask for a time."}</p>
      </div>
    );
  }
  const abbr = zoneShort(times[0] ? Date.parse(times[0].starts_at) : nowMs, tz);
  return (
    <div>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="text-base font-semibold">{day ? formatDayLong(day).replace(/ \d{4}$/, "") : "Pick a day"}</h3>
        <span className="text-xs text-muted-foreground">{abbr}</span>
      </div>
      <TimeRadioGroup times={times} tz={tz} hour12={hour12} selected={selected} onSelect={onSelect} phone={phone} dayLabel={day ? formatDayLong(day) : "Times"} />
      {onContinue && (
        <Button type="button" size="lg" className="mt-4 h-12 w-full gap-2 rounded-xl text-base" disabled={!selected} onClick={onContinue}>
          {continueLabel} <ArrowRightIcon />
        </Button>
      )}
    </div>
  );
}

export function TimeRadioGroup({ times, tz, hour12, selected, onSelect, phone, dayLabel }: { times: PublicSlot[]; tz: string; hour12: boolean; selected: PublicSlot | null; onSelect: (s: PublicSlot) => void; phone: boolean; dayLabel: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selIndex = times.findIndex((s) => s.starts_at === selected?.starts_at);
  const tabbable = selIndex >= 0 ? selIndex : 0;
  const move = (i: number) => {
    const n = (i + times.length) % times.length;
    onSelect(times[n]);
    refs.current[n]?.focus();
  };
  const onKeyDown = (e: React.KeyboardEvent, i: number) => {
    if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); move(i + 1); }
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); move(i - 1); }
    else if (e.key === "Home") { e.preventDefault(); move(0); }
    else if (e.key === "End") { e.preventDefault(); move(times.length - 1); }
  };
  return (
    <div role="radiogroup" aria-label={`Times on ${dayLabel}`} className={cn(phone ? "grid grid-cols-3 gap-2" : "flex max-h-[19.5rem] flex-col gap-2 overflow-y-auto pr-1")}>
      {times.map((s, i) => {
        const ms = Date.parse(s.starts_at);
        const on = i === selIndex;
        return (
          <button
            key={s.starts_at}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={i === tabbable ? 0 : -1}
            aria-label={`${formatClock(ms, tz, hour12)} ${zoneShort(ms, tz)}`}
            onClick={() => onSelect(s)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(
              "flex h-12 shrink-0 items-center justify-center rounded-xl border text-[15px] font-semibold tabular-nums transition-colors duration-150 motion-reduce:transition-none",
              FOCUS_RING,
              on ? "border-primary bg-primary text-primary-foreground shadow-sm" : "bg-card text-foreground hover:border-foreground/30 hover:bg-secondary",
            )}
          >
            {formatClock(ms, tz, hour12)}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// nothing open at all

function NoTimesAtAll({ hostName, links }: { hostName?: string; links: SafeLink[] }) {
  return (
    <section className={cn("flex flex-col items-center rounded-2xl border border-dashed px-6 py-12 text-center", STEP_IN)} data-testid="no-times">
      <span className="flex size-12 items-center justify-center rounded-full bg-secondary text-muted-foreground"><CalendarOffIcon className="size-5" aria-hidden /></span>
      <StepHeading className="mt-4 text-lg">No times are open right now</StepHeading>
      <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">{hostName ? `${hostName} has nothing free in the next couple of months.` : "There is nothing free in the next couple of months."} {links.length > 0 ? "You can reach out directly:" : "Please contact them directly to arrange a time."}</p>
      {links.length > 0 && <LinkChips links={links} className="mt-5 justify-center" />}
    </section>
  );
}
