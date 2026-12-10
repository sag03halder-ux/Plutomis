"use client";

import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toneBorder, toneSurface } from "@/components/ds/tone";
import { cn } from "@/lib/utils";

/**
 * Shown when there is no paid seat: connecting stays off until there is one. Same offer and prices as before.
 * With named seats the same slot says what is missing instead (no seat, or the seat's limit): `title` and `message` replace the
 * words, `actionLabel` replaces the button, and `actionLabel={null}` shows no button (nothing a person without rights could press).
 */
export function SubscriptionBanner({
  isTrial,
  daysRemaining,
  onActivate,
  title,
  message,
  actionLabel,
}: {
  isTrial: boolean;
  daysRemaining: number | null;
  onActivate: () => void;
  title?: string;
  message?: string;
  actionLabel?: string | null;
}) {
  const heading = title ?? (isTrial ? "Your trial is running" : "Activate your subscription to get started");
  const button = actionLabel === undefined ? (isTrial ? "Activate subscription" : "Start free trial ($25/mo)") : actionLabel;
  return (
    <section aria-label="Subscription" className={cn("flex flex-col gap-4 rounded-lg border p-4 md:flex-row md:items-center md:justify-between md:p-5", toneSurface.info, toneBorder.info)}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-background/70">
          <Sparkles className="size-4" />
        </span>
        <div>
          <h2 className="text-base font-semibold">{heading}</h2>
          <p className="mt-0.5 text-sm opacity-90">
            {message ?? (
              <>
                Connect LinkedIn accounts and start automating your outreach with a paid seat.
                {isTrial ? ` You have ${daysRemaining} day${daysRemaining !== 1 ? "s" : ""} left in your trial.` : " Start your free trial today."}
              </>
            )}
          </p>
        </div>
      </div>
      {button && (
        <Button onClick={onActivate} className="shrink-0 self-start md:self-center">
          {button}
        </Button>
      )}
    </section>
  );
}
