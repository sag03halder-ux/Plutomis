import { CheckIcon, SearchIcon, Trash2Icon, XIcon } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ValueChip } from "../ValueChip";
import { MAX_KEYWORDS, type Keyword } from "./linkedin-model";

/**
 * The keyword box and its chips. A keyword is "Must Include" (searched for) or "Must exclude" (sent as NOT "word"); the
 * menu on each chip changes that or removes it. Six at most; Enter adds.
 */
export function KeywordChips({
  keywords,
  value,
  onValueChange,
  onKeyDown,
  onUpdateType,
  onRemove,
}: {
  keywords: Keyword[];
  value: string;
  onValueChange: (v: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  onUpdateType: (index: number, type: Keyword["type"]) => void;
  onRemove: (index: number) => void;
}) {
  const full = keywords.length >= MAX_KEYWORDS;
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor="targeting-keyword" className="text-sm font-medium">
          Keywords
        </Label>
        <span className="text-xs tabular-nums text-muted-foreground">
          {keywords.length}/{MAX_KEYWORDS} keywords added
        </span>
      </div>
      <div className="relative">
        <SearchIcon aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          id="targeting-keyword"
          placeholder="Enter keyword here"
          value={value}
          onChange={(e) => onValueChange(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={full}
          className="h-10 pl-9 pr-28 max-sm:h-11"
          autoComplete="off"
        />
        <span aria-hidden className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 text-xs text-muted-foreground sm:block">
          Press Enter to add
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {full ? "That is the most keywords one search takes. Remove one to add another." : "Each keyword is searched for. Mark a word as Must exclude to leave out profiles that contain it."}
      </p>
      {keywords.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Keywords added">
          {keywords.map((k, i) => (
            <li key={`${k.text}-${i}`} className="max-w-full">
              <ValueChip
                label={k.text}
                tone={k.type === "exclude" ? "exclude" : "include"}
                onRemove={() => onRemove(i)}
                menuItems={
                  <>
                    <DropdownMenuItem onSelect={() => onUpdateType(i, "include")}>
                      <CheckIcon aria-hidden /> Must Include
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onUpdateType(i, "exclude")}>
                      <XIcon aria-hidden /> Must exclude
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onUpdateType(i, "remove")} className="text-destructive focus:text-destructive">
                      <Trash2Icon aria-hidden /> Remove
                    </DropdownMenuItem>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
