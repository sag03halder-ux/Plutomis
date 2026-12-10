import type { ReactNode } from "react";
import { AlertCircleIcon, AlertTriangleIcon, CheckCircle2Icon, InfoIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toneBorder, toneSurface, type Tone } from "@/components/ds/tone";
import { cn } from "@/lib/utils";

const ICON = { danger: AlertCircleIcon, warning: AlertTriangleIcon, info: InfoIcon, success: CheckCircle2Icon, neutral: InfoIcon } as const;

/**
 * A message in the flow of the page: a failed search, a missing Sales Navigator subscription, a sync error, a hint. Icon plus
 * words (colour never carries the meaning alone), an optional action and a dismiss. Errors announce themselves
 * (`role="alert"`); everything else is a polite status.
 */
export function InlineNotice({
  tone = "info",
  title,
  children,
  action,
  onDismiss,
  className,
  multiline = false,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  className?: string;
  /** Keep line breaks in the message (server errors can carry a "Details:" list). */
  multiline?: boolean;
}) {
  const Icon = ICON[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn("flex items-start gap-3 rounded-lg border p-3 text-sm", toneBorder[tone], toneSurface[tone], className)}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium">{title}</p>}
        {children && <div className={cn(title && "mt-0.5", "break-words opacity-90", multiline && "whitespace-pre-line")}>{children}</div>}
        {action && <div className="mt-2 flex flex-wrap items-center gap-2">{action}</div>}
      </div>
      {onDismiss && (
        <Button type="button" variant="ghost" size="icon" className="-my-1 -mr-1 size-8 shrink-0 hover:bg-foreground/10" onClick={onDismiss} aria-label="Dismiss message">
          <XIcon aria-hidden className="size-4" />
        </Button>
      )}
    </div>
  );
}
