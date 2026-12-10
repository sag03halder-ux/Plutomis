"use client";

import { useMemo, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { EmptyState } from "./EmptyState";
import type { Density } from "@/lib/density";

export interface DataTableColumn<T> {
  id: string;
  /** Column header. Sentence case, not uppercase. */
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Numbers: right aligned with tabular figures. */
  numeric?: boolean;
  align?: "left" | "right" | "center";
  /** Tailwind width class on the header cell ("w-40"). */
  width?: string;
  /** Click on the header sorts. Sorting itself is the page's job: pass `sort` and `onSortChange`. */
  sortable?: boolean;
  /** Phone card: this column is the card title and the row link (default: the first column). */
  primary?: boolean;
  /** Phone card: leave this column out. */
  hideOnCard?: boolean;
  /** Plain text label for phone cards and screen readers when `header` is not a string. */
  label?: string;
}

export interface SortState {
  id: string;
  direction: "asc" | "desc";
}

export interface DataTableProps<T> {
  columns: DataTableColumn<T>[];
  rows: T[];
  getRowId: (row: T) => string;
  /** Names the table for screen readers. */
  caption: string;
  density?: Density;
  loading?: boolean;
  /** A failed load: shown in place of the rows with Retry. Never shown as an empty list. */
  error?: string | null;
  onRetry?: () => void;
  /** Shown when there are no rows and no error. */
  empty?: ReactNode;
  /** Checkbox column. `selected` holds row ids. */
  selection?: { selected: ReadonlySet<string>; onChange: (next: Set<string>) => void; rowLabel?: (row: T) => string };
  sort?: SortState | null;
  onSortChange?: (next: SortState) => void;
  /** The primary cell becomes a real link (and the whole row opens it). */
  rowHref?: (row: T) => string | undefined;
  onRowClick?: (row: T) => void;
  /** Table footer: "Showing 1 to 25 of 60" and paging controls. */
  footer?: ReactNode;
  /** Under 768px: one card per row (default) or the table scrolls sideways. */
  mobile?: "cards" | "scroll";
  skeletonRows?: number;
  className?: string;
}

const alignClass = (c: { numeric?: boolean; align?: "left" | "right" | "center" }) =>
  c.numeric || c.align === "right" ? "text-right tabular-nums" : c.align === "center" ? "text-center" : "text-left";

const labelOf = <T,>(c: DataTableColumn<T>) => c.label ?? (typeof c.header === "string" ? c.header : c.id);

/**
 * The table shell: header, rows, selection, sorting hooks, loading, error and empty states, density, and a card per
 * row on a phone. Filtering, paging and fetching stay with the page. Whole rows open the record when `rowHref` or
 * `onRowClick` is set, and the name cell is always a real link or button so the keyboard can reach it.
 */
export function DataTable<T>({
  columns,
  rows,
  getRowId,
  caption,
  density,
  loading = false,
  error,
  onRetry,
  empty,
  selection,
  sort,
  onSortChange,
  rowHref,
  onRowClick,
  footer,
  mobile = "cards",
  skeletonRows = 6,
  className,
}: DataTableProps<T>) {
  const navigate = useNavigate();
  const primary = columns.find((c) => c.primary) ?? columns[0]!;
  const ids = useMemo(() => rows.map(getRowId), [rows, getRowId]);
  const selected = selection?.selected;
  const allSelected = !!selected && ids.length > 0 && ids.every((id) => selected.has(id));
  const someSelected = !!selected && ids.some((id) => selected.has(id));
  const toggleAll = (checked: boolean) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    for (const id of ids) checked ? next.add(id) : next.delete(id);
    selection.onChange(next);
  };
  const toggleOne = (id: string, checked: boolean) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    checked ? next.add(id) : next.delete(id);
    selection.onChange(next);
  };

  const body =
    error ? (
      <EmptyState variant="error" title="Could not load this list" description={error} action={onRetry ? { label: "Retry", onClick: onRetry } : undefined} />
    ) : !loading && rows.length === 0 ? (
      (empty ?? <EmptyState variant="no-results" title="Nothing here yet" />)
    ) : null;
  if (body) return <div className={className}>{body}</div>;

  const rowOpen = (row: T) => (rowHref ? rowHref(row) : undefined);
  const clickable = !!rowHref || !!onRowClick;
  const openRow = (row: T, target: EventTarget | null) => {
    // A click on a link, button or checkbox inside the row does its own thing.
    if (target instanceof HTMLElement && target.closest("a,button,input,[role=checkbox],[role=menuitem]")) return;
    const href = rowOpen(row);
    if (href) navigate(href);
    else onRowClick?.(row);
  };

  const renderPrimary = (row: T) => {
    const href = rowOpen(row);
    const content = primary.cell(row);
    if (href) {
      return (
        <Link to={href} className="font-medium hover:underline">
          {content}
        </Link>
      );
    }
    if (onRowClick) {
      return (
        <button type="button" onClick={() => onRowClick(row)} className="text-left font-medium hover:underline">
          {content}
        </button>
      );
    }
    return content;
  };

  const showTable = mobile === "scroll" ? "block" : "hidden md:block";

  return (
    <div data-density={density} className={cn("min-w-0", className)}>
      <div className={cn(showTable, "overflow-hidden rounded-lg border bg-card")}>
        <Table className="border-collapse">
          <caption className="sr-only">{caption}</caption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              {selection && (
                <TableHead scope="col" className="w-10 bg-muted/40 pl-4 pr-0">
                  <Checkbox
                    aria-label="Select all rows on this page"
                    checked={allSelected ? true : someSelected ? "indeterminate" : false}
                    onCheckedChange={(v) => toggleAll(v === true)}
                  />
                </TableHead>
              )}
              {columns.map((c) => {
                const active = sort?.id === c.id;
                return (
                  <TableHead
                    key={c.id}
                    scope="col"
                    aria-sort={active ? (sort!.direction === "asc" ? "ascending" : "descending") : undefined}
                    className={cn("h-10 bg-muted/40 px-4 text-xs font-medium text-muted-foreground", alignClass(c), c.width)}
                  >
                    {c.sortable && onSortChange ? (
                      <button
                        type="button"
                        onClick={() => onSortChange({ id: c.id, direction: active && sort!.direction === "asc" ? "desc" : "asc" })}
                        className={cn("inline-flex items-center gap-1 rounded-sm hover:text-foreground", c.numeric && "flex-row-reverse")}
                      >
                        {c.header}
                        {active && (sort!.direction === "asc" ? <ArrowUpIcon aria-hidden className="size-3" /> : <ArrowDownIcon aria-hidden className="size-3" />)}
                      </button>
                    ) : (
                      c.header
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading
              ? Array.from({ length: skeletonRows }).map((_, i) => (
                  <TableRow key={i} className="hover:bg-transparent" style={{ height: "var(--row-h)" }}>
                    {selection && <TableCell className="w-10 pl-4 pr-0" />}
                    {columns.map((c) => (
                      <TableCell key={c.id} className="px-4 py-[var(--cell-py)]">
                        <Skeleton className={cn("h-4", c.numeric ? "ml-auto w-10" : c.id === primary.id ? "w-40" : "w-20")} />
                      </TableCell>
                    ))}
                  </TableRow>
                ))
              : rows.map((row) => {
                  const id = getRowId(row);
                  const isSelected = !!selected?.has(id);
                  return (
                    <TableRow
                      key={id}
                      data-state={isSelected ? "selected" : undefined}
                      style={{ height: "var(--row-h)" }}
                      className={cn(clickable && "cursor-pointer")}
                      onClick={clickable ? (e) => openRow(row, e.target) : undefined}
                    >
                      {selection && (
                        <TableCell className="w-10 pl-4 pr-0">
                          <Checkbox
                            aria-label={selection.rowLabel ? `Select ${selection.rowLabel(row)}` : "Select row"}
                            checked={isSelected}
                            onCheckedChange={(v) => toggleOne(id, v === true)}
                          />
                        </TableCell>
                      )}
                      {columns.map((c) => (
                        <TableCell key={c.id} className={cn("px-4 py-[var(--cell-py)] text-sm", alignClass(c))}>
                          {c.id === primary.id ? renderPrimary(row) : c.cell(row)}
                        </TableCell>
                      ))}
                    </TableRow>
                  );
                })}
          </TableBody>
        </Table>
        {footer && <div className="border-t px-4 py-3 text-sm text-muted-foreground">{footer}</div>}
      </div>

      {mobile === "cards" && (
        <ul className="space-y-2 md:hidden" aria-label={caption}>
          {loading
            ? Array.from({ length: Math.min(skeletonRows, 4) }).map((_, i) => (
                <li key={i} className="space-y-2 rounded-lg border bg-card p-4">
                  <Skeleton className="h-4 w-40" />
                  <Skeleton className="h-4 w-24" />
                </li>
              ))
            : rows.map((row) => {
                const id = getRowId(row);
                return (
                  <li key={id} className="rounded-lg border bg-card p-4">
                    <div className="flex items-start gap-3">
                      {selection && (
                        <Checkbox
                          className="mt-0.5"
                          aria-label={selection.rowLabel ? `Select ${selection.rowLabel(row)}` : "Select row"}
                          checked={!!selected?.has(id)}
                          onCheckedChange={(v) => toggleOne(id, v === true)}
                        />
                      )}
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="text-sm">{renderPrimary(row)}</div>
                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                          {columns
                            .filter((c) => c.id !== primary.id && !c.hideOnCard)
                            .map((c) => (
                              <div key={c.id} className="contents">
                                <dt className="text-muted-foreground">{labelOf(c)}</dt>
                                <dd className="min-w-0 break-words">{c.cell(row)}</dd>
                              </div>
                            ))}
                        </dl>
                      </div>
                    </div>
                  </li>
                );
              })}
          {footer && <li className="px-1 pt-1 text-sm text-muted-foreground">{footer}</li>}
        </ul>
      )}
    </div>
  );
}
