import { useState, useEffect } from "react";
import { fetchMe } from "@/lib/me-cache";


interface SubscriptionData {
  subscription_status: string | null;
  subscription_expires: string | null;
  active_seats: number;
  price_per_seat: string;
}

interface UseSubscriptionReturn {
  hasActiveSeat: boolean;
  isLoading: boolean;
  activeSeats: number;
  subscriptionStatus: string | null;
  subscriptionExpires: string | null;
  error: string | null;
}

export function useSubscription(): UseSubscriptionReturn {
  const [data, setData] = useState<SubscriptionData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fetchSubscription = async () => {
      try {
        const json = await fetchMe();
        if (json.success && json.data) {
          setData(json.data);
        } else {
          setError(json.error?.message || "Failed to load subscription");
        }
      } catch (err: any) {
        setError(err.message || "Network error");
      } finally {
        setIsLoading(false);
      }
    };

    fetchSubscription();
  }, []);

  const activeSeats = data?.active_seats ?? 0;
  const subscriptionStatus = data?.subscription_status ?? null;
  const subscriptionExpires = data?.subscription_expires ?? null;

  const daysRemaining = subscriptionExpires
    ? Math.ceil((new Date(subscriptionExpires).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
    : null;
  const isCanceled = subscriptionStatus === "canceled";
  const hasAccessUntilExpiration = isCanceled && daysRemaining !== null && daysRemaining > 0 && activeSeats > 0;
  const hasActiveSeat = activeSeats > 0 || hasAccessUntilExpiration;

  return {
    hasActiveSeat,
    isLoading,
    activeSeats,
    subscriptionStatus,
    subscriptionExpires,
    error,
  };
}
