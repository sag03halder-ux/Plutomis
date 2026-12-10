"use client";

import { useState } from "react";
import { SmileIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const EMOJI = [
  "📄", "📝", "📚", "📖", "📌", "📎", "📊", "📈", "🎯", "🚀", "💡", "🔥", "⭐", "✅", "⚠️", "❓",
  "👥", "🤝", "💬", "📣", "📧", "📞", "🗓️", "⏰", "🧭", "🧪", "🛠️", "🔒", "💰", "🏆", "🌍", "🧠",
];

export function IconPicker({ value, disabled, onChange }: { value: string | null; disabled?: boolean; onChange: (icon: string | null) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          disabled={disabled}
          aria-label={value ? "Change icon" : "Add icon"}
          className={cn("size-14 rounded-lg p-0 text-4xl", !value && "text-muted-foreground")}
        >
          {value ?? <SmileIcon className="!size-6" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-2">
        <div className="grid grid-cols-8 gap-1">
          {EMOJI.map((e) => (
            <button
              key={e}
              type="button"
              className="flex size-8 items-center justify-center rounded-md text-lg hover:bg-accent"
              onClick={() => {
                onChange(e);
                setOpen(false);
              }}
            >
              {e}
            </button>
          ))}
        </div>
        {value && (
          <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => { onChange(null); setOpen(false); }}>
            Remove icon
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
