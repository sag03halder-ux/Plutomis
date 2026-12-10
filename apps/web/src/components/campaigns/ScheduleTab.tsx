"use client";

import { useState, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ds/SectionCard";
import { InlineNotice } from "./flow/FlowParts";
import { describeWorkingHours, windowSpan } from "./flow/working-hours";
import { cn } from "@/lib/utils";
import type { Campaign } from "./CampaignHeader";
import { workingHoursProblem } from "@/lib/campaign-validation";

// One entry per zone the server understands (api-server lib/working-hours.ts TIMEZONE_MAP). The list used to
// stop at 8 zones, so a customer in US Central or Mountain time could not pick their own.
const timezones = [
  { value: "UTC-12:00", label: "(UTC-12:00) International Date Line West", iana: "Etc/GMT+12" },
  { value: "UTC-11:00", label: "(UTC-11:00) Midway Island, Samoa", iana: "Pacific/Midway" },
  { value: "UTC-10:00", label: "(UTC-10:00) Hawaii", iana: "Pacific/Honolulu" },
  { value: "UTC-09:00", label: "(UTC-09:00) Alaska", iana: "America/Anchorage" },
  { value: "UTC-08:00", label: "(UTC-08:00) Pacific Time (US & Canada), Tijuana", iana: "America/Los_Angeles" },
  { value: "UTC-07:00", label: "(UTC-07:00) Mountain Time (US & Canada), Denver", iana: "America/Denver" },
  { value: "UTC-06:00", label: "(UTC-06:00) Central Time (US & Canada), Mexico City", iana: "America/Chicago" },
  { value: "UTC-05:00", label: "(UTC-05:00) Eastern Time (US & Canada), Bogota, Lima", iana: "America/New_York" },
  { value: "UTC-04:00", label: "(UTC-04:00) Caracas, La Paz (no daylight saving)", iana: "America/Caracas" },
  { value: "UTC-03:30", label: "(UTC-03:30) Newfoundland", iana: "America/St_Johns" },
  { value: "UTC-03:00", label: "(UTC-03:00) Sao Paulo, Buenos Aires", iana: "America/Sao_Paulo" },
  { value: "UTC-02:00", label: "(UTC-02:00) Mid-Atlantic", iana: "Etc/GMT+2" },
  { value: "UTC-01:00", label: "(UTC-01:00) Azores", iana: "Atlantic/Azores" },
  { value: "UTC+00:00", label: "(UTC+00:00) London, Dublin, Lisbon, Casablanca", iana: "Europe/London" },
  { value: "UTC+01:00", label: "(UTC+01:00) Amsterdam, Berlin, Rome, Paris, Madrid", iana: "Europe/Berlin" },
  { value: "UTC+02:00", label: "(UTC+02:00) Athens, Helsinki, Cairo, Johannesburg", iana: "Europe/Athens" },
  { value: "UTC+03:00", label: "(UTC+03:00) Moscow, Istanbul, Riyadh, Nairobi", iana: "Europe/Moscow" },
  { value: "UTC+03:30", label: "(UTC+03:30) Tehran", iana: "Asia/Tehran" },
  { value: "UTC+04:00", label: "(UTC+04:00) Dubai, Abu Dhabi, Baku", iana: "Asia/Dubai" },
  { value: "UTC+04:30", label: "(UTC+04:30) Kabul", iana: "Asia/Kabul" },
  { value: "UTC+05:00", label: "(UTC+05:00) Karachi, Tashkent", iana: "Asia/Karachi" },
  { value: "UTC+05:30", label: "(UTC+05:30) Chennai, Kolkata, Mumbai, New Delhi", iana: "Asia/Kolkata" },
  { value: "UTC+05:45", label: "(UTC+05:45) Kathmandu", iana: "Asia/Kathmandu" },
  { value: "UTC+06:00", label: "(UTC+06:00) Dhaka, Almaty", iana: "Asia/Dhaka" },
  { value: "UTC+06:30", label: "(UTC+06:30) Yangon", iana: "Asia/Yangon" },
  { value: "UTC+07:00", label: "(UTC+07:00) Bangkok, Hanoi, Jakarta", iana: "Asia/Bangkok" },
  { value: "UTC+08:00", label: "(UTC+08:00) Beijing, Perth, Singapore, Hong Kong", iana: "Asia/Shanghai" },
  { value: "UTC+09:00", label: "(UTC+09:00) Osaka, Sapporo, Tokyo, Seoul", iana: "Asia/Tokyo" },
  { value: "UTC+09:30", label: "(UTC+09:30) Darwin, Adelaide", iana: "Australia/Darwin" },
  { value: "UTC+10:00", label: "(UTC+10:00) Sydney, Melbourne, Brisbane", iana: "Australia/Sydney" },
  { value: "UTC+11:00", label: "(UTC+11:00) Solomon Islands, New Caledonia", iana: "Pacific/Noumea" },
  { value: "UTC+12:00", label: "(UTC+12:00) Auckland, Fiji", iana: "Pacific/Auckland" },
];

/**
 * The option matching the browser's own time zone, so a new campaign starts on the customer's clock. It used to
 * default to UTC+05:30 (India) for everyone. Matching on the IANA name (not today's offset) keeps daylight
 * saving right: "UTC-05:00" means America/New_York on the server, but UTC-04:00 would mean Caracas.
 */
/** "UTC" is what the server stores on a campaign nobody has scheduled yet: treat it as "not chosen", not as a choice. */
function explicitTimezone(value: string | null | undefined): string | null {
  return value && value !== "UTC" ? value : null;
}

function defaultTimezoneValue(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const exact = timezones.find((tz) => tz.iana === zone);
    if (exact) return exact.value;
  } catch {
    /* fall through */
  }
  return "UTC+00:00";
}

const timeOptions: { value: string; label: string }[] = [];
for (let hour = 0; hour < 24; hour++) {
  for (const minute of [0, 30]) {
    const timeString = `${hour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}`;
    timeOptions.push({ value: timeString, label: timeString });
  }
}

const daysOfWeek = [
  { id: "sunday", label: "Sunday" },
  { id: "monday", label: "Monday" },
  { id: "tuesday", label: "Tuesday" },
  { id: "wednesday", label: "Wednesday" },
  { id: "thursday", label: "Thursday" },
  { id: "friday", label: "Friday" },
  { id: "saturday", label: "Saturday" },
];

const defaultWorkingHours: Record<string, { active: boolean; from: string; to: string }> = {
  sunday: { active: false, from: "09:00", to: "17:00" },
  monday: { active: true, from: "09:00", to: "17:00" },
  tuesday: { active: true, from: "09:00", to: "17:00" },
  wednesday: { active: true, from: "09:00", to: "17:00" },
  thursday: { active: true, from: "09:00", to: "17:00" },
  friday: { active: true, from: "09:00", to: "17:00" },
  saturday: { active: false, from: "09:00", to: "17:00" },
};

export default function ScheduleTab({ campaign, setCampaign }: {
  campaign: Campaign;
  setCampaign?: (c: Campaign | ((prev: Campaign) => Campaign)) => void;
}) {
  const parseWorkingHours = (
    raw: any,
  ): Record<string, { active: boolean; from: string; to: string }> => {
    if (!raw) return defaultWorkingHours;
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === "object") return { ...defaultWorkingHours, ...parsed };
    } catch (_) {
      // fall through to default
    }
    return defaultWorkingHours;
  };

  const [timezone, setTimezone] = useState(explicitTimezone(campaign.schedule_timezone) || defaultTimezoneValue());
  const [workingHours, setWorkingHours] = useState<Record<string, { active: boolean; from: string; to: string }>>(
    () => parseWorkingHours((campaign as any).working_hours),
  );

  // Re-sync local state when the persisted campaign prop changes (e.g. after a
  // fresh fetch or an external update).
  useEffect(() => {
    setTimezone(explicitTimezone(campaign.schedule_timezone) || defaultTimezoneValue());
  }, [campaign.schedule_timezone]);

  useEffect(() => {
    setWorkingHours(parseWorkingHours((campaign as any).working_hours));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [(campaign as any).working_hours]);

  // What the tab SHOWS is what gets saved. With nothing stored the tab displayed Mon-Fri 9-5, but the server treats
  // "no working hours" as 24/7 including weekends, so customers who only looked at the tab (and did not touch
  // it) ran around the clock. Seed the displayed values into the campaign on first view.
  useEffect(() => {
    if (!(campaign as any).working_hours || !explicitTimezone(campaign.schedule_timezone)) {
      setCampaign?.((p) => ({
        ...(p as any),
        working_hours: (p as any).working_hours ?? workingHours,
        schedule_timezone: explicitTimezone((p as any).schedule_timezone) || timezone,
      }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hoursProblem = workingHoursProblem(workingHours);

  const handleTimezoneChange = (newTimezone: string) => {
    setTimezone(newTimezone);
    setCampaign?.((prev) => ({ ...(prev as any), schedule_timezone: newTimezone }));
  };

  const handleWorkingHoursChange = (dayId: string, field: string, value: any) => {
    setWorkingHours((prev) => {
      const next = {
        ...prev,
        [dayId]: {
          ...prev[dayId],
          [field]: value,
        },
      };
      setCampaign?.((p) => ({ ...(p as any), working_hours: next }));
      return next;
    });
  };

  const handleApplyToAllActiveDays = (templateDayId: string) => {
    const templateSettings = workingHours[templateDayId];
    setWorkingHours((prev) => {
      // New day objects: mutating the previous ones also changed the shared defaultWorkingHours.
      const updatedHours: Record<string, { active: boolean; from: string; to: string }> = {};
      Object.keys(prev).forEach((dayId) => {
        updatedHours[dayId] = prev[dayId].active
          ? { ...prev[dayId], from: templateSettings.from, to: templateSettings.to }
          : { ...prev[dayId] };
      });
      setCampaign?.((p) => ({ ...(p as any), working_hours: updatedHours }));
      return updatedHours;
    });
  };

  const getSelectedTimezoneLabel = () => {
    const selected = timezones.find((tz) => tz.value === timezone);
    return selected ? selected.label : timezone;
  };

  const summary = describeWorkingHours(workingHours);

  return (
    <div className="mt-6 space-y-5 sm:mt-8 sm:space-y-6">
      {hoursProblem && (
        <InlineNotice tone="danger" role="alert">
          {hoursProblem}
        </InlineNotice>
      )}

      <SectionCard
        title="Time zone"
        description="Working hours below are read in this time zone."
      >
        <Label htmlFor="schedule-timezone" className="sr-only">
          Time zone
        </Label>
        <Select value={timezone} onValueChange={handleTimezoneChange}>
          <SelectTrigger id="schedule-timezone" className="h-11 w-full sm:h-9 md:max-w-xl">
            <SelectValue>{getSelectedTimezoneLabel()}</SelectValue>
          </SelectTrigger>
          <SelectContent className="max-h-60">
            {timezones.map((tz) => (
              <SelectItem key={tz.value} value={tz.value}>
                {tz.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SectionCard>

      <SectionCard
        title="Working hours"
        description="The campaign only sends on the days and between the hours you switch on."
        footer={
          summary && summary.length > 0 ? (
            <span data-testid="hours-summary">
              <span className="font-medium text-foreground">Active: </span>
              {summary.join(". ")}
            </span>
          ) : (
            <span data-testid="hours-summary">No day is switched on.</span>
          )
        }
      >
        <ul className="m-0 list-none space-y-2 p-0">
          {daysOfWeek.map((day) => {
            const daySchedule = workingHours[day.id] || defaultWorkingHours[day.id];
            const span = daySchedule.active ? windowSpan(daySchedule.from, daySchedule.to) : null;
            return (
              <li
                key={day.id}
                data-testid={`day-${day.id}`}
                className={cn("rounded-lg border p-3 transition-colors motion-reduce:transition-none sm:px-4", daySchedule.active ? "bg-card" : "bg-muted/40")}
              >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-3 lg:flex-nowrap">
                  <div className="flex w-full items-center justify-between gap-3 sm:w-40 sm:shrink-0 sm:justify-start">
                    <span className="grid size-11 place-items-center sm:size-auto">
                      <Switch checked={daySchedule.active} aria-label={day.label} onCheckedChange={(checked) => handleWorkingHoursChange(day.id, "active", checked)} />
                    </span>
                    <span className={cn("flex-1 text-sm font-medium sm:flex-none", !daySchedule.active && "text-muted-foreground")}>{day.label}</span>
                    {!daySchedule.active && <span className="text-xs text-muted-foreground sm:hidden">Not active</span>}
                  </div>

                  {daySchedule.active ? (
                    <>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <TimeSelect label={`${day.label} from`} value={daySchedule.from} onChange={(v) => handleWorkingHoursChange(day.id, "from", v)} />
                        <span className="text-xs text-muted-foreground">to</span>
                        <TimeSelect label={`${day.label} to`} value={daySchedule.to} onChange={(v) => handleWorkingHoursChange(day.id, "to", v)} />
                      </div>
                      <div aria-hidden className="relative hidden h-2 min-w-24 flex-1 rounded-full bg-muted lg:block">
                        {span && <span className="absolute inset-y-0 rounded-full bg-primary/70" style={{ left: `${span.left}%`, width: `${span.width}%` }} />}
                      </div>
                      <Button variant="ghost" size="sm" className="h-11 px-2 text-xs text-primary hover:text-primary sm:h-9" onClick={() => handleApplyToAllActiveDays(day.id)} aria-label={`Apply ${day.label}'s hours to all active days`} title="Apply these hours to all active days">
                        Apply to all
                      </Button>
                    </>
                  ) : (
                    <span className="hidden text-sm text-muted-foreground sm:inline">Not active</span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </SectionCard>
    </div>
  );
}

function TimeSelect({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="h-11 w-28 tabular-nums sm:h-9">
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-48">
        {timeOptions.map((time) => (
          <SelectItem key={time.value} value={time.value}>
            {time.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
