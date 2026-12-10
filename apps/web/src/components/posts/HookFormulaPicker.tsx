/**
 * HookFormulaPicker: the post types (hook formulas) the skills define. People see each by its plain name; the internal code (F1 to F20) and
 * the reference engagement numbers are not shown (they meant nothing to a reader). The value passed around is still the code.
 *
 * The list comes from the server (GET /api/v1/ai/post-options), which reads it
 * from .agents/skills/post-generation/references/hook-formulas.md. The agent
 * uses the same list, so a post type picked here and one the agent picks are
 * the same thing. Nothing about the formulas is copied into this file.
 */

import { useState } from "react";
import { Sparkles, ChevronDown, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";

import type { PostFormulaOption } from "@/lib/api/ai-api";

interface HookFormulaPickerProps {
  formulas: PostFormulaOption[];
  loading?: boolean;
  value: string | null;
  onChange: (code: string | null) => void;
  className?: string;
}

export function HookFormulaPicker({ formulas, loading, value, onChange, className }: HookFormulaPickerProps) {
  const [open, setOpen] = useState(false);
  const selected = formulas.find((f) => f.code === value) ?? null;

  return (
    <div className={cn("flex items-center gap-2", className)}>
      {/* modal: inside the compose Dialog, a non-modal popover is portaled outside
          the dialog's scroll lock, which swallows wheel/touch scrolling on the list. */}
      <Popover modal open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-9 justify-between gap-2 min-w-[180px] font-normal"
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Sparkles className="size-3.5 shrink-0" />
              {selected ? (
                <span className="truncate font-medium">{selected.name}</span>
              ) : (
                <span className="text-muted-foreground">{loading ? "Loading..." : "Hook formula: Auto"}</span>
              )}
            </span>
            <ChevronDown className="size-3.5 opacity-60 shrink-0" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[640px] p-0" align="start">
          <div className="p-3 border-b">
            <p className="text-sm font-semibold">Hook formulas</p>
            <p className="text-xs text-muted-foreground mt-0.5">
              Each is a way to open and build the post. Leave it on Auto and the writer picks the best fit for your topic and goal.
            </p>
          </div>
          <ScrollArea className="h-[420px]">
            <div className="p-2 grid grid-cols-1 gap-1.5">
              {formulas.map((f) => {
                const isSelected = f.code === value;
                return (
                  <button
                    key={f.code}
                    type="button"
                    onClick={() => { onChange(f.code); setOpen(false); }}
                    className={cn(
                      "text-left rounded-md border p-2.5 transition-colors hover:bg-muted/40",
                      isSelected && "border-primary bg-primary/5"
                    )}
                  >
                    <div className="mb-1 min-w-0">
                      <span className="text-sm font-medium truncate">{f.name}</span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-snug">
                      <span className="font-medium text-foreground/70">Best for: </span>
                      {f.best_for || "General"}
                      {f.goals.length > 0 && <span className="text-muted-foreground"> · earns {f.goals.join(", ")}</span>}
                    </p>
                    {f.caveat && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-400 mt-1 leading-snug flex items-start gap-1">
                        <Info className="size-3 shrink-0 mt-0.5" />
                        <span>{f.caveat}</span>
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </ScrollArea>
          <div className="p-2 border-t">
            <Button
              variant="ghost"
              size="sm"
              className="w-full h-7 text-xs"
              onClick={() => { onChange(null); setOpen(false); }}
            >
              Auto: let the writer pick the best fit
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
