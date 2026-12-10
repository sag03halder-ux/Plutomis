"use client";

import { useSearchParams } from "react-router-dom";
import { cn } from "@/lib/utils";
import { FOCUS_RING } from "../calendar-ui";
import { AvailabilityEditor } from "./AvailabilityEditor";
import { BookingPageSettings } from "./BookingPageSettings";
import { MeetingTypesEditor } from "./MeetingTypesEditor";
import { UsesProfileCard } from "@/components/setup-kit";

const SECTIONS = [
  { value: "availability", label: "Availability" },
  { value: "types", label: "Meeting types" },
  { value: "page", label: "Booking page" },
] as const;

type Section = (typeof SECTIONS)[number]["value"];

/** The booking settings: weekly hours and days off, the kinds of meeting people can book, and the public booking page. */
export function BookingSettings() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("section");
  const section: Section = SECTIONS.some((s) => s.value === raw) ? (raw as Section) : "availability";
  const go = (s: Section) =>
    setParams((cur) => {
      const next = new URLSearchParams(cur);
      next.set("tab", "settings");
      if (s === "availability") next.delete("section");
      else next.set("section", s);
      return next;
    }, { replace: true });

  return (
    <div className="space-y-5">
      <UsesProfileCard consumer="booking_bot" />
      <nav role="tablist" aria-label="Booking settings" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {SECTIONS.map((s) => (
          <button
            key={s.value}
            role="tab"
            aria-selected={section === s.value}
            onClick={() => go(s.value)}
            className={cn("shrink-0 rounded-full border px-3 py-1 text-sm transition-colors", FOCUS_RING, section === s.value ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:bg-muted hover:text-foreground")}
          >
            {s.label}
          </button>
        ))}
      </nav>
      {section === "availability" && <AvailabilityEditor />}
      {section === "types" && <MeetingTypesEditor />}
      {section === "page" && <BookingPageSettings />}
    </div>
  );
}
