import { AlertTriangle, Lock } from "lucide-react";
import type { AccountLike as LinkedinAccount } from "./sheet-model";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { StatusBadge } from "@/components/ds/StatusBadge";
import { SetupStep, InlineNotice, ImportProgress, importStateOf, statusChip } from "@/components/campaigns/targeting";
import { ACCOUNT_LOCKED_TYPES, formatSheetType, importPercent } from "./sheet-model";

export interface SettingsSheet {
  linkedin_account_id: string | null;
  lead_count: number;
  import_status: string | null;
  import_progress: number | null;
  import_target_count: number | null;
  import_last_error: string | null;
  created_at: string | null;
  updated_at: string | null;
}

const accountName = (a: LinkedinAccount) => a.name || a.linkedinEmail || "Unnamed Account";

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-sm font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** The Settings tab: which LinkedIn account the list uses (locked for the sync lists), then the facts about the list. */
export function SettingsTab({
  sheet,
  sheetType,
  accounts,
  selectedAccount,
  onAccountChange,
}: {
  sheet: SettingsSheet;
  sheetType: string;
  accounts: LinkedinAccount[];
  selectedAccount: LinkedinAccount | null;
  onAccountChange: (id: string) => void;
}) {
  const locked = ACCOUNT_LOCKED_TYPES.includes(sheetType);
  const chip = statusChip(sheet.import_status);
  const state = importStateOf(sheet.import_status);
  return (
    <div className="mx-auto grid max-w-4xl gap-4">
      <SetupStep title="LinkedIn account" description="The account this list searches and imports from.">
        <div className="space-y-3">
          {!selectedAccount && sheet.linkedin_account_id && (
            <InlineNotice tone="danger" title="Account not found">
              The linked account may have been deleted. Select a new account.
            </InlineNotice>
          )}
          {locked ? (
            <div className="flex items-center gap-2 rounded-lg border bg-muted/30 p-3 text-sm">
              {selectedAccount ? (
                <>
                  <span className="min-w-0 flex-1 truncate font-medium">{accountName(selectedAccount)}</span>
                  <StatusBadge tone="neutral" dot={false}>
                    <Lock aria-hidden className="size-3" /> Locked
                  </StatusBadge>
                </>
              ) : (
                <span className="text-muted-foreground">No account linked</span>
              )}
            </div>
          ) : (
            <div className="max-w-md space-y-1.5">
              <Label htmlFor="settings-account" className="text-sm font-medium">
                Account
              </Label>
              <Select value={sheet.linkedin_account_id || ""} onValueChange={onAccountChange}>
                <SelectTrigger id="settings-account" className="h-10 w-full max-sm:h-11">
                  <SelectValue placeholder="Select a LinkedIn account" />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((acc) => (
                    <SelectItem key={acc.id} value={acc.id}>
                      <span>{accountName(acc)}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      </SetupStep>

      <SetupStep title="About this list" description="Where it came from and how it is doing.">
        <div className="space-y-4">
          {sheet.import_status === "in_progress" && (
            <ImportProgress state="in_progress" imported={sheet.lead_count || 0} target={sheet.import_target_count ?? 100} percent={importPercent(sheet.lead_count, sheet.import_target_count)} />
          )}
          {state === "failed" && sheet.import_last_error && (
            <InlineNotice tone="danger" title="The last import failed">
              {sheet.import_last_error}
            </InlineNotice>
          )}
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
            <Fact label="Type">{formatSheetType(sheetType)}</Fact>
            <Fact label="People">{(sheet.lead_count || 0).toLocaleString()}</Fact>
            <Fact label="Import status">
              <StatusBadge tone={chip.tone} pulse={sheet.import_status === "in_progress"}>
                {chip.label}
              </StatusBadge>
            </Fact>
            {sheet.import_progress ? <Fact label="Import progress">{sheet.import_progress}%</Fact> : null}
            {sheet.created_at && <Fact label="Created">{new Date(sheet.created_at).toLocaleDateString()}</Fact>}
            {sheet.updated_at && <Fact label="Last updated">{new Date(sheet.updated_at).toLocaleDateString()}</Fact>}
          </dl>
          {!selectedAccount && !sheet.linkedin_account_id && !locked && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <AlertTriangle aria-hidden className="size-4" /> No account is linked to this list yet.
            </p>
          )}
        </div>
      </SetupStep>
    </div>
  );
}
