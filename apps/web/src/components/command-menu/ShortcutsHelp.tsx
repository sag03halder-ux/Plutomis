"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { SHORTCUTS, isMac, type ShortcutDef } from "@/lib/shortcuts";

const GROUPS: ShortcutDef["group"][] = ["General", "Go to", "Tasks", "Messages", "Canvas", "Calendar", "Inbox"];

const keyLabel = (key: string) => (key === "mod" ? (isMac() ? "⌘" : "Ctrl") : key);

export default function ShortcutsHelp({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The list is longer than a laptop or phone screen: the panel is capped to the window, the title stays and the list scrolls. */}
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] max-w-md flex-col">
        <DialogHeader className="shrink-0">
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Shortcuts do not run while you are typing in a field or editor.</DialogDescription>
        </DialogHeader>
        <div className="-mr-2 min-h-0 flex-1 space-y-5 overflow-y-auto pr-2" data-testid="shortcuts-list">
          {GROUPS.map((group) => (
            <section key={group}>
              <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{group}</h3>
              <ul className="space-y-1.5">
                {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                  <li key={s.id} className="flex items-center justify-between gap-4 text-sm">
                    <span>{s.description}</span>
                    <KbdGroup>
                      {s.keys.map((k, i) => (
                        <Kbd key={i}>{keyLabel(k)}</Kbd>
                      ))}
                    </KbdGroup>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
