/** Small status pieces shared by the funds list and the fund page. Words carry the meaning, colour only supports it. */
import { StatusBadge } from "@/components/ds";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { COLD_OUTREACH_LABEL, CONTACT_METHOD_LABEL, INVESTING_LABEL, fundTypeLabel, sectorLabel, stageLabel } from "@/lib/fundraising";
import type { InvestingStatus } from "@/lib/api/fundraising-api";

const TONE = { active: "success", selective: "info", paused: "warning", unknown: "neutral" } as const;

export function InvestingBadge({ status }: { status: InvestingStatus }) {
  return <StatusBadge tone={TONE[status] ?? "neutral"}>{INVESTING_LABEL[status] ?? INVESTING_LABEL.unknown}</StatusBadge>;
}

/** Every row a person has not reviewed yet says so. The seed data is always in this state. */
export function UnverifiedBadge({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={className} title="Nobody has checked this against the source yet. Open the source link to check it yourself.">
      Unverified
    </Badge>
  );
}

export function Chips({ items, label, max = 4 }: { items: string[]; label: (k: string) => string; max?: number }) {
  if (!items.length) return null;
  const shown = items.slice(0, max);
  return (
    <ul className="flex flex-wrap gap-1" aria-label="Tags">
      {shown.map((k) => (
        <li key={k}><Badge variant="secondary" className="font-normal">{label(k)}</Badge></li>
      ))}
      {items.length > max && <li><Badge variant="secondary" className="font-normal">+{items.length - max}</Badge></li>}
    </ul>
  );
}
export const StageChips = ({ items, max }: { items: string[]; max?: number }) => <Chips items={items} label={stageLabel} max={max} />;
export const SectorChips = ({ items, max }: { items: string[]; max?: number }) => <Chips items={items} label={sectorLabel} max={max} />;

/** What kind of organisation this is (venture fund, accelerator, angel network and so on). Shown on every row. */
export function TypeChip({ type, label }: { type: string; label?: string }) {
  return <Badge variant="outline" className="font-normal" data-testid="fund-type">{label ?? fundTypeLabel(type)}</Badge>;
}

/** How the fund asks to be approached. Words, not colour: email, a deck, or a warm intro. */
export function ContactMethodChip({ method }: { method: string }) {
  return <Badge variant="secondary" className="font-normal" data-testid="contact-method">{CONTACT_METHOD_LABEL[method] ?? method}</Badge>;
}

/** Does the fund take cold approaches. "No cold outreach" is shown too: it saves a founder a wasted message. */
export function ColdOutreachChip({ value }: { value: string }) {
  return <Badge variant={value === "never" ? "outline" : "secondary"} className="font-normal" data-testid="cold-outreach">{COLD_OUTREACH_LABEL[value] ?? value}</Badge>;
}

/** A row whose name was not found in the fund's own page text (evidence "unconfirmed"). It is kept for review but is lower trust: hidden by default and never used for lists or outreach. */
export function NotOnPageBadge({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={`border-dashed font-normal ${className ?? ""}`} data-testid="not-on-page" title="The name was not found in the fund's own page text. It was read by AI and has not been confirmed.">
      Not found on the fund's page
    </Badge>
  );
}

/** Why an unconfirmed row has no actions. */
export const NOT_ON_PAGE_REASON = "Not used for lists or outreach until it is found on the fund's page.";

/**
 * The switch that shows the rows that were not found on the fund's page. OFF by default. `count` is how many such rows the fund has; with none the switch is not shown.
 * Wraps at 375px: the label and the count sit on their own lines.
 */
export function UnconfirmedToggle({ id, checked, onChange, count, className }: { id: string; checked: boolean; onChange: (v: boolean) => void; count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 max-sm:min-h-11 ${className ?? ""}`} data-testid="unconfirmed-toggle">
      <div className="flex items-center gap-2">
        <Switch id={id} checked={checked} onCheckedChange={onChange} />
        <Label htmlFor={id} className="min-w-0 text-sm">Show names not found on the fund's page</Label>
      </div>
      <span className="text-xs text-muted-foreground" data-testid="unconfirmed-count">{checked ? `Showing ${count} not found on the fund's page` : `${count} more not found on the fund's page`}</span>
    </div>
  );
}
