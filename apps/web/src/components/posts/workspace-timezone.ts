/**
 * The workspace's time zone for posts: the one saved in Content > Settings (content automation schedule, for example Europe/Berlin). The
 * schedule dialogs start from it instead of UTC. When it cannot be read (no settings yet, an error) the dialogs keep their old default.
 */

import { useQuery } from "@tanstack/react-query";
import { getContentAutomation } from "@/lib/api/content-automation-api";

export function isTimeZone(zone: string | null | undefined): zone is string {
  if (!zone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The saved workspace time zone, or null while loading, when none is saved, or when it cannot be read. */
export function useWorkspaceTimezone(workspaceId: string | null | undefined): string | null {
  const { data } = useQuery({
    queryKey: ["content-automation", workspaceId, "timezone"],
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const state = await getContentAutomation(workspaceId!);
      const zone = state?.settings?.schedule?.timezone ?? null;
      return isTimeZone(zone) ? zone : null;
    },
  });
  return data ?? null;
}

/**
 * Compose lists fixed offsets ("UTC+01:00"), not zone names. The offset a zone has on `at` (Europe/Berlin is UTC+01:00 in winter and
 * UTC+02:00 in summer), in that format, or null for an invalid zone.
 */
export function utcOffsetLabel(zone: string, at: Date = new Date()): string | null {
  if (!isTimeZone(zone)) return null;
  const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value;
  if (!part) return null;
  if (part === "GMT") return "UTC+00:00";
  const m = /^GMT([+-])(\d{1,2})(?::(\d{2}))?$/.exec(part);
  if (!m) return null;
  return `UTC${m[1]}${m[2].padStart(2, "0")}:${m[3] ?? "00"}`;
}

/** Compose's default zone: the workspace zone's offset when Compose lists it, else `fallback` (Compose's old default). */
export function composeTimezoneDefault(
  zone: string | null,
  listed: { value: string }[],
  fallback: string,
  at: Date = new Date(),
): string {
  const offset = zone ? utcOffsetLabel(zone, at) : null;
  return offset && listed.some((t) => t.value === offset) ? offset : fallback;
}

/**
 * The approve dialog lists zone names. Its zone list with the workspace zone added when it is missing (Europe/Berlin is not one of the
 * eight), labelled by its city.
 */
export function withZone<T extends { value: string; label: string }>(list: T[], zone: string | null): { value: string; label: string }[] {
  if (!zone || list.some((t) => t.value === zone)) return list;
  const city = zone.split("/").pop()!.replace(/_/g, " ");
  return [...list, { value: zone, label: `${city} (${zone})` }];
}
