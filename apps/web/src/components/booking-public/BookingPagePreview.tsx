"use client";

import type { PublicMeetingType, PublicPage } from "@/lib/api/booking-public-api";
import { accentStyle } from "@/lib/booking-accent";
import { API_URL } from "@/lib/auth-api";
import { cn } from "@/lib/utils";
import { BookingPageView } from "./BookingPageView";
import { LayoutProvider, useContainerLayout, type PageLayout } from "./layout";
import { BookingStyles } from "./parts";

export { BookingPageView, BookingCard } from "./BookingPageView";
export { BookingPageHero } from "./BookingPageHero";
export { MeetingTypeCards } from "./MeetingTypeCards";
export { TimeChooser } from "./TimeChooser";
export { MeetingCard } from "./MeetingCard";
export { Confirmation } from "./Confirmation";
export { HostAvatar, HostCover, GeneratedCover, LogoChip } from "./HostMedia";

export interface BookingPagePreviewProps {
  page: PublicPage["page"];
  meetingTypes: PublicMeetingType[];
  /** prefix for relative image urls (default: the API base) */
  apiBase?: string;
  /** lay the page out as a phone or as a desktop, whatever the size of the box; leave out to follow the box */
  device?: "phone" | "desktop";
}

/**
 * The full public page for the host's settings screen: no network calls, made-up open times, the booking button off, and a
 * small "Preview" ribbon. It is laid out from the width of its own box (or the `device` given), never from the browser window.
 */
export function BookingPagePreview({ page, meetingTypes, apiBase = API_URL, device }: BookingPagePreviewProps) {
  const forced: PageLayout | undefined = device === "phone" ? "phone" : device === "desktop" ? "desktop" : undefined;
  const { ref, layout } = useContainerLayout<HTMLDivElement>(forced);
  const phone = layout === "phone";
  return (
    <div
      ref={ref}
      style={accentStyle(page.accent)}
      className={cn("relative flex min-h-full flex-col bg-muted/50 text-foreground dark:bg-background", phone ? "" : layout === "tablet" ? "p-5" : "p-6")}
      data-testid="booking-preview"
      data-layout={layout}
    >
      <BookingStyles />
      <LayoutProvider value={layout}>
        <span className="pointer-events-none absolute right-3 top-3 z-30 rounded-full bg-foreground/85 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-background shadow-sm backdrop-blur">Preview</span>
        <div className={cn("mx-auto flex w-full flex-1 flex-col", layout === "desktop" ? "max-w-[1040px]" : layout === "tablet" ? "max-w-[760px]" : "")}>
          <BookingPageView page={page} meetingTypes={meetingTypes} apiBase={apiBase} preview />
        </div>
      </LayoutProvider>
    </div>
  );
}
