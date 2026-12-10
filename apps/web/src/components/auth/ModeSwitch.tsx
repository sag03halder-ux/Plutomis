import type { AuthMode } from "./brand-panel";
import { cn } from "@/lib/utils";

const TABS: { mode: Exclude<AuthMode, "forgot">; label: string }[] = [
  { mode: "sign-in", label: "Sign in" },
  { mode: "sign-up", label: "Create account" },
];

/** Sign in or create account: one control at the top of the card, with tab semantics and arrow keys. */
export function ModeSwitch({ mode, onChange, panelId }: { mode: Exclude<AuthMode, "forgot">; onChange: (m: Exclude<AuthMode, "forgot">) => void; panelId: string }) {
  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = mode === "sign-in" ? "sign-up" : "sign-in";
    onChange(next);
    requestAnimationFrame(() => document.getElementById(`auth-tab-${next}`)?.focus());
  };
  return (
    <div role="tablist" aria-label="Sign in or create an account" className="grid grid-cols-2 rounded-lg bg-muted p-1">
      {TABS.map((t) => {
        const selected = t.mode === mode;
        return (
          <button
            key={t.mode}
            id={`auth-tab-${t.mode}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.mode)}
            onKeyDown={onKeyDown}
            className={cn(
              "h-9 rounded-md text-sm font-medium transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              selected ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
