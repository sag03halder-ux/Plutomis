"use client";

import { useState } from "react";
import type { PublicMeetingType, PublicPage, PublicBooking } from "@/lib/api/booking-public-api";
import { safeLinks } from "@/lib/booking-public-media";
import { API_URL } from "@/lib/auth-api";
import { BookingPageHero } from "./BookingPageHero";
import { PublicBookingFlow, type FlowMeetingType, type FlowPhase, type SubmitPayload } from "./PublicBookingFlow";
import { MeetingTypeCards } from "./MeetingTypeCards";
import { usePageLayout } from "./layout";
import type { RangeResult } from "./TimeChooser";
import { cn } from "@/lib/utils";


/** What the page needs to talk to the API for one meeting type. The settings preview passes none and gets sample times instead. */
export interface FlowBackend {
  scope: string;
  loadRange: (range: { from: string; to: string }, tz: string) => Promise<RangeResult>;
  submit: (p: SubmitPayload) => Promise<PublicBooking>;
  emailOptional?: boolean;
  prefillName?: string | null;
}

export interface BookingPageViewProps {
  page: PublicPage["page"];
  meetingTypes: PublicMeetingType[];
  apiBase?: string;
  /** live page: how to load times and book a given type. Leave out for the preview. */
  backendFor?: (type: PublicMeetingType) => FlowBackend;
  preview?: boolean;
}

/** The surface every public booking screen sits on: one rounded card on the page background, edge to edge on a phone. */
export function BookingCard({ children, className }: { children: React.ReactNode; className?: string }) {
  const layout = usePageLayout();
  return (
    <div className={cn("flex flex-1 flex-col overflow-clip bg-card text-card-foreground", layout === "phone" ? "" : "rounded-[24px] border shadow-[0_1px_2px_rgb(0_0_0/0.04),0_24px_60px_-30px_rgb(0_0_0/0.25)]", className)} data-testid="booking-card">
      {children}
    </div>
  );
}

/**
 * The whole page: hero, then either the meeting type cards or the chooser flow. The live page and the host's settings preview
 * both render this, so what the host sees is what visitors get.
 */
export function BookingPageView({ page, meetingTypes, apiBase = API_URL, backendFor, preview }: BookingPageViewProps) {
  const [typeKey, setTypeKey] = useState<string | null>(null);
  const [back, setBack] = useState(false);
  const [phase, setPhase] = useState<FlowPhase>("pick");
  const chosen = meetingTypes.length === 1 ? meetingTypes[0] : meetingTypes.find((t) => t.key === typeKey) ?? null;
  const links = safeLinks(page.links);
  const layout = usePageLayout();
  const hero = (variant: "full" | "slim" | "done") => <BookingPageHero page={page} apiBase={apiBase} variant={variant} />;

  if (meetingTypes.length === 0) {
    return (
      <BookingCard>
        {hero("full")}
        <div className="px-5 pb-10 pt-6 sm:px-8">
          <p className="rounded-2xl border border-dashed p-6 text-sm text-muted-foreground">No times are open right now. Please contact {page.host_name} directly to arrange a meeting.</p>
        </div>
      </BookingCard>
    );
  }

  if (!chosen) {
    return (
      <BookingCard>
        {hero("full")}
        <MeetingTypeCards types={meetingTypes} title={page.title} intro={page.intro} onChoose={setTypeKey} focusHeading={back} />
      </BookingCard>
    );
  }

  const mt: FlowMeetingType = { name: chosen.name, description: chosen.description, duration_min: chosen.duration_min, location_kind: chosen.location_kind, questions: chosen.questions };
  const be = backendFor?.(chosen);
  const loadRange = be?.loadRange ?? (async () => ({ slots: [], degraded: false, linkOnlyUrl: null }));
  const submit = be?.submit ?? (async () => { throw new Error("preview"); });

  return (
    <BookingCard>
      {phase !== "done" && hero(phase === "details" && layout === "phone" ? "slim" : "full")}
      <PublicBookingFlow
        key={chosen.key}
        hostName={page.host_name}
        meetingType={mt}
        scope={be?.scope ?? `preview:${chosen.key}`}
        emailOptional={be?.emailOptional}
        prefillName={be?.prefillName}
        loadRange={loadRange}
        submit={submit}
        hostLinks={links}
        externalUrl={chosen.link_only_url}
        preview={preview || !be}
        onPhase={setPhase}
        doneHero={hero("done")}
        onBack={meetingTypes.length > 1 ? () => { setBack(true); setTypeKey(null); setPhase("pick"); } : undefined}
      />
    </BookingCard>
  );
}
