"use client";

import { forwardRef } from "react";
import {
  AlertTriangleIcon, CheckSquareIcon, CodeIcon, Heading1Icon, Heading2Icon, Heading3Icon, InfoIcon, ListIcon, ListOrderedIcon,
  MinusIcon, QuoteIcon, TableIcon, type LucideIcon,
} from "lucide-react";
import type { Editor, Range } from "@tiptap/core";
import { cn } from "@/lib/utils";
import { useListNav, type SuggestionListHandle, type SuggestionListProps } from "./suggestion-popup";

export interface SlashItem {
  id: string;
  title: string;
  description: string;
  keywords: string[];
  icon: LucideIcon;
  run: (editor: Editor, range: Range) => void;
}

const base = (editor: Editor, range: Range) => editor.chain().focus().deleteRange(range);

export const SLASH_ITEMS: SlashItem[] = [
  { id: "h1", title: "Heading 1", description: "Big section title", keywords: ["h1", "title"], icon: Heading1Icon, run: (e, r) => base(e, r).setNode("heading", { level: 1 }).run() },
  { id: "h2", title: "Heading 2", description: "Medium section title", keywords: ["h2", "subtitle"], icon: Heading2Icon, run: (e, r) => base(e, r).setNode("heading", { level: 2 }).run() },
  { id: "h3", title: "Heading 3", description: "Small section title", keywords: ["h3"], icon: Heading3Icon, run: (e, r) => base(e, r).setNode("heading", { level: 3 }).run() },
  { id: "bullet", title: "Bulleted list", description: "A simple list", keywords: ["ul", "bullet", "list"], icon: ListIcon, run: (e, r) => base(e, r).toggleBulletList().run() },
  { id: "number", title: "Numbered list", description: "A list in order", keywords: ["ol", "number", "list"], icon: ListOrderedIcon, run: (e, r) => base(e, r).toggleOrderedList().run() },
  { id: "task", title: "Task list", description: "Checkboxes to tick off", keywords: ["todo", "task", "check"], icon: CheckSquareIcon, run: (e, r) => base(e, r).toggleTaskList().run() },
  { id: "quote", title: "Quote", description: "Call out a line", keywords: ["blockquote", "quote"], icon: QuoteIcon, run: (e, r) => base(e, r).toggleBlockquote().run() },
  { id: "code", title: "Code block", description: "Monospaced text", keywords: ["code", "snippet"], icon: CodeIcon, run: (e, r) => base(e, r).toggleCodeBlock().run() },
  { id: "table", title: "Table", description: "Rows and columns", keywords: ["table", "grid"], icon: TableIcon, run: (e, r) => base(e, r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: "divider", title: "Divider", description: "A horizontal line", keywords: ["hr", "divider", "line"], icon: MinusIcon, run: (e, r) => base(e, r).setHorizontalRule().run() },
  { id: "callout", title: "Callout", description: "Highlight a note", keywords: ["callout", "note", "info"], icon: InfoIcon, run: (e, r) => base(e, r).wrapIn("callout", { kind: "info" }).run() },
  { id: "warning", title: "Warning callout", description: "Highlight a risk", keywords: ["warning", "callout", "careful"], icon: AlertTriangleIcon, run: (e, r) => base(e, r).wrapIn("callout", { kind: "warning" }).run() },
];

export function filterSlashItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_ITEMS;
  return SLASH_ITEMS.filter((i) => i.title.toLowerCase().includes(q) || i.keywords.some((k) => k.startsWith(q)));
}

export const SlashMenu = forwardRef<SuggestionListHandle, SuggestionListProps<SlashItem>>(function SlashMenu({ items, command }, ref) {
  const { index, setIndex } = useListNav(items, command, ref);
  return (
    <div role="listbox" aria-label="Insert block" className="max-h-80 w-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
      {items.length === 0 ? (
        <div className="px-2 py-3 text-center text-sm text-muted-foreground">Nothing matches</div>
      ) : (
        items.map((item, i) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={i === index}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => command(item)}
            onMouseEnter={() => setIndex(i)}
            className={cn("flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left", i === index && "bg-accent text-accent-foreground")}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background">
              <item.icon className="size-4 text-muted-foreground" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-medium leading-tight">{item.title}</span>
              <span className="block truncate text-xs text-muted-foreground">{item.description}</span>
            </span>
          </button>
        ))
      )}
    </div>
  );
});
