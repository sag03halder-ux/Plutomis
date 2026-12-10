"use client";

/**
 * Every LinkedIn account on one screen: status, comments today, the week, the last comment and the last check. Open an account from its
 * row. Bulk: pause the selected accounts, or copy one account's settings to the others (the time saver for agencies). Copying never
 * turns anything on: accounts that had no settings are created paused, and an account that is running keeps running.
 */
import { useState } from "react";
import { Copy, Loader2, Pause } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusPill } from "@/components/campaigns/StatusPill";
import { AccountAvatar } from "./AccountAvatar";
import type { FeedAccountStatus } from "@/lib/api/engagement-api";
import { COPY_GROUPS, describeStrip, summarizeHours, type CopyGroup, type FeedForm } from "@/lib/engagement";
import { relativeTime } from "@/lib/campaign-list";

export interface OverviewAccount {
  id: string;
  name: string;
  headline: string;
  picture: string | null;
  settingsId: string | null;
  form: FeedForm;
  status: FeedAccountStatus | null;
}

interface Props {
  accounts: OverviewAccount[];
  onOpen: (accountId: string) => void;
  onPause: (accounts: OverviewAccount[]) => Promise<void>;
  onCopy: (sourceId: string, targetIds: string[], groups: CopyGroup[]) => Promise<void>;
}

export function AllAccountsOverview({ accounts, onOpen, onPause, onCopy }: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [source, setSource] = useState("");
  const [groups, setGroups] = useState<CopyGroup[]>(["targeting", "limit_hours", "voice"]);
  const allSelected = accounts.length > 0 && accounts.every((a) => selected.has(a.id));
  const someSelected = accounts.some((a) => selected.has(a.id));
  const chosen = accounts.filter((a) => selected.has(a.id));
  const runningChosen = chosen.filter((a) => a.settingsId && a.status?.is_active);
  const sources = accounts.filter((a) => a.settingsId);
  const targets = chosen.filter((a) => a.id !== source);
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const sourceAccount = accounts.find((a) => a.id === source);

  return (
    <div className="space-y-3">
      {selected.size > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/50 px-3 py-2" role="region" aria-label="Bulk actions">
          <span className="text-sm font-medium tabular-nums">{selected.size} selected</span>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5"
            disabled={busy || runningChosen.length === 0}
            onClick={async () => {
              setBusy(true);
              await onPause(runningChosen);
              setBusy(false);
              setSelected(new Set());
            }}
            title={runningChosen.length === 0 ? "None of the selected accounts is running" : undefined}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Pause className="size-3.5" />} Pause selected
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-8 gap-1.5"
            disabled={busy || sources.length === 0}
            onClick={() => {
              setSource((cur) => cur || sources.find((a) => !selected.has(a.id))?.id || sources[0]?.id || "");
              setCopyOpen(true);
            }}
          >
            <Copy className="size-3.5" /> Copy settings to selected
          </Button>
          <Button size="sm" variant="ghost" className="ml-auto h-8" onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Select accounts to pause them together or copy one account's settings to them.</p>
      )}

      {/* Table from 768px, cards below */}
      <div className="hidden rounded-lg border md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox checked={allSelected ? true : someSelected ? "indeterminate" : false} onCheckedChange={() => setSelected(allSelected ? new Set() : new Set(accounts.map((a) => a.id)))} aria-label="Select all accounts" />
              </TableHead>
              <TableHead>Account</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Today</TableHead>
              <TableHead className="text-right">Week</TableHead>
              <TableHead className="whitespace-nowrap">Last comment</TableHead>
              <TableHead className="hidden xl:table-cell">Last check</TableHead>
              <TableHead className="w-24">
                <span className="sr-only">Open</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {accounts.map((a) => {
              const view = describeStrip({ status: a.status, hoursText: summarizeHours(a.form.working_hours), timezone: a.form.schedule_timezone });
              return (
                <TableRow key={a.id} data-state={selected.has(a.id) ? "selected" : undefined}>
                  <TableCell>
                    <Checkbox checked={selected.has(a.id)} onCheckedChange={() => toggle(a.id)} aria-label={`Select ${a.name}`} />
                  </TableCell>
                  <TableCell className="max-w-[16rem]">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <AccountAvatar name={a.name} picture={a.picture} className="size-8" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{a.name}</p>
                        {a.headline && <p className="truncate text-xs text-muted-foreground">{a.headline}</p>}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    <StatusPill tone={view.tone}>{view.label}</StatusPill>
                  </TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{a.status ? `${a.status.comments_today} / ${a.status.daily_limit}` : <span className="text-muted-foreground">-</span>}</TableCell>
                  <TableCell className="text-right text-sm tabular-nums">{a.status ? a.status.week.posted : <span className="text-muted-foreground">-</span>}</TableCell>
                  <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{a.status?.last_comment_at ? relativeTime(a.status.last_comment_at) : "-"}</TableCell>
                  <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground xl:table-cell">{a.status?.last_checked_at ? relativeTime(a.status.last_checked_at) : "-"}</TableCell>
                  <TableCell className="text-right">
                    <Button variant="outline" size="sm" className="h-8" onClick={() => onOpen(a.id)}>
                      Open
                    </Button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <ul className="space-y-3 md:hidden" aria-label="Accounts">
        {accounts.map((a) => {
          const view = describeStrip({ status: a.status, hoursText: summarizeHours(a.form.working_hours), timezone: a.form.schedule_timezone });
          return (
            <li key={a.id} className="rounded-lg border bg-card p-4">
              <div className="flex items-start gap-3">
                <Checkbox className="mt-1" checked={selected.has(a.id)} onCheckedChange={() => toggle(a.id)} aria-label={`Select ${a.name}`} />
                <AccountAvatar name={a.name} picture={a.picture} className="size-9" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{a.name}</p>
                  <div className="mt-1">
                    <StatusPill tone={view.tone}>{view.label}</StatusPill>
                  </div>
                </div>
                <Button variant="outline" size="sm" className="h-9" onClick={() => onOpen(a.id)}>
                  Open
                </Button>
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-sm tabular-nums">
                <div>
                  <dt className="text-xs text-muted-foreground">Today</dt>
                  <dd>{a.status ? `${a.status.comments_today} / ${a.status.daily_limit}` : "-"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Week</dt>
                  <dd>{a.status ? a.status.week.posted : "-"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Last comment</dt>
                  <dd>{a.status?.last_comment_at ? relativeTime(a.status.last_comment_at) : "-"}</dd>
                </div>
              </dl>
            </li>
          );
        })}
      </ul>

      <Dialog open={copyOpen} onOpenChange={(o) => { if (!busy) setCopyOpen(o); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Copy settings</DialogTitle>
            <DialogDescription>Copy one account's settings to the accounts you selected. Nothing is turned on or off by copying.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="copy-source">Copy from</Label>
              <Select value={source} onValueChange={setSource}>
                <SelectTrigger id="copy-source">
                  <SelectValue placeholder="Choose an account" />
                </SelectTrigger>
                <SelectContent>
                  {sources.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">What to copy</legend>
              {COPY_GROUPS.map((g) => (
                <label key={g.value} className="flex cursor-pointer items-start gap-2.5 text-sm">
                  <Checkbox className="mt-0.5" checked={groups.includes(g.value)} onCheckedChange={(c) => setGroups((cur) => (c ? [...cur, g.value] : cur.filter((x) => x !== g.value)))} />
                  <span>
                    <span className="font-medium">{g.label}</span>
                    <span className="block text-xs text-muted-foreground">{g.hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <p className="text-sm text-muted-foreground">
              {targets.length === 0
                ? "Select at least one other account to copy to."
                : `To: ${targets.map((t) => t.name).join(", ")}. ${targets.some((t) => !t.settingsId) ? "Accounts without settings get them, paused. " : ""}Their other settings stay as they are.`}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCopyOpen(false)} disabled={busy}>
              Cancel
            </Button>
            <Button
              disabled={busy || !sourceAccount || targets.length === 0 || groups.length === 0}
              onClick={async () => {
                setBusy(true);
                await onCopy(source, targets.map((t) => t.id), groups);
                setBusy(false);
                setCopyOpen(false);
                setSelected(new Set());
              }}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : null} Copy settings
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
