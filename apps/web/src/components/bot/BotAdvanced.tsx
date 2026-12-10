/**
 * The Advanced section of the Bot page and the campaign Bot tab: a test chat ("Try your bot"), Performance and History (earlier versions and
 * restore). Collapsed by default so the everyday page stays short. Nothing here is required: the platform checks every bot by itself.
 */
import { useState, type ReactNode } from "react";
import { ChevronDownIcon, SlidersHorizontalIcon } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export type AdvancedTab = { value: string; label: string; content: ReactNode };

export function BotAdvanced({ tabs, initialTab, defaultOpen = false }: { tabs: AdvancedTab[]; initialTab?: string | null; defaultOpen?: boolean }) {
  const first = tabs.some((t) => t.value === initialTab) ? initialTab! : tabs[0]?.value;
  const [open, setOpen] = useState(defaultOpen || tabs.some((t) => t.value === initialTab));
  const [tab, setTab] = useState(first);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-xl border bg-card" data-testid="bot-advanced">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={open ? "Hide advanced options" : "Show advanced options"}
        >
          <SlidersHorizontalIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">Advanced</span>
            <span className="block text-sm text-muted-foreground">{tabs.map((t) => t.label).join(", ")}</span>
          </span>
          <ChevronDownIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t px-4 pb-4 pt-3">
        <Tabs value={tab} onValueChange={setTab}>
          <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <TabsList className="h-auto w-max justify-start">
              {tabs.map((t) => (
                <TabsTrigger key={t.value} value={t.value} className="h-9 shrink-0">{t.label}</TabsTrigger>
              ))}
            </TabsList>
          </div>
          {tabs.map((t) => (
            <TabsContent key={t.value} value={t.value} className="mt-4">
              {t.content}
            </TabsContent>
          ))}
        </Tabs>
      </CollapsibleContent>
    </Collapsible>
  );
}
