"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useState } from "react";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { filterMembers } from "@/lib/members";
import type { WorkspaceMember } from "@/lib/api/workspace-members-api";
import { cn } from "@/lib/utils";

export interface MentionListHandle {
  /**
   * Forward the editor's keydown here while the list is open. Returns true when the
   * key was handled (arrows move, Enter or Tab pick), so the editor should stop it.
   */
  onKeyDown: (event: KeyboardEvent) => boolean;
}

interface MentionListProps {
  /** Text typed after the "@". */
  query: string;
  onSelect: (member: WorkspaceMember) => void;
  /** Most rows to show. Default 8. */
  limit?: number;
  className?: string;
}

/**
 * The suggestion list for @mentions in an editor or comment box. Focus stays in the
 * editor, so keyboard handling is exposed through a ref instead of the list taking focus.
 */
export const MentionList = forwardRef<MentionListHandle, MentionListProps>(function MentionList(
  { query, onSelect, limit = 8, className },
  ref,
) {
  const { data: members = [], isLoading } = useWorkspaceMembers();
  const items = useMemo(() => filterMembers(members, query).slice(0, limit), [members, query, limit]);
  const [index, setIndex] = useState(0);

  useEffect(() => setIndex(0), [query, items.length]);

  useImperativeHandle(
    ref,
    () => ({
      onKeyDown: (event) => {
        if (items.length === 0) return false;
        if (event.key === "ArrowDown") {
          setIndex((i) => (i + 1) % items.length);
          return true;
        }
        if (event.key === "ArrowUp") {
          setIndex((i) => (i - 1 + items.length) % items.length);
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const member = items[index];
          if (member) onSelect(member);
          return true;
        }
        return false;
      },
    }),
    [items, index, onSelect],
  );

  return (
    <div role="listbox" className={cn("w-60 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md", className)}>
      {items.length === 0 ? (
        <div className="px-2 py-3 text-center text-sm text-muted-foreground">
          {isLoading ? "Loading members..." : "No members found"}
        </div>
      ) : (
        items.map((m, i) => (
          <button
            key={m.user_id}
            type="button"
            role="option"
            aria-selected={i === index}
            // Keep focus in the editor.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSelect(m)}
            onMouseEnter={() => setIndex(i)}
            className={cn(
              "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm",
              i === index && "bg-accent text-accent-foreground",
            )}
          >
            <MemberAvatar member={m} />
            <span className="min-w-0 flex-1 truncate">{m.name}</span>
          </button>
        ))
      )}
    </div>
  );
});
