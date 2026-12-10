"use client";

/** Under the Follow-up step: one row per channel with what is written in it, so nobody has to open the modal to find out. */
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Mail, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { oneLine, plural, writtenMessages } from "./flow-model";
import { stepsNeedingGoal } from "@/lib/follow-up-goal";

/** "2 steps need a goal": AI written steps that have none (the goal is required; older ones keep sending until edited). */
function NeedGoal({ steps }: { steps: { mode?: string | null; ai_goal?: string | null }[] }) {
  const n = stepsNeedingGoal(steps).length;
  if (n === 0) return null;
  return (
    <p className="mt-1 text-warning-fg" data-testid="need-goal">
      {n === 1 ? "1 step needs a goal" : `${n} steps need a goal`}. Open Configure to add {n === 1 ? "it" : "them"}.
    </p>
  );
}

function Channel({ icon, title, subtitle, controls, children, testId }: { icon: ReactNode; title: string; subtitle: string; controls: ReactNode; children: ReactNode; testId: string }) {
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col gap-3 rounded-lg border bg-background p-3 sm:p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">{icon}</span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium leading-5">{title}</p>
          <p className="text-xs text-muted-foreground">{subtitle}</p>
        </div>
      </div>
      <div className="min-h-10 text-sm">{children}</div>
      <div className="mt-auto flex items-center justify-between gap-2">{controls}</div>
    </div>
  );
}

export function FollowUpChannels({
  linkedInMessages,
  emailMessages,
  emailEnabled,
  emailAccountLabel,
  onConfigureLinkedIn,
  onConfigureEmail,
  onToggleEmail,
}: {
  linkedInMessages: { message?: string; mode?: string | null; ai_goal?: string | null }[];
  emailMessages: { message?: string; mode?: string | null; ai_goal?: string | null }[];
  emailEnabled: boolean;
  /** The address the email follow-ups send from, or null when none is chosen. */
  emailAccountLabel: string | null;
  onConfigureLinkedIn: () => void;
  onConfigureEmail: () => void;
  onToggleEmail: (checked: boolean) => void;
}) {
  const li = writtenMessages(linkedInMessages);
  const em = writtenMessages(emailMessages);
  return (
    <div className="mt-4 grid gap-3 md:grid-cols-2">
      <Channel
        testId="channel-linkedin"
        icon={<MessageSquare className="size-4" />}
        title="LinkedIn Follow-up"
        subtitle="Sent as LinkedIn messages"
        controls={
          <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={onConfigureLinkedIn} aria-label="Configure LinkedIn follow-up messages">
            Configure
          </Button>
        }
      >
        {li.length > 0 ? (
          <div className="space-y-1">
            <p className="font-medium">{plural(li.length, "message")} written</p>
            <p className="line-clamp-2 text-muted-foreground">{oneLine(li[0].message ?? "")}</p>
            <NeedGoal steps={linkedInMessages} />
          </div>
        ) : (
          <p className="text-warning-fg">No message written yet. Leads who connect will get nothing from this channel.</p>
        )}
      </Channel>

      <Channel
        testId="channel-email"
        icon={<Mail className="size-4" />}
        title="Email Follow-up"
        subtitle="Sent as emails from a connected address"
        controls={
          <>
            {emailEnabled ? (
              <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={onConfigureEmail} aria-label="Configure email follow-up messages">
                Configure
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">Off</span>
            )}
            <Switch checked={emailEnabled} onCheckedChange={onToggleEmail} aria-label="Send email follow-ups" className={cn("shrink-0")} />
          </>
        }
      >
        {!emailEnabled ? (
          <p className="text-muted-foreground">Turn this on to also follow up by email.</p>
        ) : (
          <div className="space-y-1">
            <p className="font-medium">{em.length > 0 ? `${plural(em.length, "email")} written` : "No email written yet"}</p>
            <NeedGoal steps={emailMessages} />
            {emailAccountLabel ? (
              <p className="truncate text-muted-foreground">Sends from {emailAccountLabel}</p>
            ) : (
              <p className="text-warning-fg">
                No sending account chosen. Pick one in Configure, or{" "}
                <Link to="/accounts?tab=email" className="font-medium underline underline-offset-2">
                  connect an email account
                </Link>
                .
              </p>
            )}
          </div>
        )}
      </Channel>
    </div>
  );
}
