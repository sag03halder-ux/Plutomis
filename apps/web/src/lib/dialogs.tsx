/**
 * In-app replacements for the browser's alert() and confirm(). They look like the rest of the app, can be styled, work on phones, and
 * never freeze the page.
 *
 *   if (!(await confirmDialog({ title: "Remove this member?", description: "...", confirmLabel: "Remove", destructive: true }))) return;
 *   await alertDialog({ title: "Could not upload", description: "..." });
 *
 * <DialogHost /> is mounted once (App.tsx). It also replaces window.alert, so a stray alert() anywhere (even in a library) shows the same
 * modal. confirm() and prompt() cannot be replaced that way (they must return at once), so use confirmDialog; a test fails if the source
 * calls them. Several dialogs asked at once are shown one after the other.
 */
import * as React from "react";
import { AlertTriangle, Info } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ConfirmOptions {
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button and a warning icon: for removing or undoing something. */
  destructive?: boolean;
}

export interface AlertOptions {
  title: string;
  description?: string;
  buttonLabel?: string;
  /** "error" shows a warning icon, "info" an information icon. */
  tone?: "error" | "info";
}

type Request =
  | { kind: "confirm"; opts: ConfirmOptions; resolve: (ok: boolean) => void }
  | { kind: "alert"; opts: AlertOptions; resolve: () => void };

let listener: ((r: Request) => void) | null = null;
const waiting: Request[] = [];

function enqueue(r: Request) {
  if (listener) listener(r);
  else waiting.push(r);
}

/** Resolves true when the person confirms, false when they cancel, press Escape or click outside. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => enqueue({ kind: "confirm", opts, resolve }));
}

/** Resolves when the person closes it. */
export function alertDialog(opts: AlertOptions | string): Promise<void> {
  const o: AlertOptions = typeof opts === "string" ? { title: "Heads up", description: opts } : opts;
  return new Promise((resolve) => enqueue({ kind: "alert", opts: o, resolve }));
}

export function DialogHost() {
  const [queue, setQueue] = React.useState<Request[]>([]);
  const [open, setOpen] = React.useState(false);
  // A button click reports twice (my onClick, then the dialog's own close event). Each request is settled once.
  const queueRef = React.useRef<Request[]>([]);
  queueRef.current = queue;
  const settled = React.useRef<Set<Request>>(new Set());
  const current = queue.find((r) => !settled.current.has(r)) ?? null;
  // remember the last request so the text does not vanish while the dialog fades out
  const shown = React.useRef<Request | null>(null);
  if (current) shown.current = current;
  const view = current ?? shown.current;

  React.useEffect(() => {
    const push = (r: Request) => {
      setQueue((q) => [...q, r]);
      setOpen(true);
    };
    listener = push;
    while (waiting.length) push(waiting.shift()!);
    // any alert() in the app (or a library) becomes the same modal
    const original = window.alert;
    window.alert = (message?: unknown) => {
      void alertDialog({ title: "Heads up", description: message == null ? "" : String(message) });
    };
    return () => {
      if (listener === push) listener = null;
      window.alert = original;
    };
  }, []);

  // The dialog also reports "closed" right after one of its buttons was clicked; that echo must not settle the next request.
  const echo = React.useRef(false);
  const finish = React.useCallback((ok: boolean, fromButton = false) => {
    if (fromButton) {
      echo.current = true;
      setTimeout(() => { echo.current = false; }, 0);
    }
    const first = queueRef.current.find((r) => !settled.current.has(r));
    if (!first) return;
    settled.current.add(first);
    setOpen(false);
    if (first.kind === "confirm") first.resolve(ok);
    else first.resolve();
    // drop it and show the next one after the close animation
    setTimeout(() => {
      settled.current.delete(first);
      setQueue((q) => q.filter((r) => r !== first));
      setOpen(true);
    }, 150);
  }, []);

  if (!view) return null;
  const isConfirm = view.kind === "confirm";
  const danger = isConfirm ? !!view.opts.destructive : view.opts.tone === "error";
  const Icon = danger ? AlertTriangle : Info;
  return (
    <AlertDialog open={open && !!current} onOpenChange={(o) => { if (!o && !echo.current) finish(false); }}>
      <AlertDialogContent data-testid="app-dialog" className="max-w-md">
        <AlertDialogHeader>
          <div className="flex items-start gap-3">
            <div className={cn("mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full", danger ? "bg-destructive/10 text-destructive" : "bg-primary/10 text-primary")}>
              <Icon className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1.5 text-left">
              <AlertDialogTitle>{view.opts.title}</AlertDialogTitle>
              {view.opts.description ? (
                <AlertDialogDescription className="whitespace-pre-line">{view.opts.description}</AlertDialogDescription>
              ) : null}
            </div>
          </div>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {isConfirm ? <AlertDialogCancel onClick={() => finish(false, true)}>{view.opts.cancelLabel ?? "Cancel"}</AlertDialogCancel> : null}
          <AlertDialogAction
            className={cn(isConfirm && view.opts.destructive ? buttonVariants({ variant: "destructive" }) : undefined)}
            onClick={() => finish(true, true)}
          >
            {isConfirm ? view.opts.confirmLabel ?? "Confirm" : view.opts.buttonLabel ?? "OK"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
