import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  disconnectCalendarConnection,
  listCalendarConnections,
  listConnectionCalendars,
  startGoogleConnect,
  testCalendarConnection,
  updateCalendarSelection,
  type CalendarItem,
} from "@/lib/api/calendar-api";
import { queryKeys } from "@/lib/query";

export function useCalendarConnections() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.calendar.connections(workspaceId),
    queryFn: ({ signal }) => listCalendarConnections(signal),
    enabled: !!workspaceId,
    // a 503 "not enabled" answer will not change by retrying
    retry: false,
    // the first sync after connecting takes a few seconds: look again until it has run
    refetchInterval: (q) => (q.state.data?.some((c) => c.sync_status === "pending" || c.sync_status === "syncing") ? 5000 : false),
  });
}

export function useConnectionCalendars(connectionId: string, enabled = true) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.calendar.calendars(workspaceId, connectionId),
    queryFn: ({ signal }) => listConnectionCalendars(connectionId, signal),
    enabled: !!workspaceId && enabled,
    refetchInterval: (q) => (q.state.data?.some((c) => c.selected_for_availability && (c.sync_status === "pending" || c.sync_status === "syncing")) ? 5000 : false),
  });
}

/** Sends the browser to Google's consent screen. */
export function useConnectGoogle() {
  return useMutation({
    mutationFn: () => startGoogleConnect(),
    onSuccess: (url) => {
      window.location.assign(url);
    },
    onError: (e: Error) => toast.error(e.message || "Could not start the connection"),
  });
}

export function useDisconnectCalendar() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => disconnectCalendarConnection(id),
    onSuccess: (result) => {
      if (result.google_revoked) toast.success("Calendar disconnected");
      else
        toast.warning("Disconnected here, but Google did not confirm the revoke. Remove Plutomis Calendar at myaccount.google.com/permissions to be sure.", { duration: 12000 });
      qc.invalidateQueries({ queryKey: queryKeys.calendar.all(workspaceId) });
    },
    onError: (e: Error) => toast.error(e.message || "Could not disconnect"),
  });
}

export function useTestCalendarConnection() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => testCalendarConnection(id),
    onSuccess: (result) => {
      // a revoked grant is noticed by the test: show the new state
      if (result.needs_reconnect) qc.invalidateQueries({ queryKey: queryKeys.calendar.connections(workspaceId) });
    },
    onError: (e: Error) => toast.error(e.message || "The test could not run"),
  });
}

export function useUpdateCalendarSelection(connectionId: string) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const key = queryKeys.calendar.calendars(workspaceId, connectionId);
  return useMutation({
    mutationFn: (v: { id: string; patch: { selected_for_availability?: boolean; selected_for_booking?: boolean; show_titles?: boolean } }) => updateCalendarSelection(v.id, v.patch),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<CalendarItem[]>(key);
      qc.setQueryData<CalendarItem[]>(key, (list) => list?.map((c) => (c.id === v.id ? { ...c, ...v.patch } : c)));
      return { previous };
    },
    onError: (e: Error, _v, ctx) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      toast.error(e.message || "Could not save that change");
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}
