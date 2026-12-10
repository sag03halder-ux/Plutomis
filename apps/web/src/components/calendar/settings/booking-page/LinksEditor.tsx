import { useState } from "react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { PageLinkKind } from "@/lib/api/booking-api";
import { LINK_KINDS, LINK_URL_MAX, MAX_LINKS, linkError, newLinkRow, type LinkRow } from "@/lib/booking-profile";

/** Up to four links shown on the page. The address is checked as the person types (after they leave the field, or after a save attempt). */
export function LinksEditor({ rows, onChange, disabled, showAll }: { rows: LinkRow[]; onChange: (rows: LinkRow[]) => void; disabled?: boolean; showAll?: boolean }) {
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const patch = (id: string, p: Partial<LinkRow>) => onChange(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  return (
    <div className="space-y-2">
      {rows.length === 0 && <p className="text-xs text-muted-foreground">No links yet. Add your LinkedIn or your website so visitors can see who you are.</p>}
      <ul className="space-y-1" aria-label="Links on the page">
        {rows.map((r, i) => {
          const err = (touched.has(r.id) || showAll) ? linkError(r.url) : null;
          const kind = LINK_KINDS.find((k) => k.value === r.kind) ?? LINK_KINDS[1]!;
          return (
            <li key={r.id}>
              <div className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
                <Select value={r.kind} disabled={disabled} onValueChange={(v) => patch(r.id, { kind: v as PageLinkKind })}>
                  <SelectTrigger className="h-9 w-[7.5rem] shrink-0 max-sm:flex-1" aria-label={`Link ${i + 1} kind`}><SelectValue /></SelectTrigger>
                  <SelectContent>{LINK_KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}</SelectContent>
                </Select>
                <Input
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  className="order-last h-9 min-w-0 basis-full sm:order-none sm:basis-auto sm:flex-1"
                  value={r.url}
                  disabled={disabled}
                  maxLength={LINK_URL_MAX + 20}
                  placeholder={kind.placeholder}
                  aria-label={`Link ${i + 1} address`}
                  aria-invalid={!!err}
                  aria-describedby={err ? `bp-link-${r.id}-err` : undefined}
                  onChange={(e) => patch(r.id, { url: e.target.value })}
                  onBlur={() => setTouched((t) => new Set(t).add(r.id))}
                />
                {!disabled && (
                  <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0" aria-label={`Remove link ${i + 1}`} onClick={() => onChange(rows.filter((x) => x.id !== r.id))}><Trash2Icon /></Button>
                )}
              </div>
              {/* the line is always there, so an error appearing on blur never moves the buttons under the pointer */}
              <p id={`bp-link-${r.id}-err`} className="min-h-4 pl-[8.5rem] pt-0.5 text-xs leading-4 text-destructive max-sm:pl-0" role={err ? "alert" : undefined}>{err}</p>
            </li>
          );
        })}
      </ul>
      {!disabled && (
        <div className="flex items-center gap-3">
          <Button type="button" variant="outline" size="sm" disabled={rows.length >= MAX_LINKS} onClick={() => onChange([...rows, newLinkRow(rows.some((r) => r.kind === "linkedin") ? "website" : "linkedin")])}><PlusIcon /> Add a link</Button>
          <span className="text-xs text-muted-foreground">{rows.length} of {MAX_LINKS}. Only https:// addresses.</span>
        </div>
      )}
    </div>
  );
}
