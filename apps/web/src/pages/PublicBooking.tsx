"use client";

/**
 * The public booking pages. No login, no app shell, no cookies are sent. Three entries:
 *   /book/<slug>        a host's page: choose a meeting type, pick a time, give name and email.
 *   /book/bkl_...  and  /b/<token>   a lead-bound link: the host already knows who this is; one meeting type.
 *   /m/<token>          the visitor's own page to move or cancel a booked meeting.
 * Every unknown, switched off, expired or used up link shows the same "This link is not valid" screen.
 * The look of all of it lives in components/booking-public; this file only connects the pages to the API.
 */

import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { BookingPageHero } from "@/components/booking-public/BookingPageHero";
import { BookingCard, BookingPageView, type FlowBackend } from "@/components/booking-public/BookingPageView";
import { ManagePanel } from "@/components/booking-public/ManagePanel";
import { PublicBookingFlow, type FlowMeetingType, type SubmitPayload } from "@/components/booking-public/PublicBookingFlow";
import { InvalidLink, LoadFailed, PublicLoading, PublicShell } from "@/components/booking-public/PublicShell";
import type { RangeResult } from "@/components/booking-public/TimeChooser";
import { publicBookingApi, PublicApiError, type PublicMeetingType, type PublicPage } from "@/lib/api/booking-public-api";
import { API_URL } from "@/lib/auth-api";
import { browserTimeZone } from "@/lib/calendar-time";
import { isLinkToken } from "@/lib/public-booking";
import { useState } from "react";

export default function PublicBookingPage({ mode }: { mode: "book" | "link" | "manage" }) {
  const { ref = "" } = useParams();
  if (mode === "manage") return <ManagePanel token={ref} />;
  if (mode === "link" || isLinkToken(ref)) return <LinkBooking token={ref} />;
  return <PageBooking slug={ref} />;
}

// ---------------------------------------------------------------------------------------------------------------------
// A host's page

function PageBooking({ slug }: { slug: string }) {
  const q = useQuery({ queryKey: ["public-page", slug], retry: false, staleTime: 30_000, queryFn: ({ signal }) => publicBookingApi.page(slug, signal) });

  if (q.isPending) return <PublicLoading label="Loading the booking page" />;
  if (q.isError) {
    if (q.error instanceof PublicApiError && q.error.notFound) return <InvalidLink />;
    return <LoadFailed title="Booking page" what="this page" onRetry={() => void q.refetch()} />;
  }

  const { page, meeting_types: types } = q.data;
  const backendFor = (t: PublicMeetingType): FlowBackend => ({
    scope: `page:${slug}:${t.key}`,
    loadRange: async (range, tz): Promise<RangeResult> => {
      const r = await publicBookingApi.pageSlots(slug, { meeting_type: t.key, ...range, attendee_timezone: tz });
      return { slots: r.slots, degraded: r.provider_degraded, linkOnlyUrl: r.link_only_url, hostTimeZone: r.host_timezone ?? null };
    },
    submit: async (p: SubmitPayload) =>
      (
        await publicBookingApi.pageBook(slug, {
          meeting_type: t.key,
          slot_token: p.slot.slot_token,
          starts_at: p.slot.starts_at,
          attendee_name: p.name,
          attendee_email: p.email,
          attendee_timezone: p.tz,
          notes: p.notes || undefined,
          answers: Object.keys(p.answers).length ? p.answers : undefined,
          idempotency_key: p.idempotencyKey,
          website: p.honeypot || undefined,
        })
      ).booking,
  });

  return (
    <PublicShell accent={page.accent} title={page.title ?? `Book ${page.host_name}`}>
      <BookingPageView page={page} meetingTypes={types} apiBase={API_URL} backendFor={backendFor} />
    </PublicShell>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// A lead-bound link

/** A link has no profile of its own: the page shows the host's name over a generated cover. */
const linkPage = (host: string): PublicPage["page"] => ({ title: null, intro: null, accent: "primary", host_name: host, headline: null, about: null, cover_preset: null, photo_url: null, cover_url: null, logo_url: null, links: [] });

function LinkBooking({ token }: { token: string }) {
  const q = useQuery({
    queryKey: ["public-link", token],
    retry: false,
    staleTime: 60_000,
    queryFn: ({ signal }) => publicBookingApi.resolveLink(token, { attendee_timezone: browserTimeZone() }, signal),
  });
  const [done, setDone] = useState(false);

  if (q.isPending) return <PublicLoading label="Loading your booking link" />;
  if (q.isError) {
    if (q.error instanceof PublicApiError && q.error.notFound) return <InvalidLink />;
    return <LoadFailed title="Booking link" what="this link" onRetry={() => void q.refetch()} />;
  }

  const info = q.data;
  const host = info.host.display_name;
  const mt: FlowMeetingType = { name: info.meeting_type.name, description: info.meeting_type.description, duration_min: info.meeting_type.duration_min, location_kind: info.meeting_type.location_kind, questions: info.meeting_type.questions };
  const page = linkPage(host);

  const loadRange = async (range: { from: string; to: string }, tz: string): Promise<RangeResult> => {
    const r = await publicBookingApi.resolveLink(token, { ...range, attendee_timezone: tz });
    return { slots: r.slots, degraded: r.provider_degraded, linkOnlyUrl: r.mode === "link_only" ? r.link_only_url : null };
  };
  const submit = async (p: SubmitPayload) =>
    (
      await publicBookingApi.linkBook({
        token,
        slot_token: p.slot.slot_token,
        starts_at: p.slot.starts_at,
        attendee_name: p.name,
        attendee_email: p.email || undefined,
        attendee_timezone: p.tz,
        notes: p.notes || undefined,
        answers: Object.keys(p.answers).length ? p.answers : undefined,
      })
    ).booking;

  return (
    <PublicShell title={`${mt.name} with ${host}`}>
      <BookingCard>
        {!done && <BookingPageHero page={page} apiBase={API_URL} variant="slim" />}
        <PublicBookingFlow
          hostName={host}
          meetingType={mt}
          scope={`link:${token.slice(0, 12)}`}
          emailOptional={info.attendee_prefill.has_email}
          prefillName={info.attendee_prefill.name}
          loadRange={loadRange}
          submit={submit}
          externalUrl={info.mode === "link_only" ? info.link_only_url : null}
          onPhase={(p) => setDone(p === "done")}
          doneHero={<BookingPageHero page={page} apiBase={API_URL} variant="done" />}
        />
      </BookingCard>
    </PublicShell>
  );
}
