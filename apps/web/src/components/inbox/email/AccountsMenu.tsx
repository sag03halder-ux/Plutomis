"use client";

import { Loader2Icon, MailIcon, RefreshCwIcon, Settings2Icon } from "lucide-react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useSyncInboxAccount, useUpdateInboxAccount } from "@/hooks/useEmailInbox";
import type { InboxAccount } from "@/lib/api/email-inbox-api";
import { formatThreadTime } from "@/lib/email-inbox";

interface Props {
  accounts: InboxAccount[];
  accountId: string | "all";
  onAccount: (id: string | "all") => void;
}

/** Which mailbox the list shows, and the settings of each: shared to the workspace, on or off, what to bring in, sync now. */
export function AccountsMenu({ accounts, accountId, onAccount }: Props) {
  const update = useUpdateInboxAccount();
  const sync = useSyncInboxAccount();
  return (
    <div className="space-y-1">
      {accounts.length > 1 && (
        <Select value={accountId} onValueChange={(v) => onAccount(v)}>
          <SelectTrigger className="h-8 text-xs" aria-label="Show mail from"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All mailboxes</SelectItem>
            {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{a.email_address}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="h-8 w-full justify-start text-muted-foreground">
            <Settings2Icon className="mr-2 size-4" />
            Mailboxes
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" side="top" className="w-80 space-y-3 p-3">
          {accounts.length === 0 && <p className="text-sm text-muted-foreground">No mailboxes yet.</p>}
          {accounts.map((a) => (
            <div key={a.id} className="space-y-2 rounded-md border p-2.5">
              <div className="flex items-start gap-2">
                <MailIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{a.email_address}</p>
                  <p className="text-xs text-muted-foreground">
                    {a.kind === "unipile" ? "Connected" : "IMAP"} · {a.mine ? "yours" : a.owner?.name ?? "teammate"}
                    {a.last_synced_at ? ` · synced ${formatThreadTime(a.last_synced_at)} ago` : ""}
                  </p>
                </div>
                {a.status !== "active" && <Badge variant="outline" className="h-5 px-1.5 text-[10px] capitalize">{a.status}</Badge>}
              </div>
              {a.last_error && <p className="text-xs text-destructive">{a.last_error}</p>}
              {a.can_manage ? (
                <div className="space-y-2 text-sm">
                  <label className="flex items-center justify-between gap-2">
                    <span>Share with the workspace</span>
                    <Switch checked={a.shared} onCheckedChange={(v) => update.mutate({ id: a.id, patch: { shared: v } })} aria-label={`Share ${a.email_address} with the workspace`} />
                  </label>
                  <label className="flex items-center justify-between gap-2">
                    <span>Bring in new mail</span>
                    <Switch checked={a.enabled} onCheckedChange={(v) => update.mutate({ id: a.id, patch: { enabled: v } })} aria-label={`Bring in mail from ${a.email_address}`} />
                  </label>
                  <div className="flex items-center justify-between gap-2">
                    <span>What to keep</span>
                    <Select value={a.scope} onValueChange={(v) => update.mutate({ id: a.id, patch: { scope: v } })}>
                      <SelectTrigger className="h-8 w-40 text-xs" aria-label="What to keep"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All mail</SelectItem>
                        <SelectItem value="leads_only">Only mail with leads</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{a.shared ? "Shared with the workspace by its owner." : "Private."}</p>
              )}
              {a.can_send && (
                <Button type="button" variant="outline" size="sm" className="h-8 w-full" disabled={sync.isPending && sync.variables === a.id} onClick={() => sync.mutate(a.id)}>
                  {sync.isPending && sync.variables === a.id ? <Loader2Icon className="mr-2 size-3.5 animate-spin" /> : <RefreshCwIcon className="mr-2 size-3.5" />}
                  Sync the last 7 days
                </Button>
              )}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">
            Add or fix a mailbox in <Link to="/accounts" className="underline underline-offset-2">Accounts</Link>.
          </p>
        </PopoverContent>
      </Popover>
    </div>
  );
}
