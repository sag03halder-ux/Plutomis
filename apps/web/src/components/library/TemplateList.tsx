"use client";

import { AiCreatedBadge } from "@/components/copilot/AiCreatedBadge";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { TEMPLATE_TYPES } from "@/lib/template-variables";
import type { MessageTemplateApiResponse } from "@/lib/api/templates-api";
import { groupTemplates, idOf } from "./library-model";

interface Props {
  templates: MessageTemplateApiResponse[];
  loading: boolean;
  selectedId: string | null;
  search: string;
  onSearch: (v: string) => void;
  type: string;
  onType: (v: string) => void;
  onSelect: (t: MessageTemplateApiResponse) => void;
}

/** The library list: search, a type filter, and the messages grouped by what they are for. */
export function TemplateList({ templates, loading, selectedId, search, onSearch, type, onType, onSelect }: Props) {
  const groups = groupTemplates(templates);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => onSearch(e.target.value)} placeholder="Search messages" aria-label="Search messages" className="h-9 pl-9" />
        </div>
        <Select value={type} onValueChange={onType}>
          <SelectTrigger className="h-9" aria-label="Filter by type"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            {TEMPLATE_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {loading ? (
        <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : templates.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">No messages match.</p>
      ) : (
        <nav aria-label="Messages" className="space-y-4">
          {groups.map((g) => (
            <div key={g.label}>
              <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">{g.label}</h2>
              <ul className="space-y-0.5">
                {g.items.map((t) => {
                  const id = idOf(t);
                  const active = id === selectedId;
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        onClick={() => onSelect(t)}
                        aria-current={active ? "true" : undefined}
                        className={cn("flex w-full flex-col gap-0.5 rounded-lg border border-transparent px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", active && "border-border bg-muted")}
                      >
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{t.name || "Untitled"}</span>
                          {t.is_default && <span className="shrink-0 rounded bg-secondary px-1.5 text-[11px] text-secondary-foreground">Default</span>}
                          <AiCreatedBadge type="template" id={id} compact />
                        </span>
                        <span className="line-clamp-1 text-xs text-muted-foreground">{t.message}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      )}
    </div>
  );
}
