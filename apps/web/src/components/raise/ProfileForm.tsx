import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ExternalLink } from "lucide-react";
import { SaveBar, SectionCard } from "@/components/ds";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { BusinessModel, BusinessPrefill, RaiseProfile, RaiseProfileInput, RaiseStatus } from "@/lib/api/funding-raise-api";
import { SECTOR_LABEL } from "@/lib/fundraising";
import {
  BUSINESS_MODEL_LABEL, BUSINESS_PROFILE_HREF, MAX_SECTORS, ROUND_OPTIONS, STATUS_HINT, STATUS_LABEL, businessIsThin, cleanProfile, inputOf, joinList, numText, parseNumber, roundKeyOf, sameProfile, splitList, validateProfile,
} from "@/lib/funding-raise";
import { cn } from "@/lib/utils";

const NONE = "none";
/** The number inputs are edited as text so a half typed value is never lost; they become numbers when the form is read. */
type Raw = { target: string; minCheque: string; runway: string; revenue: string; users: string; growth: string; operateIn: string; openTo: string };
const toRaw = (p: RaiseProfileInput): Raw => ({
  target: numText(p.target_usd), minCheque: numText(p.min_cheque_usd), runway: numText(p.runway_months), revenue: numText(p.traction.revenue), users: numText(p.traction.users), growth: numText(p.traction.growth),
  operateIn: joinList(p.geography.operate_in), openTo: joinList(p.geography.open_to),
});
function build(base: RaiseProfileInput, raw: Raw): RaiseProfileInput {
  return {
    ...base,
    target_usd: parseNumber(raw.target), min_cheque_usd: parseNumber(raw.minCheque), runway_months: parseNumber(raw.runway),
    traction: { ...base.traction, revenue: parseNumber(raw.revenue), users: parseNumber(raw.users), growth: parseNumber(raw.growth) },
    geography: { ...base.geography, operate_in: splitList(raw.operateIn), open_to: splitList(raw.openTo) },
  };
}

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? <p id={`${id}-error`} role="alert" className="text-xs text-destructive">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function ProfileForm({ initial: saved, business, canWrite, saving, onSave }: { initial: RaiseProfile; business: BusinessPrefill; canWrite: boolean; saving: boolean; onSave: (p: RaiseProfileInput) => void }) {
  const initial = useMemo(() => inputOf(saved), [saved]);
  const [draft, setDraft] = useState<RaiseProfileInput>(initial);
  const [raw, setRaw] = useState<Raw>(() => toRaw(initial));
  const [tried, setTried] = useState(false);
  useEffect(() => { setDraft(initial); setRaw(toRaw(initial)); setTried(false); }, [initial]);

  const current = useMemo(() => build(draft, raw), [draft, raw]);
  const errors = useMemo(() => validateProfile(current), [current]);
  const dirty = !sameProfile(current, initial);
  const set = <K extends keyof RaiseProfileInput>(k: K, v: RaiseProfileInput[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const err = (k: keyof typeof errors) => (tried ? errors[k] : undefined);
  const ro = !canWrite;

  const save = () => {
    setTried(true);
    if (Object.keys(errors).length > 0) return;
    onSave(cleanProfile(current));
  };
  const toggleSector = (k: string) => set("sectors", draft.sectors.includes(k) ? draft.sectors.filter((s) => s !== k) : draft.sectors.length >= MAX_SECTORS ? draft.sectors : [...draft.sectors, k]);
  const roundKey = roundKeyOf({ ...draft, round_stage: saved.round_stage });

  return (
    <div className="space-y-4" role="group" aria-label="Raise profile form">
      <p className="text-sm text-muted-foreground">Matches use what you fill in here. Empty fields never lower a score. This profile is private to your workspace.</p>
      {ro && <p className="rounded-lg border bg-muted/40 p-3 text-sm" role="status">You can view the raise profile. Ask an owner or member to change it.</p>}

      <SectionCard title="The round" description="What you are raising and from whom.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="rp-round" label="Round">
            <Select value={roundKey ?? NONE} onValueChange={(v) => { if (v !== "custom") set("round_name", v === NONE ? null : ROUND_OPTIONS.find((r) => r.key === v)?.label ?? null); }} disabled={ro}>
              <SelectTrigger id="rp-round" className="max-sm:h-11"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Not chosen</SelectItem>
                {ROUND_OPTIONS.map((r) => <SelectItem key={r.key} value={r.key}>{r.label}</SelectItem>)}
                {roundKey === "custom" && <SelectItem value="custom">{draft.round_name}</SelectItem>}
              </SelectContent>
            </Select>
          </Field>
          <Field id="rp-status" label="Where you are" hint={STATUS_HINT[draft.status]}>
            <Select value={draft.status} onValueChange={(v) => set("status", v as RaiseStatus)} disabled={ro}>
              <SelectTrigger id="rp-status" className="max-sm:h-11"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(STATUS_LABEL) as RaiseStatus[]).map((s) => <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field id="rp-target" label="Round size (USD)" hint="A whole number, for example 2000000" error={err("target_usd")}>
            <Input id="rp-target" inputMode="numeric" value={raw.target} onChange={(e) => setRaw({ ...raw, target: e.target.value })} readOnly={ro} aria-invalid={!!err("target_usd")} className="max-sm:h-11" />
          </Field>
          <Field id="rp-min" label="Smallest cheque you would take (USD)" hint="Optional" error={err("min_cheque_usd")}>
            <Input id="rp-min" inputMode="numeric" value={raw.minCheque} onChange={(e) => setRaw({ ...raw, minCheque: e.target.value })} readOnly={ro} aria-invalid={!!err("min_cheque_usd")} className="max-sm:h-11" />
          </Field>
          <div className="flex items-center gap-3 max-sm:min-h-11 sm:col-span-2">
            <Switch id="rp-lead" checked={draft.needs_lead === true} onCheckedChange={(v) => set("needs_lead", v)} disabled={ro} />
            <Label htmlFor="rp-lead" className="text-sm">I need a lead investor</Label>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Your company" description="Sectors use the same names as the investor directory.">
        <div className="space-y-4">
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Sectors <span className="font-normal text-muted-foreground">(up to {MAX_SECTORS})</span></legend>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Sectors">
              {Object.entries(SECTOR_LABEL).map(([k, label]) => {
                const on = draft.sectors.includes(k);
                return (
                  <button key={k} type="button" aria-pressed={on} disabled={ro} onClick={() => toggleSector(k)}
                    className={cn("rounded-full border px-3 py-1 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11", on ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:text-foreground")}>
                    {label}
                  </button>
                );
              })}
            </div>
            {draft.sectors.length >= MAX_SECTORS && <p className="mt-2 text-xs text-muted-foreground">That is the most you can pick. Remove one to choose another.</p>}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="rp-model" label="Business model">
              <Select value={draft.business_model ?? NONE} onValueChange={(v) => set("business_model", v === NONE ? null : (v as BusinessModel))} disabled={ro}>
                <SelectTrigger id="rp-model" className="max-sm:h-11"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value={NONE}>Not chosen</SelectItem>{(Object.keys(BUSINESS_MODEL_LABEL) as BusinessModel[]).map((k) => <SelectItem key={k} value={k}>{BUSINESS_MODEL_LABEL[k]}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
            <Field id="rp-country" label="Company country">
              <Input id="rp-country" value={draft.geography.company_country ?? ""} onChange={(e) => set("geography", { ...draft.geography, company_country: e.target.value })} readOnly={ro} className="max-sm:h-11" />
            </Field>
            <Field id="rp-operate" label="Where you operate or will" hint="Separate with commas, up to 10" error={err("operate_in")}>
              <Input id="rp-operate" value={raw.operateIn} onChange={(e) => setRaw({ ...raw, operateIn: e.target.value })} readOnly={ro} className="max-sm:h-11" />
            </Field>
            <Field id="rp-open" label="Regions you are open to raising from" hint="Separate with commas, up to 10" error={err("open_to")}>
              <Input id="rp-open" value={raw.openTo} onChange={(e) => setRaw({ ...raw, openTo: e.target.value })} readOnly={ro} className="max-sm:h-11" />
            </Field>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="Traction" description="Three numbers and one sentence you type yourself. Nothing is pulled from other tools.">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="rp-rev" label="Monthly revenue (USD)" error={err("revenue")}>
            <Input id="rp-rev" inputMode="numeric" value={raw.revenue} onChange={(e) => setRaw({ ...raw, revenue: e.target.value })} readOnly={ro} aria-invalid={!!err("revenue")} className="max-sm:h-11" />
          </Field>
          <Field id="rp-users" label="Customers or users" error={err("users")}>
            <Input id="rp-users" inputMode="numeric" value={raw.users} onChange={(e) => setRaw({ ...raw, users: e.target.value })} readOnly={ro} aria-invalid={!!err("users")} className="max-sm:h-11" />
          </Field>
          <Field id="rp-growth" label="Growth, month on month (percent)" hint="For example 18 for 18 percent" error={err("growth")}>
            <Input id="rp-growth" inputMode="decimal" value={raw.growth} onChange={(e) => setRaw({ ...raw, growth: e.target.value })} readOnly={ro} aria-invalid={!!err("growth")} className="max-sm:h-11" />
          </Field>
          <div className="sm:col-span-3">
            <Field id="rp-summary" label="One sentence on traction">
              <Textarea id="rp-summary" rows={2} value={draft.traction.summary ?? ""} onChange={(e) => set("traction", { ...draft.traction, summary: e.target.value })} readOnly={ro} />
            </Field>
          </div>
        </div>
      </SectionCard>

      <SectionCard title="More detail" description="All optional.">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field id="rp-use" label="Use of funds">
              <Textarea id="rp-use" rows={2} value={draft.use_of_funds ?? ""} onChange={(e) => set("use_of_funds", e.target.value)} readOnly={ro} />
            </Field>
          </div>
          <Field id="rp-runway" label="Runway (months)" error={err("runway_months")}>
            <Input id="rp-runway" inputMode="numeric" value={raw.runway} onChange={(e) => setRaw({ ...raw, runway: e.target.value })} readOnly={ro} aria-invalid={!!err("runway_months")} className="max-sm:h-11" />
          </Field>
          <Field id="rp-existing" label="Existing investors">
            <Input id="rp-existing" value={draft.existing_investors ?? ""} onChange={(e) => set("existing_investors", e.target.value)} readOnly={ro} className="max-sm:h-11" />
          </Field>
          <Field id="rp-deck" label="Deck link" error={err("deck_url")}>
            <Input id="rp-deck" type="url" inputMode="url" value={draft.deck_url ?? ""} onChange={(e) => set("deck_url", e.target.value)} readOnly={ro} aria-invalid={!!err("deck_url")} className="max-sm:h-11" />
          </Field>
          <Field id="rp-room" label="Data room link" error={err("dataroom_url")}>
            <Input id="rp-room" type="url" inputMode="url" value={draft.dataroom_url ?? ""} onChange={(e) => set("dataroom_url", e.target.value)} readOnly={ro} aria-invalid={!!err("dataroom_url")} className="max-sm:h-11" />
          </Field>
        </div>
      </SectionCard>

      <SectionCard
        title="From your Business Profile"
        description="Read only. One source of truth, so edit it there."
        actions={<Link to={BUSINESS_PROFILE_HREF} className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">Edit in Business Profile <ExternalLink className="size-3" aria-hidden /></Link>}
      >
        {businessIsThin(business) ? (
          <p className="text-sm text-muted-foreground" data-testid="business-thin">Your Business Profile is empty. Fill it in so matches can warn you about funds that back a competitor.</p>
        ) : (
          <dl className="space-y-3 text-sm" data-testid="business-prefill">
            <div><dt className="text-xs font-medium text-muted-foreground">What you do</dt><dd>{business.what_we_do ?? "Not filled in"}</dd></div>
            <div><dt className="text-xs font-medium text-muted-foreground">Your offer</dt><dd>{business.offer ?? "Not filled in"}</dd></div>
            <div><dt className="text-xs font-medium text-muted-foreground">Proof points</dt><dd>{business.proof_points.length ? business.proof_points.join(". ") : "Not filled in"}</dd></div>
            <div><dt className="text-xs font-medium text-muted-foreground">Competitors</dt><dd>{business.competitors.length ? business.competitors.join(", ") : "Not filled in"}</dd></div>
          </dl>
        )}
      </SectionCard>

      {tried && Object.keys(errors).length > 0 && <p role="alert" className="text-sm text-destructive">Fix the fields marked above, then save again.</p>}
      {canWrite && <SaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => { setDraft(initial); setRaw(toRaw(initial)); setTried(false); }} saveLabel="Save raise profile" />}
    </div>
  );
}
