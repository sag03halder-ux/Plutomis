import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { bookingApi, bookingErrorMessage, isConflict, type Booking, type BookingListParams, type CreateBookingBody, type MeetingType, type Schedule } from "@/lib/api/booking-api";
import { browserTimeZone, canonicalZone, isValidTimeZone } from "@/lib/calendar-time";
import { queryKeys } from "@/lib/query";

const TZ_KEY = "gp.calendar.timezone";

/** The zone the calendar page shows times in: remembered per browser, defaults to the browser's own zone. */
export function useViewerTimeZone(): [string, (tz: string) => void] {
  const [tz, setTz] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(TZ_KEY);
      if (saved && isValidTimeZone(saved)) return saved;
    } catch {
      /* private mode */
    }
    return browserTimeZone();
  });
  const set = useCallback((next: string) => {
    const z = canonicalZone(next);
    if (!isValidTimeZone(z)) return;
    setTz(z);
    try {
      localStorage.setItem(TZ_KEY, z);
    } catch {
      /* the choice just is not remembered */
    }
  }, []);
  return [tz, set];
}

export function useBookingWindow(p: { from: string; to: string; host_user_id?: string; meeting_type_id?: string; lead_id?: string }) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.booking.window(workspaceId, p),
    queryFn: ({ signal }) => bookingApi.listWindow(p, signal),
    enabled: !!workspaceId,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/** Busy blocks of the host's Google Calendar. `data === null` means the server has no such endpoint: the page shows bookings only. */
export function useExternalBusy(from: string, to: string, enabled: boolean, hostUserId?: string) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: [...queryKeys.booking.external(workspaceId, from, to), hostUserId ?? null],
    queryFn: ({ signal }) => bookingApi.externalBusy(from, to, hostUserId, signal),
    enabled: !!workspaceId && enabled,
    retry: false,
    staleTime: 60_000,
  });
}

export function useBookingList(params: BookingListParams, opts: { enabled?: boolean } = {}) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.booking.list(workspaceId, params),
    queryFn: ({ signal }) => bookingApi.listBookings(params, signal),
    enabled: !!workspaceId && (opts.enabled ?? true),
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export function useBookingDetail(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.booking.detail(workspaceId, id ?? ""),
    queryFn: ({ signal }) => bookingApi.getBooking(id as string, signal),
    enabled: !!workspaceId && !!id,
    retry: false,
  });
}

export function useMeetingTypes() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.booking.meetingTypes(workspaceId),
    queryFn: async ({ signal }) => (await bookingApi.listMeetingTypes({}, signal)).meeting_types,
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

export function useSchedules() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.booking.schedules(workspaceId),
    queryFn: async ({ signal }) => (await bookingApi.listSchedules({}, signal)).schedules,
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

/** Each host's own time zone: from their default schedule, else the first one. Hosts without a schedule are absent. */
export function useHostZones(): Map<string, string> {
  const { data } = useSchedules();
  return useMemo(() => {
    const map = new Map<string, string>();
    for (const s of data ?? []) if (s.is_default || !map.has(s.user_id)) map.set(s.user_id, s.timezone);
    return map;
  }, [data]);
}

export function useHostPage(userId?: string) {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  return useQuery({
    queryKey: queryKeys.booking.page(workspaceId, userId ?? user?.id ?? null),
    queryFn: ({ signal }) => bookingApi.getPage(userId ? { user_id: userId } : {}, signal),
    enabled: !!workspaceId,
    retry: false,
  });
}

/** After any change to a booking, schedule or type: refetch what is on screen. */
export function useInvalidateBooking() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: queryKeys.booking.all(workspaceId) }), [qc, workspaceId]);
}

type Done = (b: Booking) => void;

function useBookingMutation<V>(fn: (v: V) => Promise<{ booking: Booking }>, success: string, onDone?: Done) {
  const invalidate = useInvalidateBooking();
  return useMutation({
    mutationFn: fn,
    onSuccess: (res) => {
      toast.success(success);
      void invalidate();
      onDone?.(res.booking);
    },
    onError: (e: Error) => {
      // a stale or taken answer means the screen shows old data: reload it, the dialog stays open with the message
      if (isConflict(e)) void invalidate();
      toast.error(bookingErrorMessage(e));
    },
  });
}

export const useRescheduleBooking = (onDone?: Done) =>
  useBookingMutation((v: { id: string; starts_at: string; offered_slot_token?: string; notify_attendee: boolean; version?: number }) => {
    const { id, ...body } = v;
    return bookingApi.rescheduleBooking(id, body);
  }, "Meeting moved", onDone);

export const useCancelBooking = (onDone?: Done) =>
  useBookingMutation((v: { id: string; reason?: string; notify_attendee: boolean; version?: number }) => {
    const { id, ...body } = v;
    return bookingApi.cancelBooking(id, body);
  }, "Meeting cancelled", onDone);

export const useRecordOutcome = (onDone?: Done) =>
  useBookingMutation((v: { id: string; outcome: "held" | "no_show" | "rescheduled"; notes?: string }) => {
    const { id, ...body } = v;
    return bookingApi.recordOutcome(id, body);
  }, "Outcome saved", onDone);

export function useCreateBooking(onDone?: Done) {
  const invalidate = useInvalidateBooking();
  return useMutation({
    mutationFn: (v: { body: CreateBookingBody; key: string }) => bookingApi.createBooking(v.body, v.key),
    onSuccess: (res) => {
      toast.success(res.booking.status === "needs_attention" ? "Meeting saved, but it needs attention" : "Meeting booked");
      void invalidate();
      onDone?.(res.booking);
    },
    onError: (e: Error) => {
      if (isConflict(e)) void invalidate();
      toast.error(bookingErrorMessage(e));
    },
  });
}

export type { MeetingType, Schedule };
