import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ValueChip } from "../ValueChip";
import type { FilterCategoryDef, FilterItem } from "./linkedin-model";

/**
 * One filter: a button that opens a search list, and, always visible under it, the values already chosen as chips you can
 * take off. The list searches as you type (the screen owns the debounce and the request) and keeps its checkboxes in step
 * with the chips.
 */
export function FilterPicker({
  category,
  selected,
  open,
  onOpenChange,
  term,
  onTermChange,
  options,
  loading,
  onToggle,
}: {
  category: FilterCategoryDef;
  selected: FilterItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  term: string;
  onTermChange: (v: string) => void;
  options: FilterItem[];
  loading: boolean;
  onToggle: (item: FilterItem) => void;
}) {
  const Icon = category.icon;
  return (
    <div className="min-w-0 space-y-2">
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button variant="outline" className="h-10 w-full justify-start gap-2 font-normal max-sm:h-11">
            <Icon aria-hidden className="text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-left font-medium">{category.label}</span>
            {selected.length > 0 && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold tabular-nums text-primary-foreground">
                {selected.length}
                <span className="sr-only"> chosen</span>
              </span>
            )}
            <ChevronDownIcon aria-hidden className="ml-auto opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(20rem,calc(100vw-2rem))] p-0" align="start">
          <div className="border-b p-3">
            <Input
              placeholder={`Search ${category.label.toLowerCase()}...`}
              aria-label={`Search ${category.label.toLowerCase()}`}
              className="h-9 max-sm:h-11"
              value={term}
              onChange={(e) => onTermChange(e.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="max-h-64 overflow-y-auto p-1">
            {loading ? (
              <div className="flex items-center justify-center py-8" role="status" aria-label="Loading options">
                <Loader2Icon className="size-5 animate-spin text-muted-foreground motion-reduce:animate-none" />
              </div>
            ) : options.length > 0 ? (
              <ul>
                {options.map((item) => {
                  const isSelected = selected.some((f) => f.urn === item.urn);
                  return (
                    <li key={item.urn || item.id}>
                      <label className="flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm hover:bg-accent focus-within:bg-accent max-sm:min-h-11">
                        <Checkbox checked={isSelected} onCheckedChange={() => onToggle(item)} />
                        <span className="min-w-0 flex-1 break-words">{item.name}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="px-3 py-8 text-center text-sm text-muted-foreground">{category.staticOptions ? "Select a language" : "Type to search..."}</p>
            )}
          </div>
        </PopoverContent>
      </Popover>
      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={`${category.label} chosen`}>
          {selected.map((item) => (
            <li key={item.urn || item.id} className="max-w-full">
              <ValueChip label={item.name} onRemove={() => onToggle(item)} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
