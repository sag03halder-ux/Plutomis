import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import {
  isNotificationRead,
  listNotifications,
  markNotificationsRead,
  type NotificationsResponse,
} from "@/lib/api/notifications-api";
import { queryKeys } from "@/lib/query";
import { useRealtimeConnected } from "@/components/realtime/RealtimeProvider";

// With the realtime stream open the bell refetches on notification.created; the poll is only a safety net.
const POLL_MS = 60_000;
const POLL_MS_STREAMING = 300_000;

export function useNotifications() {
  const { isSignedIn, user } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useQueryClient();
  const streaming = useRealtimeConnected();
  const key = queryKeys.notifications.list(userId);

  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => listNotifications(20, signal),
    enabled: isSignedIn && !!userId,
    refetchInterval: streaming ? POLL_MS_STREAMING : POLL_MS,
  });

  // Mark read: update the list right away, roll back if the request fails.
  const markRead = useMutation({
    mutationFn: markNotificationsRead,
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<NotificationsResponse>(key);
      if (previous) {
        const ids = "notification_ids" in input ? new Set(input.notification_ids) : null;
        let newlyRead = 0;
        const notifications = previous.notifications.map((n) => {
          if ((ids === null || ids.has(n.id)) && !isNotificationRead(n)) {
            newlyRead += 1;
            return { ...n, read: true };
          }
          return n;
        });
        queryClient.setQueryData<NotificationsResponse>(key, {
          ...previous,
          notifications,
          unread_count: ids === null ? 0 : Math.max(0, previous.unread_count - newlyRead),
        });
      }
      return { previous };
    },
    onError: (_err, _input, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(key, ctx.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  return {
    notifications: query.data?.notifications ?? [],
    unreadCount: query.data?.unread_count ?? 0,
    isLoading: query.isLoading,
    isError: query.isError,
    markOne: (id: string) => markRead.mutate({ notification_ids: [id] }),
    markAll: () => markRead.mutate({ mark_all_read: true }),
    markAllPending: markRead.isPending,
  };
}
