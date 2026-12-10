import { Link, useLocation } from "react-router-dom";
import { Check, LayoutDashboard } from "lucide-react";
import { raiseSteps } from "@/lib/funding-raise";
import { cn } from "@/lib/utils";
import { usePrefetchRaise, useRaiseSummary } from "./raise-hooks";

/**
 * The Raise pages as what they are: an overview, then three steps in order (your round, matches, pipeline). Each step shows whether it is done and one
 * fact ("Seed, $2M", "124 good fits", "12 investors"), so a founder sees where they are at a glance. It is navigation, not a wizard: every step can be
 * opened at any time. Hovering or focusing a step loads its page and data ahead of the click.
 */
export function RaiseNav() {
  const { pathname } = useLocation();
  const summary = useRaiseSummary();
  const prefetch = usePrefetchRaise();
  const steps = raiseSteps(summary.data);
  const at = (to: string) => (to === "/raise" ? pathname === "/raise" || pathname === "/raise/" : pathname === to || pathname.startsWith(`${to}/`));
  const warm = (to: string) => ({ onPointerEnter: () => prefetch(to), onFocus: () => prefetch(to) });
  const item = "group flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-14 max-sm:flex-col max-sm:justify-center max-sm:gap-1 max-sm:px-1 max-sm:py-1.5";
  return (
    <nav aria-label="Raise" className="w-full min-w-0" data-testid="raise-nav">
      <ol className="flex w-full items-stretch gap-1 rounded-xl border bg-card p-1 shadow-xs">
        <li className="flex min-w-0 flex-[0.8_1_0%]">
          <Link to="/raise" aria-current={at("/raise") ? "page" : undefined} {...warm("/raise")} className={cn(item, at("/raise") ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
            <LayoutDashboard className="size-4 shrink-0 max-sm:size-5" aria-hidden />
            <span className="truncate text-sm font-medium max-sm:text-xs">Overview</span>
          </Link>
        </li>
        {steps.map((s) => {
          const current = at(s.to);
          return (
            <li key={s.id} className="flex min-w-0 flex-1" data-testid={`step-${s.id}`} data-done={s.done}>
              <Link to={s.to} aria-current={current ? "page" : undefined} {...warm(s.to)} className={cn(item, current ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}>
                <span
                  aria-hidden
                  className={cn(
                    "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold tabular-nums transition-colors",
                    s.done ? "border-success bg-success text-white" : current ? "border-primary bg-primary text-primary-foreground" : "bg-background",
                  )}
                >
                  {s.done ? <Check className="size-3.5" /> : s.n}
                </span>
                <span className="min-w-0 max-sm:text-center">
                  <span className="block truncate text-sm font-medium max-sm:text-xs"><span className="sm:hidden">{s.short}</span><span className="max-sm:hidden">{s.label}</span></span>
                  <span className="block truncate text-xs text-muted-foreground max-md:hidden" data-testid={`step-${s.id}-detail`}>{s.detail || " "}</span>
                </span>
                <span className="sr-only">{s.done ? " (done)" : " (not done yet)"}</span>
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
