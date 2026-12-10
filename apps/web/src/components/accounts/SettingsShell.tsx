"use client";

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Loader2, X, type LucideIcon } from "lucide-react";
import { Dialog, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ConfirmPrompt } from "./ConfirmPrompt";

export interface ShellTab {
  id: string;
  label: string;
  icon: LucideIcon;
}

export interface ShellApi {
  /** Runs `then` now, or after the person agrees to discard unsaved changes. */
  requestLeave: (then: () => void) => void;
}

/**
 * The frame both settings modals share. On a phone it is a full height sheet; from tablet up it is a centred modal (720 wide).
 * Tabs run down the left on a wide screen and across the top on a phone. The footer carries Save changes, which stays disabled
 * until something changed. Closing with unsaved changes asks first. Saving is never triggered from here except by that button.
 */
export function SettingsShell({
  name,
  subtitle,
  avatar,
  pill,
  tabs,
  tab,
  onTab,
  dirty,
  saving,
  saveDisabled = false,
  onSave,
  onClose,
  footerLeft,
  children,
}: {
  name: string;
  subtitle: string;
  avatar: ReactNode;
  pill: ReactNode;
  tabs: ShellTab[];
  tab: string;
  onTab: (id: string) => void;
  dirty: boolean;
  saving: boolean;
  /** Save is also held back for a reason other than "nothing changed" (an invalid field). */
  saveDisabled?: boolean;
  onSave: () => void;
  onClose: () => void;
  footerLeft?: ReactNode;
  children: (api: ShellApi) => ReactNode;
}) {
  const [pendingLeave, setPendingLeave] = useState<null | (() => void)>(null);
  const requestLeave = (then: () => void) => {
    if (dirty) setPendingLeave(() => then);
    else then();
  };
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") next = (index + 1) % tabs.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next < 0) return;
    e.preventDefault();
    const target = tabs[next]!;
    onTab(target.id);
    tabRefs.current[target.id]?.focus();
  };

  return (
    <>
      <Dialog open onOpenChange={(o) => !o && !saving && requestLeave(onClose)}>
        <DialogPortal>
          <DialogOverlay />
          <DialogPrimitive.Content
            aria-describedby="settings-shell-desc"
            className={cn(
              "fixed z-50 flex flex-col overflow-hidden bg-background shadow-lg outline-none",
              "inset-0 h-[100dvh] w-full",
              "md:inset-auto md:left-1/2 md:top-1/2 md:h-[min(780px,92dvh)] md:max-w-[720px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-xl md:border",
              "data-[state=open]:animate-in data-[state=open]:fade-in-0 motion-reduce:animate-none",
            )}
          >
            <header className="flex items-center gap-3 border-b px-4 py-3 md:px-6 md:py-4">
              {avatar}
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-muted-foreground">Account settings</p>
                <DialogTitle className="truncate text-base leading-6">{name}</DialogTitle>
                <DialogDescription id="settings-shell-desc" className="sr-only">
                  Limits, pacing and details for {name}. {subtitle}
                </DialogDescription>
              </div>
              {pill}
              <DialogPrimitive.Close asChild>
                <Button variant="ghost" size="icon" className="size-10 shrink-0" aria-label="Close settings" disabled={saving}>
                  <X className="size-5" />
                </Button>
              </DialogPrimitive.Close>
            </header>

            <div className="flex min-h-0 flex-1 flex-col md:flex-row">
              <div
                role="tablist"
                aria-label={`Settings for ${name}`}
                className="flex shrink-0 gap-1 overflow-x-auto border-b bg-muted/30 px-3 py-2 md:w-44 md:flex-col md:overflow-visible md:border-b-0 md:border-r md:bg-transparent md:px-3 md:py-4"
              >
                {tabs.map((t, i) => {
                  const on = t.id === tab;
                  return (
                    <button
                      key={t.id}
                      ref={(el) => {
                        tabRefs.current[t.id] = el;
                      }}
                      type="button"
                      role="tab"
                      id={`settings-tab-${t.id}`}
                      aria-selected={on}
                      aria-controls={`settings-panel-${t.id}`}
                      tabIndex={on ? 0 : -1}
                      onClick={() => onTab(t.id)}
                      onKeyDown={(e) => onTabKey(e, i)}
                      className={cn(
                        "inline-flex h-10 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:flex-none md:justify-start",
                        on ? "bg-background text-foreground shadow-sm md:bg-secondary md:shadow-none" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <t.icon aria-hidden className="size-4" />
                      {t.label}
                    </button>
                  );
                })}
              </div>

              <div role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 outline-none md:px-6">
                {children({ requestLeave })}
              </div>
            </div>

            <footer className="flex items-center justify-between gap-3 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6">
              <div className="flex min-w-0 items-center gap-3 text-sm" aria-live="polite">
                <span className={cn("sr-only truncate sm:not-sr-only", dirty ? "font-medium text-foreground" : "text-muted-foreground")}>{dirty ? "Unsaved changes" : "No changes yet"}</span>
                {dirty && <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning sm:hidden" />}
                {footerLeft}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button variant="ghost" disabled={saving} onClick={() => requestLeave(onClose)}>
                  Cancel
                </Button>
                <Button disabled={!dirty || saving || saveDisabled} onClick={onSave}>
                  {saving && <Loader2 className="size-4 animate-spin" />}
                  {saving ? "Saving" : "Save changes"}
                </Button>
              </div>
            </footer>
          </DialogPrimitive.Content>
        </DialogPortal>
      </Dialog>

      <ConfirmPrompt
        open={pendingLeave !== null}
        title="Discard your changes?"
        cancelLabel="Keep editing"
        confirmLabel="Discard changes"
        destructive
        onCancel={() => setPendingLeave(null)}
        onConfirm={() => {
          const go = pendingLeave;
          setPendingLeave(null);
          go?.();
        }}
      >
        <p>
          You changed settings for {name}. If you leave now, those changes are not saved.
        </p>
      </ConfirmPrompt>
    </>
  );
}
