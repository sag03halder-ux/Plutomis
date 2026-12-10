"use client";

import { addDays, format } from "date-fns";
import { CalendarIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PropertyPopover } from "@/components/tasks/pickers";
import { dateInputToIso, formatDue, isoToDateInput } from "@/lib/tasks";
import { cn } from "@/lib/utils";

interface DueDatePickerProps {
  value: string | null;
  onChange: (iso: string | null) => void;
  /** Show the date in red. */
  overdue?: boolean;
  className?: string;
  disabled?: boolean;
}

/** A due date button with a popover: quick picks, a date field and Clear. */
export function DueDatePicker({ value, onChange, overdue, className, disabled }: DueDatePickerProps) {
  const quick = (days: number) => dateInputToIso(format(addDays(new Date(), days), "yyyy-MM-dd"));
  return (
    <PropertyPopover
      className="w-64 p-3"
      trigger={
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          className={cn("w-full justify-start gap-2 font-normal", !value && "text-muted-foreground", overdue && "text-red-600 dark:text-red-400", className)}
        >
          <CalendarIcon className="size-4" />
          {value ? formatDue(value) : "No due date"}
        </Button>
      }
    >
      {(close) => (
        <div className="space-y-3">
          <Input
            type="date"
            aria-label="Due date"
            value={isoToDateInput(value)}
            onChange={(e) => {
              const iso = dateInputToIso(e.target.value);
              if (iso) onChange(iso);
            }}
          />
          <div className="flex flex-wrap gap-1.5">
            {[
              ["Today", 0],
              ["Tomorrow", 1],
              ["In a week", 7],
            ].map(([label, days]) => (
              <Button
                key={label}
                type="button"
                variant="secondary"
                size="sm"
                className="h-7"
                onClick={() => {
                  onChange(quick(days as number));
                  close();
                }}
              >
                {label}
              </Button>
            ))}
          </div>
          {value && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-muted-foreground"
              onClick={() => {
                onChange(null);
                close();
              }}
            >
              <XIcon className="size-3.5" />
              Clear due date
            </Button>
          )}
        </div>
      )}
    </PropertyPopover>
  );
}
