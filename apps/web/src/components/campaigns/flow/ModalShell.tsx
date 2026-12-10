"use client";

/**
 * The frame of the three big editors (connection note, LinkedIn follow-ups, email follow-ups): a header, a body that scrolls
 * and a footer that never does. A centred dialog from tablet up, a full-screen sheet on a phone. In the tall ("xl") size
 * the body is a size container, so something sticky inside it can be as tall as the body and no taller (100cqh).
 */
import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

export function ModalShell({
  open,
  onOpenChange,
  icon,
  title,
  description,
  headerAside,
  footer,
  size = "xl",
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon?: ReactNode;
  title: string;
  description: string;
  /** Sits at the right of the header (the email account picker). */
  headerAside?: ReactNode;
  footer?: ReactNode;
  size?: "md" | "xl";
  children: ReactNode;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0",
          "max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0",
          size === "xl" ? "sm:h-[min(820px,94dvh)] sm:max-w-6xl sm:rounded-xl" : "sm:max-h-[92dvh] sm:max-w-5xl sm:rounded-xl",
        )}
      >
        <div className="shrink-0 border-b py-4 pl-4 pr-12 sm:pl-6 sm:pr-14">
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div className="flex min-w-0 items-center gap-3">
              {icon && <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">{icon}</span>}
              <div className="min-w-0">
                <DialogTitle className="text-lg font-semibold leading-6 tracking-tight">{title}</DialogTitle>
                <DialogDescription className="mt-0.5 text-sm leading-5">{description}</DialogDescription>
              </div>
            </div>
            {headerAside}
          </div>
        </div>
        <div className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-pb-6", size === "xl" && "[container-type:size]")}>{children}</div>
        {footer && <div className="relative z-10 shrink-0 border-t bg-card px-4 py-3 shadow-[0_-10px_18px_-14px_hsl(var(--foreground)/0.35)] pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">{footer}</div>}
      </DialogContent>
    </Dialog>
  );
}
