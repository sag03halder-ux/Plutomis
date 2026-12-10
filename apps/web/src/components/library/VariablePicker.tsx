"use client";

import { useState } from "react";
import { Braces } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { PICKER_VARIABLES } from "@/lib/template-variables";
import { useFundingSuite } from "@/hooks/useFundingSuite";

interface Props {
  onInsert: (token: string) => void;
  disabled?: boolean;
}

const QUICK = ["{{first_name}}", "{{company}}", "{{headline}}", "{{location}}"];

/** Quick chips for the four variables used most, and a menu with every variable the sender replaces. Click inserts at the caret. */
export function VariablePicker({ onInsert, disabled }: Props) {
  const [open, setOpen] = useState(false);
  // the pitch deck link is part of the Funding suite: without it the Deck group is not offered
  const { enabled: funding } = useFundingSuite();
  const groups = funding ? (["Person", "Sender", "Deck"] as const) : (["Person", "Sender"] as const);
  const heading = { Person: "About the person", Sender: "About you", Deck: "Pitch deck" } as const;
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Insert a variable">
      {QUICK.map((token) => {
        const v = PICKER_VARIABLES.find((x) => x.token === token)!;
        return (
          <Button key={token} type="button" variant="outline" size="sm" className="h-7 rounded-full px-2.5 text-xs font-normal" disabled={disabled} onClick={() => onInsert(token)} title={`Insert ${token}`}>
            {v.label}
          </Button>
        );
      })}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs" disabled={disabled}>
            <Braces className="size-3.5" /> More
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 p-2">
          {groups.map((g) => (
            <div key={g} className="mb-1 last:mb-0">
              <p className="px-2 py-1 text-xs font-medium text-muted-foreground">{heading[g]}</p>
              {PICKER_VARIABLES.filter((v) => v.group === g).map((v) => (
                <button
                  key={v.token}
                  type="button"
                  className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                  onClick={() => {
                    onInsert(v.token);
                    setOpen(false);
                  }}
                >
                  <span>{v.label}</span>
                  <code className="truncate text-xs text-muted-foreground">{v.token}</code>
                </button>
              ))}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}
