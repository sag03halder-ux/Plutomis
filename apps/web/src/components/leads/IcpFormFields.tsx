import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import JobRoleInput from "@/components/leads/JobRoleInput";
import { ValueChip } from "@/components/campaigns/targeting/ValueChip";
import type { IcpFormValues } from "@/lib/icpForm";

interface IcpFormFieldsProps {
  values: IcpFormValues;
  onChange: (patch: Partial<IcpFormValues>) => void;
  /** Keeps field ids unique when the form is on a page that already has another copy. */
  idPrefix?: string;
  /** Lets the job keywords field suggest role names from the shared list. */
  workspaceId?: string;
}

/** Same split as `buildIcpConfig`: commas and line breaks separate values. Only used to draw chips; the saved value is still the text. */
const parseList = (value: string) => value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);

/** The chips under a list field: what the text currently says, each with a button that takes it out of the text. */
function ListChips({ value, onChange, max, noun }: { value: string; onChange: (next: string) => void; max: number; noun: string }) {
  const items = parseList(value);
  if (items.length === 0) return null;
  const over = items.length > max;
  return (
    <div className="space-y-1.5">
      <ul className="flex flex-wrap gap-1.5" aria-label={`Chosen ${noun}`}>
        {items.map((item, i) => (
          <li key={`${item}-${i}`} className="max-w-full">
            <ValueChip label={item} onRemove={() => onChange(items.filter((_, j) => j !== i).join(", "))} />
          </li>
        ))}
      </ul>
      <p className={over ? "text-xs font-medium text-danger-fg" : "text-xs text-muted-foreground"} aria-live="polite">
        {items.length} of {max}
        {over ? `. Remove ${items.length - max} to continue.` : ""}
      </p>
    </div>
  );
}

/** One source: a switch with what it finds, and its own fields under it while it is on. */
function SourceRow({ id, title, hint, checked, onChange, children }: { id: string; title: string; hint: string; checked: boolean; onChange: (v: boolean) => void; children?: React.ReactNode }) {
  return (
    <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor={id} className="text-sm font-medium">{title}</Label>
          <p className="text-xs text-muted-foreground">{hint}</p>
        </div>
        <Switch id={id} checked={checked} onCheckedChange={onChange} />
      </div>
      {checked && children}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="min-w-0 space-y-4 rounded-xl border bg-card p-4">
      <legend className="sr-only">{title}</legend>
      <div aria-hidden>
        <h4 className="text-sm font-semibold">{title}</h4>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </fieldset>
  );
}

/** The "who should we find" fields of a Daily ICP leads sheet, shared by the create dialog and the sheet page. */
export default function IcpFormFields({ values, onChange, idPrefix = "icp", workspaceId }: IcpFormFieldsProps) {
  const field = "h-10 max-sm:h-11";
  return (
    <div className="space-y-4">
      <Section title="Where to find leads" hint="Every day the sources that are on fill your daily number, people who know you first, then posts, then hiring.">
        <SourceRow
          id={`${idPrefix}-src-hiring`}
          title="Companies hiring for the role"
          hint="Companies posting jobs that show they need what you sell, and their decision makers."
          checked={values.useHiring !== false}
          onChange={(useHiring) => onChange({ useHiring })}
        />
        <SourceRow
          id={`${idPrefix}-src-posts`}
          title="People posting about the problem"
          hint="People who wrote a LinkedIn post this week about the problem you solve. Only decision makers whose headline names a company that fits."
          checked={!!values.usePosts}
          onChange={(usePosts) => onChange({ usePosts })}
        >
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-phrases`} className="text-sm font-medium">What they write</Label>
            <Input id={`${idPrefix}-phrases`} value={values.postPhrases ?? ""} onChange={(e) => onChange({ postPhrases: e.target.value })} placeholder="outbound is not working, need more qualified leads" className={field} />
            <p className="text-xs text-muted-foreground">Up to 5 phrases, separated by commas. A post must really say it, not just one of the words.</p>
            <ListChips value={values.postPhrases ?? ""} onChange={(postPhrases) => onChange({ postPhrases })} max={5} noun="phrases" />
          </div>
        </SourceRow>
        <SourceRow
          id={`${idPrefix}-src-champions`}
          title="People who know you and changed jobs"
          hint="People who replied to you or accepted your request whose LinkedIn headline now shows a new company that fits. They get a message, not a new connection request."
          checked={!!values.useChampions}
          onChange={(useChampions) => onChange({ useChampions })}
        />
      </Section>

      {values.useHiring !== false && <Section title="The buying signal" hint="The roles a company posts jobs for when it needs what you sell.">
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-jobs`} className="text-sm font-medium">Jobs that signal a buyer</Label>
          <JobRoleInput id={`${idPrefix}-jobs`} value={values.jobKeywords} onChange={(jobKeywords) => onChange({ jobKeywords })} workspaceId={workspaceId} placeholder="head of sales, sales director" className={field} />
          <p className="text-xs text-muted-foreground">
            Up to 5, separated by commas. A company hiring for one of these is working on the area you sell into.
          </p>
          <ListChips value={values.jobKeywords} onChange={(jobKeywords) => onChange({ jobKeywords })} max={5} noun="roles" />
        </div>
      </Section>}

      <Section title="The companies" hint="Narrow it down by size and industry. Both are optional.">
        <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-min`} className="text-sm font-medium">Fewest employees</Label>
            <Input id={`${idPrefix}-min`} inputMode="numeric" value={values.headcountMin} onChange={(e) => onChange({ headcountMin: e.target.value })} placeholder="10" className={`${field} tabular-nums`} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${idPrefix}-max`} className="text-sm font-medium">Most employees</Label>
            <Input id={`${idPrefix}-max`} inputMode="numeric" value={values.headcountMax} onChange={(e) => onChange({ headcountMax: e.target.value })} placeholder="200" className={`${field} tabular-nums`} />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-industries`} className="text-sm font-medium">Industries (optional)</Label>
          <Input id={`${idPrefix}-industries`} value={values.industries} onChange={(e) => onChange({ industries: e.target.value })} placeholder="software, marketing" className={field} />
          <ListChips value={values.industries} onChange={(industries) => onChange({ industries })} max={10} noun="sectors" />
        </div>
      </Section>

      <Section title="The people and the pace" hint="Who to contact at those companies, and how many new leads a day.">
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-titles`} className="text-sm font-medium">Decision maker titles (optional)</Label>
          <Input id={`${idPrefix}-titles`} value={values.titles} onChange={(e) => onChange({ titles: e.target.value })} placeholder="CEO, founder, head of sales" className={field} />
          <p className="text-xs text-muted-foreground">Leave empty for owners, CEOs, presidents, VPs and directors, most senior first.</p>
          <ListChips value={values.titles} onChange={(titles) => onChange({ titles })} max={12} noun="contacts" />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-target`} className="text-sm font-medium">New leads per day</Label>
          <Input id={`${idPrefix}-target`} inputMode="numeric" value={values.dailyTarget} onChange={(e) => onChange({ dailyTarget: e.target.value })} className={`${field} w-28 tabular-nums`} />
          <p className="text-xs text-muted-foreground">Between 1 and 50.</p>
        </div>
      </Section>
    </div>
  );
}
