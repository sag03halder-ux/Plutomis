"use client";

import { forwardRef } from "react";
import { BookOpenIcon, FileTextIcon, MegaphoneIcon, TableIcon, UserIcon } from "lucide-react";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { cn } from "@/lib/utils";
import { useListNav, type SuggestionListHandle, type SuggestionListProps } from "./suggestion-popup";

export interface MentionItem {
  type: string;
  id: string;
  label: string;
  /** members only */
  avatar_url?: string | null;
  /** docs only */
  icon?: string | null;
}

const RECORD_ICON: Record<string, typeof FileTextIcon> = { doc: BookOpenIcon, lead: UserIcon, campaign: MegaphoneIcon, lead_sheet: TableIcon };
const RECORD_NAME: Record<string, string> = { doc: "Doc", lead: "Lead", campaign: "Campaign", lead_sheet: "Lead sheet" };

export const MentionMenu = forwardRef<SuggestionListHandle, SuggestionListProps<MentionItem>>(function MentionMenu({ items, loading, command }, ref) {
  const { index, setIndex } = useListNav(items, command, ref);
  return (
    <div role="listbox" aria-label="Mention" className="max-h-80 w-72 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
      {items.length === 0 ? (
        <div className="px-2 py-3 text-center text-sm text-muted-foreground">{loading ? "Searching..." : "No people or records found"}</div>
      ) : (
        items.map((item, i) => {
          const Icon = RECORD_ICON[item.type] ?? FileTextIcon;
          return (
            <button
              key={`${item.type}/${item.id}`}
              type="button"
              role="option"
              aria-selected={i === index}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => command(item)}
              onMouseEnter={() => setIndex(i)}
              className={cn("flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm", i === index && "bg-accent text-accent-foreground")}
            >
              {item.type === "user" ? (
                <MemberAvatar member={{ name: item.label, avatar_url: item.avatar_url ?? null }} />
              ) : item.type === "doc" && item.icon ? (
                <span className="flex size-6 items-center justify-center text-base leading-none">{item.icon}</span>
              ) : (
                <span className="flex size-6 items-center justify-center rounded-md bg-muted"><Icon className="size-3.5 text-muted-foreground" /></span>
              )}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{item.type === "user" ? "Member" : RECORD_NAME[item.type] ?? item.type}</span>
            </button>
          );
        })
      )}
    </div>
  );
});
