"use client";

import { useMemo, useState } from "react";
import { Flame, Gauge, Info, Loader2, RefreshCw, Send, SlidersHorizontal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { KeyValueList } from "@/components/ds";
import { accountsApi } from "@/lib/api/accounts-api";
import type { EmailAccount } from "@/lib/api/accounts-api";
import { cn } from "@/lib/utils";
import { emailView, emailProviderLabel } from "./account-view";
import { formatDate, formatRelative, mapEmailAccount } from "./accounts-model";
import { AccountAvatar, StatusPill } from "./AccountParts";
import { ConfirmPrompt } from "./ConfirmPrompt";
import { LimitField } from "./LimitField";
import { LimitPresets, type PresetOption } from "./LimitPresets";
import { SafetyNoteBox } from "./SafetyNoteBox";
import { SettingsShell, type ShellTab } from "./SettingsShell";
import { EMAIL_DAILY, EMAIL_PRESET_COPY, EMAIL_WARMUP, PRESET_IDS, clampEmailDaily, emailNeedsRiskConfirm, emailPresetValue, emailSafetyNote, matchingEmailPreset, type PresetId } from "./limits-model";
import type { EmailRow } from "./types";

type Tab = "limits" | "pacing" | "sender" | "about";
type Mode = PresetId | "custom";
type SendState = "active" | "paused";

const TABS: ShellTab[] = [
  { id: "limits", label: "Limits", icon: SlidersHorizontal },
  { id: "pacing", label: "Pacing", icon: Gauge },
  { id: "sender", label: "Sender", icon: Send },
  { id: "about", label: "About", icon: Info },
];

const EMAIL_SHAPE = /.+@.+\..+/;

/**
 * Settings for one mailbox. Every field the old dialog had is here: display name, from address, daily send limit, status,
 * warmup and the IMAP override. Nothing is sent until Save changes.
 */
export function EmailSettingsModal({
  account,
  onClose,
  onSaved,
  onCheck,
  onDisconnect,
  checking,
}: {
  account: EmailRow;
  onClose: () => void;
  onSaved: (updated: EmailRow) => void;
  onCheck: (account: EmailRow) => void;
  onDisconnect: (account: EmailRow) => void;
  checking: boolean;
}) {
  const view = useMemo(() => emailView(account), [account]);
  const initialStatus: SendState = account.status === "active" ? "active" : "paused";

  const [tab, setTab] = useState<Tab>("limits");
  const [fromName, setFromName] = useState(account.name || "");
  const [fromEmail, setFromEmail] = useState(account.email_address);
  const [dailyLimit, setDailyLimit] = useState(account.daily_limit ?? EMAIL_DAILY.default);
  const [mode, setMode] = useState<Mode>(matchingEmailPreset(account.daily_limit ?? EMAIL_DAILY.default) ?? "custom");
  const [status, setStatus] = useState<SendState>(initialStatus);
  const [warmup, setWarmup] = useState(Boolean(account.warmup_enabled));
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState<number | "">(993);
  const [imapSecure, setImapSecure] = useState(true);
  const [saving, setSaving] = useState(false);
  const [confirmRisk, setConfirmRisk] = useState(false);

  const initialDaily = account.daily_limit ?? EMAIL_DAILY.default;
  const dirty =
    fromName !== (account.name || "") ||
    fromEmail !== account.email_address ||
    dailyLimit !== initialDaily ||
    status !== initialStatus ||
    warmup !== Boolean(account.warmup_enabled) ||
    imapHost !== "" ||
    imapPort !== 993 ||
    imapSecure !== true;

  const emailInvalid = !fromEmail || !EMAIL_SHAPE.test(fromEmail);
  const note = emailSafetyNote(dailyLimit);
  const checked: Mode = mode === "custom" ? "custom" : matchingEmailPreset(dailyLimit) ?? "custom";

  const options: PresetOption<Mode>[] = [
    ...PRESET_IDS.map((id) => ({ id, name: EMAIL_PRESET_COPY[id].name, blurb: EMAIL_PRESET_COPY[id].blurb, lines: [`${emailPresetValue(id)} a day`] })),
    { id: "custom" as const, name: "Custom", blurb: "Type or drag to any number you like.", lines: [], wide: true },
  ];

  const choose = (id: Mode) => {
    setMode(id);
    if (id !== "custom") setDailyLimit(emailPresetValue(id));
  };

  const save = async () => {
    setSaving(true);
    try {
      const payload: Parameters<typeof accountsApi.updateEmailAccount>[1] = {
        from_name: fromName,
        from_email: fromEmail,
        daily_limit: dailyLimit,
        warmup_enabled: warmup,
      };
      // A mailbox in an error state is neither on nor paused; its status is only sent when the person chose one.
      if (status !== initialStatus || account.status === "active" || account.status === "paused") payload.status = status;
      // Only send IMAP overrides if something was typed: keep what is stored otherwise.
      if (imapHost) {
        payload.imap_host = imapHost;
        if (typeof imapPort === "number") payload.imap_port = imapPort;
        payload.imap_secure = imapSecure;
      }
      const { data, error } = await accountsApi.updateEmailAccount(account.id, payload);
      if (error) {
        toast.error("Failed to save settings", { description: error.message });
      } else {
        toast.success("Settings saved");
        // The request helper hands back the account itself (the server's `data`), not `{ account }`.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const saved = ((data as any)?.account ?? data) as EmailAccount | null;
        if (saved?.id) {
          const mapped = mapEmailAccount(saved);
          if (mapped) onSaved(mapped);
        }
        onClose();
      }
    } catch (err) {
      toast.error("Failed to save settings", { description: err instanceof Error ? err.message : "Unknown error" });
    } finally {
      setSaving(false);
    }
  };

  const onSaveClick = () => {
    if (!dirty || emailInvalid) return;
    if (emailNeedsRiskConfirm(initialDaily, dailyLimit)) setConfirmRisk(true);
    else void save();
  };

  return (
    <>
      <SettingsShell
        name={account.name}
        subtitle={account.email_address}
        avatar={<AccountAvatar view={view} />}
        pill={<StatusPill view={view} />}
        tabs={TABS}
        tab={tab}
        onTab={(t) => setTab(t as Tab)}
        dirty={dirty}
        saving={saving}
        saveDisabled={emailInvalid}
        onSave={onSaveClick}
        onClose={onClose}
      >
        {({ requestLeave }) => (
          <>
            {tab === "limits" && (
              <div className="flex flex-col gap-5">
                <div>
                  <h2 className="text-sm font-semibold">How many emails can this mailbox send each day?</h2>
                  <p className="mt-1 text-sm text-muted-foreground">Pick a pace. Campaigns stop at this number for the day.</p>
                </div>
                <LimitPresets label="Daily pace" options={options} value={checked} onChange={choose} />
                <SafetyNoteBox note={note} />
                {checked === "custom" && (
                  <LimitField
                    title="Daily send limit"
                    unitText="a day"
                    value={dailyLimit}
                    onChange={(v) => {
                      setMode("custom");
                      setDailyLimit(v);
                    }}
                    min={EMAIL_DAILY.min}
                    max={EMAIL_DAILY.max}
                    step={EMAIL_DAILY.step}
                    clamp={clampEmailDaily}
                  />
                )}
                {warmup && <p className="text-sm text-muted-foreground">Warmup is on, so the daily limit is capped by the warmup schedule until it finishes.</p>}

                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 text-sm font-semibold">Sending</legend>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(
                      [
                        { id: "active", title: "On", body: "Sends campaign emails and follow-ups." },
                        { id: "paused", title: "Paused", body: "Skipped when emails are scheduled." },
                      ] as const
                    ).map((o) => (
                      <label key={o.id} className={cn("flex cursor-pointer items-start gap-3 rounded-lg border bg-card p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background", status === o.id && "border-primary bg-primary/5 ring-1 ring-primary")}>
                        <input type="radio" name="email-sending" className="sr-only" checked={status === o.id} onChange={() => setStatus(o.id)} />
                        <span aria-hidden className={cn("mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border", status === o.id ? "border-primary bg-primary" : "border-input")}>
                          {status === o.id && <span className="size-1.5 rounded-full bg-primary-foreground" />}
                        </span>
                        <span>
                          <span className="block text-sm font-medium">{o.title}</span>
                          <span className="block text-xs text-muted-foreground">{o.body}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                  {account.status === "error" && status === "paused" && <p className="text-xs text-muted-foreground">This mailbox last failed its check. Its status stays as it is unless you change this.</p>}
                </fieldset>
              </div>
            )}

            {tab === "pacing" && (
              <div className="flex flex-col gap-5">
                <div>
                  <h2 className="text-sm font-semibold">Warm up a new mailbox</h2>
                  <p className="mt-1 text-sm text-muted-foreground">A brand new mailbox that suddenly sends a lot can be flagged by mail providers. Warmup raises the daily limit slowly instead.</p>
                </div>
                <div className="flex items-start justify-between gap-4 rounded-lg border bg-card p-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <Flame aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <div>
                      <Label htmlFor="es-warmup" className="text-sm font-medium">
                        Warmup
                      </Label>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        Starts at {EMAIL_WARMUP.from} a day and rises to {EMAIL_WARMUP.to} a day over {EMAIL_WARMUP.days} days. Recommended for new inboxes.
                      </p>
                    </div>
                  </div>
                  <Switch id="es-warmup" checked={warmup} onCheckedChange={setWarmup} aria-label="Warmup" />
                </div>
                <p className="text-xs text-muted-foreground">While warmup is on, the daily limit is capped by the schedule above.</p>
              </div>
            )}

            {tab === "sender" && (
              <div className="flex flex-col gap-5">
                <div className="grid gap-4">
                  <div className="grid gap-1.5">
                    <Label htmlFor="es-fromName">Display name</Label>
                    <Input id="es-fromName" value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder="Sales Team" />
                    <p className="text-xs text-muted-foreground">What people see as the sender name.</p>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="es-fromEmail">From email</Label>
                    <Input id="es-fromEmail" type="email" value={fromEmail} onChange={(e) => setFromEmail(e.target.value)} aria-invalid={emailInvalid} aria-describedby="es-fromEmail-help" />
                    <p id="es-fromEmail-help" className={cn("text-xs", emailInvalid ? "text-danger-fg" : "text-muted-foreground")}>
                      {emailInvalid ? "Enter a full email address. " : ""}Must match the mailbox the SMTP credentials sign in to.
                    </p>
                  </div>
                </div>
                <details className="rounded-lg border bg-muted/30 px-4 py-3 text-sm">
                  <summary className="cursor-pointer select-none font-medium">Replies and Sent copies: IMAP server (optional)</summary>
                  <div className="mt-3 grid gap-3">
                    <p className="text-xs text-muted-foreground">Leave the host blank to keep the current setup. Change it only if you need a different mail host for reply tracking and Sent-folder copies.</p>
                    <div className="grid grid-cols-[1fr_6rem] items-end gap-2">
                      <div className="grid gap-1.5">
                        <Label htmlFor="es-imapHost">IMAP host</Label>
                        <Input id="es-imapHost" placeholder="imap.yourdomain.com (blank keeps the current one)" value={imapHost} onChange={(e) => setImapHost(e.target.value)} autoComplete="off" />
                      </div>
                      <div className="grid gap-1.5">
                        <Label htmlFor="es-imapPort">Port</Label>
                        <Input id="es-imapPort" type="number" min={1} max={65535} value={imapPort} onChange={(e) => setImapPort(e.target.value === "" ? "" : parseInt(e.target.value, 10))} />
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <input id="es-imapSecure" type="checkbox" checked={imapSecure} onChange={(e) => setImapSecure(e.target.checked)} className="size-4 rounded border-border" />
                      <Label htmlFor="es-imapSecure" className="cursor-pointer font-normal">
                        Use SSL/TLS (port 993 usually)
                      </Label>
                    </div>
                    <p className="text-xs italic text-muted-foreground">IMAP signs in with the same username and password as SMTP.</p>
                  </div>
                </details>
              </div>
            )}

            {tab === "about" && (
              <div className="flex flex-col gap-6">
                <KeyValueList
                  items={[
                    { label: "Address", value: account.email_address },
                    { label: "Provider", value: emailProviderLabel(account.provider) },
                    { label: "Connected since", value: formatDate(account.created_at) },
                    { label: "Last activity", value: formatRelative(account.last_sync) },
                    { label: "Reply tracking", value: account.imap_configured ? "On (IMAP is set up)" : "Off (no IMAP server)" },
                    { label: "Sent today", value: `${account.sent_today} of ${account.daily_limit}` },
                  ]}
                />
                <div className="flex flex-col gap-2 border-t pt-5">
                  <Button variant="outline" size="sm" className="self-start" onClick={() => onCheck(account)} disabled={checking}>
                    {checking ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
                    Check connection
                  </Button>
                  <p className="text-xs text-muted-foreground">Signs in to the mail server again to confirm the credentials still work.</p>
                </div>
                <div className="flex flex-col gap-2 rounded-lg border border-danger/30 p-4">
                  <h3 className="text-sm font-semibold">Disconnect this mailbox</h3>
                  <p className="text-sm text-muted-foreground">Plutomis stops sending from it and removes it from your workspace. Follow-ups that use it are skipped.</p>
                  <Button variant="outline" size="sm" className="self-start border-danger/40 text-danger-fg hover:bg-danger-bg hover:text-danger-fg" onClick={() => requestLeave(() => { onClose(); onDisconnect(account); })}>
                    <Trash2 className="size-4" />
                    Disconnect mailbox
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </SettingsShell>

      <ConfirmPrompt open={confirmRisk} title="Save a higher daily limit?" cancelLabel="Go back" confirmLabel="Save higher limit" busy={saving} onCancel={() => setConfirmRisk(false)} onConfirm={() => { setConfirmRisk(false); void save(); }}>
        <p>
          You are raising the daily send limit from {initialDaily} to {dailyLimit}. The usual range is up to {EMAIL_WARMUP.to} a day.
        </p>
        <p>Mail providers may flag or block a mailbox that sends a lot. This is guidance, not a measurement of your mailbox. You can lower it again at any time.</p>
      </ConfirmPrompt>
    </>
  );
}
