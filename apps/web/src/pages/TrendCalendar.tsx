"use client";

import { postDisplayText } from "@/components/posts/post-model";
import { useState, useEffect } from "react";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { getTrendCalendar } from "@/lib/api/trends-api";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { PageLoader } from "@/components/PageLoader";
import { useNavigate } from "react-router-dom";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ChevronLeft,
  ChevronRight,
  Calendar as CalendarIcon,
  Clock,
  ArrowUpRight,
} from "lucide-react";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const MONTHS = [
  "January","February","March","April","May","June",
  "July","August","September","October","November","December",
];
const SHORT_DAYS = ["Su","Mo","Tu","We","Th","Fr","Sa"];

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
}

function isToday(date: Date): boolean {
  return isSameDay(date, new Date());
}

function isoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function startOfWeek(date: Date): Date {
  const d = new Date(date);
  d.setDate(d.getDate() - d.getDay());
  return d;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CalendarEvent {
  id: string;
  content: string;
  scheduled_for: string;
  linkedin_account_id: string;
  status: string;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  scheduled: { label: "Scheduled", cls: "bg-blue-500/10 text-blue-600 border-blue-500/20" },
  published: { label: "Published", cls: "bg-green-500/10 text-green-600 border-green-500/20" },
  review: { label: "Review", cls: "bg-amber-500/10 text-amber-600 border-amber-500/20" },
};

// ---------------------------------------------------------------------------
// Post detail dialog
// ---------------------------------------------------------------------------

interface PostDetailProps {
  post: CalendarEvent | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}

/** Where the calendar's "Open" goes: the post itself in Posts (the side panel with its actions). */
export const postLink = (id: string) => `/posts?post=${encodeURIComponent(id)}`;

function PostDetail({ post, open, onOpenChange }: PostDetailProps) {
  const navigate = useNavigate();
  if (!post) return null;
  const statusCfg = STATUS_BADGE[post.status] ?? { label: post.status, cls: "bg-muted" };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          {/* pr-8 keeps the badge clear of the dialog's close button */}
          <div className="flex items-center justify-between gap-3 pr-8">
            <DialogTitle>Scheduled Post</DialogTitle>
            <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium border ${statusCfg.cls}`}>
              {statusCfg.label}
            </span>
          </div>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Clock className="size-4" />
            {new Date(post.scheduled_for).toLocaleString()}
          </div>
          <div className="rounded-lg border p-4 bg-muted/30 text-sm leading-relaxed whitespace-pre-wrap break-words">
            {postDisplayText(post.content)}
          </div>
        </div>
        <div className="flex justify-end">
          <Button onClick={() => navigate(postLink(post.id))}>
            Open <ArrowUpRight />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Calendar grid
// ---------------------------------------------------------------------------

function CalendarGrid({
  year,
  month,
  events,
  selectedDay,
  onSelectDay,
}: {
  year: number;
  month: number;
  events: Map<string, CalendarEvent[]>;
  selectedDay: Date | null;
  onSelectDay: (d: Date | null) => void;
}) {
  const today = new Date();
  const firstDay = startOfMonth(new Date(year, month, 1));
  const gridStart = startOfWeek(firstDay);

  // Build 6 weeks
  const weeks: Date[][] = [];
  let cur = new Date(gridStart);
  for (let w = 0; w < 6; w++) {
    const week: Date[] = [];
    for (let d = 0; d < 7; d++) {
      week.push(new Date(cur));
      cur.setDate(cur.getDate() + 1);
    }
    weeks.push(week);
  }

  return (
    <div className="select-none">
      {/* Day headers */}
      <div className="grid grid-cols-7 mb-1">
        {SHORT_DAYS.map(d => (
          <div key={d} className="text-center text-xs font-medium text-muted-foreground py-1">
            {d}
          </div>
        ))}
      </div>

      {/* Weeks */}
      {weeks.map((week, wi) => (
        <div key={wi} className="grid grid-cols-7 border-t border-border">
          {week.map((day, di) => {
            const inMonth = day.getMonth() === month;
            const today_ = isToday(day);
            const selected_ = selectedDay && isSameDay(day, selectedDay);
            const dayEvents = events.get(isoDate(day)) ?? [];
            const isPast = day < today && !today_;

            return (
              <div
                key={di}
                className={`
                  min-h-[80px] border-r border-b border-border p-1 cursor-pointer transition-colors
                  last:border-r-0
                  ${inMonth ? "bg-background" : "bg-muted/20"}
                  ${selected_ ? "bg-primary/5 ring-1 ring-primary/30" : "hover:bg-muted/30"}
                  ${today_ ? "bg-primary/10" : ""}
                  ${isPast && inMonth ? "opacity-60" : ""}
                `}
                onClick={() => onSelectDay(inMonth ? day : null)}
              >
                <div className={`
                  w-6 h-6 rounded-full flex items-center justify-center text-xs mb-0.5 mx-auto
                  ${today_ ? "bg-primary text-primary-foreground font-bold" : ""}
                  ${!inMonth ? "text-muted-foreground/40" : ""}
                  ${selected_ && !today_ ? "bg-primary/20 font-semibold" : ""}
                `}>
                  {day.getDate()}
                </div>
                <div className="space-y-0.5 overflow-hidden">
                  {dayEvents.slice(0, 3).map(ev => (
                    <div
                      key={ev.id}
                      className="text-[10px] px-1 py-0.5 rounded bg-primary/10 text-primary truncate"
                      title={ev.content.replace(/<[^>]*>/g, "")}
                    >
                      <Clock className="inline size-2.5 mr-0.5" />
                      {new Date(ev.scheduled_for).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </div>
                  ))}
                  {dayEvents.length > 3 && (
                    <div className="text-[10px] text-center text-muted-foreground">
                      +{dayEvents.length - 3} more
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Day detail panel
// ---------------------------------------------------------------------------

function DayPanel({
  day,
  events,
  onSelectEvent,
}: {
  day: Date;
  events: CalendarEvent[];
  onSelectEvent: (e: CalendarEvent) => void;
}) {
  if (events.length === 0) {
    return (
      <div className="text-center py-8 text-muted-foreground">
        <CalendarIcon className="size-8 mx-auto mb-2 opacity-30" />
        <p className="text-sm">No posts scheduled for this day.</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold">
        {day.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
      </h3>
      <div className="space-y-2">
        {events.map(ev => {
          const cfg = STATUS_BADGE[ev.status] ?? { label: ev.status, cls: "bg-muted" };
          return (
            <button
              key={ev.id}
              className="w-full text-left rounded-lg border p-3 hover:bg-muted/30 transition-colors"
              onClick={() => onSelectEvent(ev)}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-sm font-medium flex items-center gap-1">
                  <Clock className="size-3" />
                  {new Date(ev.scheduled_for).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
                <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium border ${cfg.cls}`}>
                  {cfg.label}
                </span>
              </div>
              <p className="text-xs text-muted-foreground line-clamp-2">
                {ev.content.replace(/<[^>]*>/g, "").slice(0, 120)}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function TrendCalendarPage() {
  const { workspaceId } = useWorkspace();
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [month, setMonth] = useState(today.getMonth());
  const [events, setEvents] = useState<Map<string, CalendarEvent[]>>(new Map());
  const [loading, setLoading] = useState(true);
  const [selectedDay, setSelectedDay] = useState<Date | null>(today);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [viewingPost, setViewingPost] = useState<CalendarEvent | null>(null);

  const load = async () => {
    if (!workspaceId) return;
    setLoading(true);
    try {
      const from = new Date(year, month, 1);
      const to = new Date(year, month + 1, 0, 23, 59, 59);
      const data = await getTrendCalendar(
        workspaceId,
        from.toISOString(),
        to.toISOString(),
      );
      const filtered = statusFilter === "all"
        ? data
        : data.filter(e => e.status === statusFilter);

      const map = new Map<string, CalendarEvent[]>();
      for (const ev of filtered) {
        const d = isoDate(new Date(ev.scheduled_for));
        if (!map.has(d)) map.set(d, []);
        map.get(d)!.push(ev);
      }
      setEvents(map);
    } catch {
      toast.error("Failed to load calendar");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [workspaceId, year, month, statusFilter]);

  const selectedDayEvents = selectedDay ? (events.get(isoDate(selectedDay)) ?? []) : [];
  const totalScheduled = Array.from(events.values()).reduce((acc, evs) => acc + evs.length, 0);

  const navigate = (direction: -1 | 1) => {
    let m = month + direction;
    let y = year;
    if (m < 0) { m = 11; y--; }
    if (m > 11) { m = 0; y++; }
    setMonth(m);
    setYear(y);
    setSelectedDay(null);
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Calendar</h1>
          <p className="text-sm text-muted-foreground">
            When your AI posts go out. Open one to edit, schedule or cancel it in Posts.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="scheduled">Scheduled</SelectItem>
              <SelectItem value="published">Published</SelectItem>
              <SelectItem value="review">Review</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-sm text-muted-foreground font-mono">
            {totalScheduled} post{totalScheduled !== 1 ? "s" : ""}
          </span>
        </div>
      </div>

      <div className="flex gap-6">
        {/* Calendar */}
        <Card className="flex-1 overflow-hidden">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <Button variant="outline" size="icon" onClick={() => navigate(-1)}>
                  <ChevronLeft className="size-4" />
                </Button>
                <CardTitle className="text-lg">
                  {MONTHS[month]} {year}
                </CardTitle>
                <Button variant="outline" size="icon" onClick={() => navigate(1)}>
                  <ChevronRight className="size-4" />
                </Button>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setYear(today.getFullYear());
                  setMonth(today.getMonth());
                  setSelectedDay(today);
                }}
              >
                Today
              </Button>
            </div>
          </CardHeader>
          <CardContent className="p-0 px-2 pb-2">
            {loading ? (
              <PageLoader size="section" />
            ) : (
              <CalendarGrid
                year={year}
                month={month}
                events={events}
                selectedDay={selectedDay}
                onSelectDay={setSelectedDay}
              />
            )}
          </CardContent>
        </Card>

        {/* Day detail panel */}
        <Card className="w-80 shrink-0">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">
              {selectedDay
                ? selectedDay.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })
                : "Select a day"}
            </CardTitle>
            {selectedDay && (
              <p className="text-xs text-muted-foreground">
                {selectedDayEvents.length} post{selectedDayEvents.length !== 1 ? "s" : ""}
              </p>
            )}
          </CardHeader>
          <CardContent>
            {loading ? (
              <PageLoader size="section" />
            ) : selectedDay ? (
              <DayPanel
                day={selectedDay}
                events={selectedDayEvents}
                onSelectEvent={setViewingPost}
              />
            ) : (
              <p className="text-sm text-muted-foreground text-center py-4">
                Click a day to see scheduled posts.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Post detail */}
      <PostDetail
        post={viewingPost}
        open={!!viewingPost}
        onOpenChange={o => { if (!o) setViewingPost(null); }}
      />
    </div>
  );
}
