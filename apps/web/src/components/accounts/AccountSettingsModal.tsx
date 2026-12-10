"use client";

import { useMemo, useState } from "react";
import { Check, Copy, Gauge, Info, KeyRound, RefreshCw, RotateCcw, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { KeyValueList } from "@/components/ds";
import { clampLimit } from "@plutomis/shared-constants";
import { accountsApi } from "@/lib/api/accounts-api";
import { linkedInView } from "./account-view";
import { formatDate, formatRelative, mapLinkedInAccount, startingWeeklyLimits } from "./accounts-model";
import { AccountAvatar, StatusPill } from "./AccountParts";
import { ConfirmPrompt } from "./ConfirmPrompt";
import { LimitField } from "./LimitField";
import { LimitPresets, type PresetOption } from "./LimitPresets";
import { PacingControls } from "./PacingControls";
import { SafetyNoteBox } from "./SafetyNoteBox";
import { SettingsShell, type ShellTab } from "./SettingsShell";
import {
  DEFAULT_DELAYS,
  KIND_COPY,
  KIND_KEY,
  LINKEDIN_KINDS,
  PRESET_COPY,
  PRESET_IDS,
  SLIDER_STEP,
  linkedInNeedsRiskConfirm,
  linkedInPreset,
  linkedInSafetyNote,
  matchingPreset,
  perDayEstimate,
  raisedBeyondSafe,
  resolveDelays,
  safeCeiling,
  sameDelays,
  sameWeekly,
  type LinkedInKind,
  type PresetId,
  type WeeklyLimits,
} from "./limits-model";
import type { LinkedInDelays, LinkedInRow } from "./types";
import { LIMITS } from "@plutomis/shared-constants";

type Tab = "limits" | "pacing" | "about";
type Mode = PresetId | "custom";

const TABS: ShellTab[] = [
  { id: "limits", label: "Limits", icon: SlidersHorizontal },
  { id: "pacing", label: "Pacing", icon: Gauge },
  { id: "about", label: "About", icon: Info },
];

function presetLines(id: PresetId): string[] {
  const p = linkedInPreset(id);
  return LINKEDIN_KINDS.map((k) => `${p[k]} ${KIND_COPY[k].short}`);
}

/**
 * Settings for one LinkedIn account. The same three things the old dialog set (weekly connection, message and InMail limits, and the
 * waits between actions), presented as presets plus custom sliders, with a safety note. Nothing is sent until Save changes.
 */
export function AccountSettingsModal({
  account,
  onClose,
  onSaved,
  onReconnect,
  onRefresh,
  onDisconnect,
  refreshing,
}: {
  account: LinkedInRow;
  onClose: () => void;
  onSaved: (updated: LinkedInRow) => void;
  onReconnect: (account: LinkedInRow) => void;
  onRefresh: (account: LinkedInRow) => void;
  onDisconnect: (account: LinkedInRow) => void;
  refreshing: boolean;
}) {
  const view = useMemo(() => linkedInView(account), [account]);
  const initialLimits = useMemo(() => startingWeeklyLimits(account), [account]);
  const initialDelays = useMemo(() => resolveDelays(account.delays), [account]);

  const [tab, setTab] = useState<Tab>("limits");
  const [limits, setLimits] = useState<WeeklyLimits>(initialLimits);
  const [delays, setDelays] = useState<LinkedInDelays>(initialDelays);
  const [mode, setMode] = useState<Mode>(matchingPreset(initialLimits) ?? "custom");
  const [saving, setSaving] = useState(false);
  const [confirmRisk, setConfirmRisk] = useState(false);

  const dirty = !sameWeekly(limits, initialLimits) || !sameDelays(delays, initialDelays);
  const note = linkedInSafetyNote(limits);
  const checked: Mode = mode === "custom" ? "custom" : matchingPreset(limits) ?? "custom";

  const options: PresetOption<Mode>[] = [
    ...PRESET_IDS.map((id) => ({ id, name: PRESET_COPY[id].name, blurb: PRESET_COPY[id].blurb, lines: presetLines(id) })),
    { id: "custom" as const, name: "Custom", blurb: "Set each limit yourself with the sliders.", lines: [], wide: true },
  ];

  const choose = (id: Mode) => {
    setMode(id);
    if (id !== "custom") setLimits(linkedInPreset(id));
  };

  const setOne = (k: LinkedInKind, v: number) => {
    setMode("custom");
    setLimits((prev) => ({ ...prev, [k]: v }));
  };

  const resetToDefaults = () => {
    setLimits(linkedInPreset("balanced"));
    setDelays({ ...DEFAULT_DELAYS });
    setMode("balanced");
  };

  const save = async () => {
    if (!account.account_id) {
      toast.error("Could not save settings", { description: "This account has no LinkedIn id yet. Refresh it and try again." });
      return;
    }
    setSaving(true);
    try {
      const { data, error } = await accountsApi.updateLinkedInAccount({
        account_id: account.account_id,
        weekly_connection_limit: clampLimit(KIND_KEY.connection, limits.connection),
        weekly_message_limit: clampLimit(KIND_KEY.message, limits.message),
        weekly_inmail_limit: clampLimit(KIND_KEY.inmail, limits.inmail),
        ...delays,
      });
      if (error) {
        toast.error("Failed to save settings", { description: error.message });
      } else {
        toast.success("Settings saved");
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        if (data) onSaved(mapLinkedInAccount((data as any) ?? {}));
        onClose();
      }
    } catch (err) {
      toast.error("Failed to save settings", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setSaving(false);
    }
  };

  const onSaveClick = () => {
    if (!dirty) return;
    if (linkedInNeedsRiskConfirm(initialLimits, limits)) setConfirmRisk(true);
    else void save();
  };

  const raised = raisedBeyondSafe(initialLimits, limits);

  return (
    <>
      <SettingsShell
        name={account.account_name}
        subtitle={view.subtitle}
        avatar={<AccountAvatar view={view} />}
        pill={<StatusPill view={view} />}
        tabs={TABS}
        tab={tab}
        onTab={(t) => setTab(t as Tab)}
        dirty={dirty}
        saving={saving}
        onSave={onSaveClick}
        onClose={onClose}
        footerLeft={
          <Button variant="ghost" size="sm" className="h-8 px-2 text-muted-foreground" onClick={resetToDefaults} disabled={saving}>
            <RotateCcw className="size-3.5" />
            <span className="hidden sm:inline">Reset to defaults</span>
            <span className="sm:hidden">Reset</span>
          </Button>
        }
      >
        {({ requestLeave }) => (
          <>
            {tab === "limits" && (
              <div className="flex flex-col gap-5">
                <div>
                  <h2 className="text-sm font-semibold">How much can this account do each week?</h2>
                  <p className="mt-1 text-sm text-muted-foreground">Pick a pace. Campaigns never go past these numbers. Weekly limits are split evenly across the days.</p>
                </div>
                <LimitPresets label="Weekly pace" options={options} value={checked} onChange={choose} />
                <SafetyNoteBox note={note} />
                {checked === "custom" && (
                  <div className="flex flex-col gap-3">
                    {LINKEDIN_KINDS.map((k) => {
                      const key = KIND_KEY[k];
                      return (
                        <LimitField
                          key={k}
                          title={KIND_COPY[k].title}
                          unitText="a week"
                          value={limits[k]}
                          onChange={(v) => setOne(k, v)}
                          min={LIMITS[key].min}
                          max={LIMITS[key].max}
                          step={SLIDER_STEP}
                          clamp={(n) => clampLimit(key, n)}
                          note={`About ${perDayEstimate(limits[k])} a day`}
                        />
                      );
                    })}
                  </div>
                )}
                <p className="text-xs text-muted-foreground">Daily limits are counted in UTC and reset at midnight UTC.</p>
              </div>
            )}

            {tab === "pacing" && (
              <div className="flex flex-col gap-4">
                <div>
                  <h2 className="text-sm font-semibold">How long to wait between actions</h2>
                  <p className="mt-1 text-sm text-muted-foreground">A random wait inside each range, so actions are not sent in a perfectly even rhythm.</p>
                </div>
                <PacingControls delays={delays} weekly={limits} onChange={(field, v) => setDelays((d) => ({ ...d, [field]: v }))} />
              </div>
            )}

            {tab === "about" && <AboutPanel account={account} refreshing={refreshing} onReconnect={() => requestLeave(() => onReconnect(account))} onRefresh={() => onRefresh(account)} onDisconnect={() => requestLeave(() => { onClose(); onDisconnect(account); })} />}
          </>
        )}
      </SettingsShell>

      <ConfirmPrompt open={confirmRisk} title="Save a higher limit?" cancelLabel="Go back" confirmLabel="Save higher limit" busy={saving} onCancel={() => setConfirmRisk(false)} onConfirm={() => { setConfirmRisk(false); void save(); }}>
        <p>
          You are raising{" "}
          {raised.map((k, i) => (
            <span key={k}>
              {i > 0 && (i === raised.length - 1 ? " and " : ", ")}
              {KIND_COPY[k].noun} from {initialLimits[k]} to {limits[k]} a week
            </span>
          ))}
          . The usual range is up to {safeCeiling(KIND_KEY.connection)} a week.
        </p>
        <p>LinkedIn may restrict an account that sends a lot. This is guidance, not a measurement of your account. You can lower the limits again at any time.</p>
      </ConfirmPrompt>
    </>
  );
}

function CopyId({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not copy", { description: "Select the id and copy it by hand." });
    }
  };
  return (
    <span className="inline-flex items-center gap-2">
      <code className="break-all rounded bg-muted px-1.5 py-0.5 text-xs">{value}</code>
      <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={copy} aria-label="Copy account id">
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </span>
  );
}

function AboutPanel({ account, refreshing, onReconnect, onRefresh, onDisconnect }: { account: LinkedInRow; refreshing: boolean; onReconnect: () => void; onRefresh: () => void; onDisconnect: () => void }) {
  const canReconnect = account.status === "active" || account.status === "reauth_required" || account.status === "inactive";
  return (
    <div className="flex flex-col gap-6">
      <KeyValueList
        items={[
          { label: "Connected since", value: formatDate(account.created_at) },
          { label: "Last activity", value: formatRelative(account.last_activity) },
          { label: "Plan", value: account.is_premium ? "LinkedIn Premium" : "Free LinkedIn" },
          { label: "Connections", value: account.connections_count ? account.connections_count.toLocaleString() : undefined },
          { label: "Location", value: account.location },
          { label: "Workspace", value: account.workspace_name },
          { label: "Account id", value: account.account_id ? <CopyId value={account.account_id} /> : undefined, hint: "Not available yet" },
        ]}
      />
      <div className="flex flex-col gap-3 border-t pt-5">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={refreshing ? "size-4 animate-spin" : "size-4"} />
            Refresh from LinkedIn
          </Button>
          {canReconnect && (
            <Button variant="outline" size="sm" onClick={onReconnect}>
              <KeyRound className="size-4" />
              {account.status === "active" ? "Reconnect or add permissions" : "Sign in again"}
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">Reconnect also grants extra permissions, for example Sales Navigator, to an account that is already connected.</p>
      </div>
      <div className="flex flex-col gap-2 rounded-lg border border-danger/30 p-4">
        <h3 className="text-sm font-semibold">Disconnect this account</h3>
        <p className="text-sm text-muted-foreground">Plutomis stops sending from it and removes it from your workspace. Campaigns that send from this account are paused.</p>
        <Button variant="outline" size="sm" className="self-start border-danger/40 text-danger-fg hover:bg-danger-bg hover:text-danger-fg" onClick={onDisconnect}>
          <Trash2 className="size-4" />
          Disconnect account
        </Button>
      </div>
    </div>
  );
}
