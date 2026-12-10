/** Small pieces every agency screen shares: the settings switch, the ownership notice, the "agency mode is off" state and the client picker. */
import { useState } from "react";
import { Building2, Settings2, UserRound } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState, Tag } from "@/components/ds";
import { timeAgo } from "@/components/crm/crm-format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { RecruitError } from "@/components/recruit/RecruitBits";
import { useRecruitAgency } from "@/hooks/useRecruitAgency";
import { isAgencyOff } from "@/lib/api/recruit-agency-api";
import { useClients, useMemberNames, useSetAgencyMode } from "./agency-hooks";

/** The Recruit settings: "This workspace is a recruitment agency". Everyone can read it; owners and admins change it. */
export function AgencySettingsButton() {
  const [open, setOpen] = useState(false);
  const { agency, canChange, loading } = useRecruitAgency();
  const set = useSetAgencyMode();
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} className="max-sm:h-11" aria-label="Recruit settings"><Settings2 aria-hidden /> <span className="max-sm:sr-only">Settings</span></Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Recruit settings</DialogTitle>
            <DialogDescription>How this workspace uses Recruit.</DialogDescription>
          </DialogHeader>
          <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
            <div className="space-y-1">
              <Label htmlFor="agency-mode" className="text-sm font-medium">This workspace is a recruitment agency</Label>
              <p className="text-sm text-muted-foreground">Adds clients with fee terms, one talent pool across jobs, shortlists you share with clients, client stages, placements and fees, and Find clients.</p>
              <p className="text-xs text-muted-foreground">Turning it off hides these and keeps everything. Pipelines go back to the in-house stages; no stage is changed.</p>
            </div>
            <Switch id="agency-mode" checked={agency} disabled={!canChange || loading || set.isPending} onCheckedChange={(v) => set.mutate(v)} />
          </div>
          {!canChange && !loading && <p className="text-sm text-muted-foreground" role="status">Only a workspace owner or admin can change this.</p>}
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The ownership warning: someone else owns this person or client. A warning, never a block: the work goes ahead, and the owner (or an admin) can hand
 * them over. `onReassign` shows the "Give to me" button when the person may change the owner.
 */
export function OwnerNotice({ what, ownerId, touchedAt, canReassign, onReassign, busy }: { what: string; ownerId: string | null; touchedAt: string | null; canReassign?: boolean; onReassign?: (to: string) => void; busy?: boolean }) {
  const { nameOf, me, members } = useMemberNames();
  const [to, setTo] = useState<string>("");
  if (!ownerId || ownerId === me) {
    if (!canReassign || !onReassign) return null;
  }
  const mine = ownerId === me;
  return (
    <div className="space-y-2" data-testid="owner-notice">
      {!mine && ownerId && (
        <InlineNotice tone="warning" title={`${nameOf(ownerId)} owns ${what}`}>
          {touchedAt ? `Last touched ${timeAgo(touchedAt)}. ` : ""}Check with them before you reach out, so the same person is not contacted twice.
        </InlineNotice>
      )}
      {mine && <p className="text-sm text-muted-foreground">You own {what}{touchedAt ? `, last touched ${timeAgo(touchedAt)}` : ""}.</p>}
      {canReassign && onReassign && (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={to} onValueChange={setTo}>
            <SelectTrigger className="h-9 w-56 max-sm:h-11" aria-label="Give to"><SelectValue placeholder="Give to a colleague" /></SelectTrigger>
            <SelectContent>{members.filter((m) => m.user_id !== ownerId).map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.user_id === me ? "You" : m.name}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" disabled={!to || busy} onClick={() => { onReassign(to); setTo(""); }} className="max-sm:h-11"><UserRound aria-hidden /> Change owner</Button>
        </div>
      )}
    </div>
  );
}

/** Agency mode, in search results: whether this person is already in the talent pool and whose they are. */
export function PoolOwnerTag({ pool }: { pool: { owner_id: string | null; last_touched_at: string | null } | null }) {
  const { me, nameOf } = useMemberNames();
  if (!pool) return null;
  if (!pool.owner_id || pool.owner_id === me) return <Tag>In your pool</Tag>;
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs" data-testid="pool-owner-tag">
      <UserRound className="size-3" aria-hidden /> {nameOf(pool.owner_id)}'s{pool.last_touched_at ? `, touched ${timeAgo(pool.last_touched_at)}` : ""}
    </span>
  );
}

/** A failed agency load: agency mode being off is a calm message with the switch, Recruit being off is Recruit's own message, anything else offers Retry. */
export function AgencyError({ error, what, onRetry }: { error: unknown; what: string; onRetry: () => void }) {
  if (isAgencyOff(error)) {
    return (
      <EmptyState
        icon={Building2}
        title="Agency mode is off"
        description="Clients, the talent pool, shortlists and placements are part of agency mode. A workspace owner or admin can turn it on in Recruit settings."
        className="rounded-xl border border-dashed py-14"
      />
    );
  }
  return <RecruitError error={error} what={what} onRetry={onRetry} />;
}

const NONE = "__none__";
/** Choose a client (or none). Lists the workspace's clients that are not inactive, plus the current one. */
export function ClientPicker({ id, value, onChange, disabled }: { id: string; value: string | null; onChange: (v: string | null) => void; disabled?: boolean }) {
  const clients = useClients({}, true);
  const list = (clients.data ?? []).filter((c) => c.status !== "inactive" || c.id === value);
  return (
    <Select disabled={disabled} value={value ?? NONE} onValueChange={(v) => onChange(v === NONE ? null : v)}>
      <SelectTrigger id={id} className="max-sm:h-11"><SelectValue placeholder={clients.isLoading ? "Loading clients" : "No client"} /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>No client (in-house role)</SelectItem>
        {list.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}
