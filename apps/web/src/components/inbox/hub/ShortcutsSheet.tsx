"use client";

import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { KEY_MAP } from "@/lib/inbox-ui";
import { isMac } from "@/lib/shortcuts";

/** The rows of the keyboard map (also drawn on their own in tests: the sheet itself renders in a portal). */
export function KeyMapBody() {
  const mod = isMac() ? "Cmd" : "Ctrl";
  return (
    <div className="mt-5 space-y-6">
      {KEY_MAP.map((g) => (
        <section key={g.group} aria-label={g.group}>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.group}</h3>
          <ul className="space-y-1.5">
            {g.rows.map((r) => (
              <li key={r.label} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-foreground/90">{r.label}</span>
                <span className="flex shrink-0 items-center gap-1">
                  {r.keys.map((k, i) => (
                    <span key={i} className="flex items-center gap-1">
                      {i > 0 && r.keys[0] !== "mod" && <span className="text-xs text-muted-foreground">to</span>}
                      <Kbd>{k === "mod" ? mod : k}</Kbd>
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The "?" map of the inbox keyboard shortcuts. */
export function ShortcutsSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md" data-testid="shortcuts-sheet">
        <SheetHeader className="text-left">
          <SheetTitle>Inbox keyboard</SheetTitle>
          <SheetDescription>Keys work when the cursor is not in a text box. Nothing here sends a message by itself.</SheetDescription>
        </SheetHeader>
        <KeyMapBody />
      </SheetContent>
    </Sheet>
  );
}
