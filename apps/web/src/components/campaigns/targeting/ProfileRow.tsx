import type { ReactNode } from "react";
import { PictureOrFallback } from "@/components/ds/PictureOrFallback";
import { Checkbox } from "@/components/ui/checkbox";
import { degreeLabel, initialsFor } from "./targeting-model";
import { cn } from "@/lib/utils";

export interface ProfileLike {
  name?: string;
  headline?: string;
  location?: string;
  profile_picture_url?: string;
  current_company?: string;
  occupation?: string;
  network_distance?: string;
  shared_connections_count?: number;
  premium?: boolean;
}

/**
 * One search result: checkbox, picture, name, headline, company and location, the connection degree. The whole row is the
 * checkbox's label, so a click anywhere on it ticks it, a keyboard user tabs to the real checkbox, and a screen reader hears
 * "Select <name>".
 */
export function ProfileRow({
  profile,
  checked,
  onToggle,
  id,
  disabled,
  extra,
}: {
  profile: ProfileLike;
  checked: boolean;
  onToggle: () => void;
  id: string;
  disabled?: boolean;
  extra?: ReactNode;
}) {
  const name = profile.name || "Unknown";
  const degree = degreeLabel(profile.network_distance);
  const company = profile.current_company;
  const meta = [company, profile.location].filter(Boolean).join(" · ");
  return (
    <li>
      <label
        htmlFor={id}
        className={cn(
          "flex min-h-14 cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 transition-colors max-sm:min-h-16",
          "hover:bg-accent/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
          checked && "bg-primary/5",
          disabled && "cursor-not-allowed opacity-60",
        )}
      >
        <Checkbox id={id} checked={checked} onCheckedChange={() => onToggle()} disabled={disabled} aria-label={`Select ${name}`} className="mt-3" />
        <PictureOrFallback
          src={profile.profile_picture_url}
          className="size-10 shrink-0 rounded-full object-cover"
          fallback={
            <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground">
              {initialsFor(name)}
            </span>
          }
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-medium">{name}</span>
            {degree && <span className="shrink-0 rounded border px-1 text-[11px] font-medium text-muted-foreground">{degree}</span>}
            {profile.premium && <span className="shrink-0 rounded bg-warning-bg px-1 text-[11px] font-medium text-warning-fg">Premium</span>}
          </span>
          {profile.headline && <span className="block truncate text-xs text-muted-foreground">{profile.headline}</span>}
          {meta && <span className="block truncate text-xs text-muted-foreground">{meta}</span>}
          {(profile.shared_connections_count ?? 0) > 0 && (
            <span className="block text-xs text-muted-foreground">
              {profile.shared_connections_count} shared {profile.shared_connections_count === 1 ? "connection" : "connections"}
            </span>
          )}
        </span>
        {extra}
      </label>
    </li>
  );
}
