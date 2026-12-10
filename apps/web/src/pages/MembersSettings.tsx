"use client";

import { useState, useEffect, useCallback } from "react";
import { motion } from "motion/react";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/ds/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageLoader } from "@/components/PageLoader";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { WorkspacePicker } from "@/components/members/WorkspacePicker";
import { Checkbox } from "@/components/ui/checkbox";
import { inviteSeatOption, inviteWorkspaceProblem, orgErrorMessage, seatCell, seatMemberFor } from "@/components/org/org-model";
import { SeatStepper } from "@/components/org/SeatStepper";
import type { OrgSeats } from "@/lib/api/org-api";
import { toastOrgError, useAssignSeat, useOrgSeats, useUnassignSeat } from "@/hooks/useOrg";
import { toast } from "sonner";
import { Users, Shield, Plus, MoreHorizontal, Trash2, Mail, Loader2, FolderKanban, Armchair } from "lucide-react";
import { API_URL } from "@/lib/auth-api";
import { confirmDialog } from "@/lib/dialogs";

interface OrgMember {
  memberId: string;
  id?: string;
  role: "owner" | "admin" | "member";
  createdAt: string;
  email: string | null;
  name: string | null;
  full_name: string | null;
  image: string | null;
  avatar_url: string | null;
  /** Not sent by every server version; the seat of this row is matched by it when present, else by email. */
  userId?: string | null;
  // The API returns the JSON column as an array or a JSON string depending on the driver.
  assigned_workspace_ids?: string[] | string | null;
}

function parseWorkspaceIds(raw: OrgMember["assigned_workspace_ids"]): string[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

interface OrgMembersResponse {
  success: boolean;
  data: OrgMember[];
  meta?: {
    // true when the result is filtered (caller is admin or member, not owner/super_admin)
    isScopedView: boolean;
    callerRole: "owner" | "admin" | "member" | "super_admin";
  };
}

const roleColors: Record<string, string> = {
  owner: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
  admin: "bg-blue-500/10 text-blue-700 dark:text-blue-400",
  member: "bg-slate-500/10 text-slate-700 dark:text-slate-400",
};

export default function MembersSettings() {
  const { user } = useAuth();
  const { workspaces } = useWorkspace();
  const [members, setMembers] = useState<OrgMember[] | null>(null);
  const [meta, setMeta] = useState<OrgMembersResponse["meta"]>(undefined);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<"member" | "admin">("member");
  const [inviteWorkspaceIds, setInviteWorkspaceIds] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
  const [accessTarget, setAccessTarget] = useState<OrgMember | null>(null);
  const [accessWorkspaceIds, setAccessWorkspaceIds] = useState<string[]>([]);
  const [savingAccess, setSavingAccess] = useState(false);
  // Named seats: who has one, how many are free. Unknown (an older server) hides the seat parts and changes nothing else.
  const seatsQuery = useOrgSeats();
  const seats = seatsQuery.data ?? null;
  const assignSeat = useAssignSeat();
  const unassignSeat = useUnassignSeat();
  const [inviteAssignSeat, setInviteAssignSeat] = useState(false);
  const seatOption = inviteSeatOption(seats);
  // One place for the seat cell: its own column from tablet width up, under the member's name on a phone (never both in the page).
  const [wide, setWide] = useState(() => (typeof window === "undefined" || !window.matchMedia ? true : window.matchMedia("(min-width: 640px)").matches));
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(min-width: 640px)");
    const on = () => setWide(mq.matches);
    on();
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  const [seatBusyEmail, setSeatBusyEmail] = useState<string | null>(null);

  const isOwnerOrAdmin =
    (user as any)?.organization_role === "owner" ||
    (user as any)?.organization_role === "admin";

  // Privacy banner: visible to admins (not owners) and the regular 'member' role.
  // Owner + super_admin see everyone — no banner.
  // 'admin' sees only members they personally invited + pre-existing team members.
  // 'member' sees only themselves.
  const showPrivacyBanner = meta?.isScopedView === true;

  const fetchMembers = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/api/v1/org-members`, {
        credentials: "include",
      });
      const body = (await res.json()) as OrgMembersResponse;
      if (body?.success) {
        setMembers(body.data);
        setMeta(body.meta);
      } else {
        setMembers([]);
        setMeta(undefined);
      }
    } catch {
      setMembers([]);
      setMeta(undefined);
    }
  }, []);

  useEffect(() => {
    fetchMembers();
  }, [fetchMembers]);

  const sendInvite = async () => {
    if (!inviteEmail.trim()) {
      toast.error("Enter an email address");
      return;
    }
    const workspaceProblem = inviteWorkspaceProblem(inviteRole, inviteWorkspaceIds, workspaces.map((w) => w.id));
    if (workspaceProblem) {
      toast.error(workspaceProblem);
      return;
    }
    setInviting(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/orgs/current/invitations`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: inviteEmail.trim(),
          role: inviteRole,
          name: inviteName.trim() || undefined,
          workspace_ids: inviteWorkspaceIds,
          ...(seatOption.show && !seatOption.disabled ? { assign_seat: inviteAssignSeat } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok || !body.success) {
        throw Object.assign(new Error(body?.error?.message ?? "Failed to send invite"), { code: body?.error?.code ?? null });
      }
      if (body.data?.email_sent) {
        toast.success(`Invite sent to ${inviteEmail.trim()}`);
      } else {
        // The invitation exists but the email didn't go out: hand the admin the link.
        const link: string | undefined = body.data?.invite_url;
        let copied = false;
        if (link) {
          try {
            await navigator.clipboard.writeText(link);
            copied = true;
          } catch {
            // Clipboard can be blocked; the link is still in the description below.
          }
        }
        toast.warning("Invite created, but the email couldn't be sent", {
          description: link
            ? `${copied ? "Link copied to your clipboard. " : ""}Share it with ${inviteEmail.trim()} directly: ${link}`
            : body.data?.email_error,
          duration: 15000,
        });
      }
      setInviteOpen(false);
      setInviteEmail("");
      setInviteName("");
      setInviteRole("member");
      setInviteWorkspaceIds([]);
      seatsQuery.refetch();
    } catch (err: any) {
      toast.error(orgErrorMessage(err, err?.message ?? "Failed to send invite"));
    } finally {
      setInviting(false);
    }
  };

  const openAccessDialog = (member: OrgMember) => {
    // Only the workspaces the signed-in user can see are editable; the rest are left alone server-side.
    const editable = new Set(workspaces.map((w) => w.id));
    setAccessWorkspaceIds(parseWorkspaceIds(member.assigned_workspace_ids).filter((id) => editable.has(id)));
    setAccessTarget(member);
  };

  const saveAccess = async () => {
    if (!accessTarget) return;
    setSavingAccess(true);
    try {
      const res = await fetch(`${API_URL}/api/v1/org-members/${accessTarget.memberId ?? accessTarget.id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assigned_workspace_ids: accessWorkspaceIds }),
      });
      const body = await res.json();
      if (!res.ok || !body.success) {
        throw new Error(body?.error?.message ?? "Failed to update workspace access");
      }
      toast.success("Workspace access updated");
      setAccessTarget(null);
      fetchMembers();
    } catch (err: any) {
      toast.error(err.message ?? "Failed to update workspace access");
    } finally {
      setSavingAccess(false);
    }
  };

  const removeMember = async (memberId: string) => {
    const ok = await confirmDialog({
      title: "Remove this member?",
      description: "They lose access to your workspaces and any seat they hold is released. The accounts they connected stay in your workspaces.",
      confirmLabel: "Remove member",
      destructive: true,
    });
    if (!ok) return;
    try {
      const res = await fetch(`${API_URL}/api/v1/org-members/${memberId}`, {
        method: "DELETE",
        credentials: "include",
      });
      const body = await res.json();
      if (!res.ok || !body.success) {
        throw new Error(body?.error?.message ?? "Failed to remove member");
      }
      toast.success("Member removed");
      fetchMembers();
    } catch (err: any) {
      toast.error(err.message ?? "Failed to remove member");
    }
  };

  const changeRole = async (memberId: string, role: "owner" | "admin" | "member") => {
    try {
      const res = await fetch(`${API_URL}/api/v1/org-members/${memberId}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      const body = await res.json();
      if (!res.ok || !body.success) {
        throw new Error(body?.error?.message ?? "Failed to change role");
      }
      toast.success("Role updated");
      fetchMembers();
    } catch (err: any) {
      toast.error(err.message ?? "Failed to change role");
    }
  };

  const rowSeat = (m: OrgMember) => {
    const found = seatMemberFor(seats, { userId: m.userId, email: m.email });
    if (found || !seats) return found;
    // a person who cannot manage seats gets no people list from the server, only their own seat: show it on their own row
    const mine = (user as any)?.email?.trim?.().toLowerCase();
    if (mine && m.email?.trim().toLowerCase() === mine) {
      const my = seats.my_seat;
      return { user_id: m.userId ?? "", name: m.name ?? null, email: m.email ?? null, role: "member", has_seat: my.has_seat, seats: my.seats, linkedin_accounts: my.linkedin_used, email_accounts: my.email_used } as any;
    }
    return null;
  };
  const seatCellFor = (m: OrgMember) => {
    const row = rowSeat(m);
    return (
      <SeatCell
        cell={seatCell(seats, row ?? (seats?.can_assign ? { has_seat: false, linkedin_accounts: 0, email_accounts: 0 } : null), (user as any)?.organization_role ?? "member")}
        seats={seats}
        member={row}
        name={m.full_name ?? m.name ?? m.email ?? "this person"}
        busy={seatBusyEmail === (m.email ?? "")}
        onSave={(quantity) => runSeat(m, (id) => assignSeat.mutateAsync({ userId: id, quantity }))}
      />
    );
  };
  const runSeat = async (m: OrgMember, fn: (userId: string) => Promise<unknown>) => {
    const row = rowSeat(m);
    const userId = row?.user_id ?? m.userId;
    if (!userId) return;
    setSeatBusyEmail(m.email ?? userId);
    try {
      await fn(userId);
    } catch (e) {
      toastOrgError(e);
    } finally {
      setSeatBusyEmail(null);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="space-y-6"
    >
      <PageHeader
        title="Members"
        description="Manage who has access to your organization."
        breadcrumb={[{ label: "Settings", to: "/settings" }, { label: "Members" }]}
        actions={
          isOwnerOrAdmin ? (
            <Button onClick={() => { setInviteAssignSeat(!seatOption.disabled && seatOption.show); setInviteOpen(true); }}>
              <Plus className="h-4 w-4 mr-1" />
              Invite member
            </Button>
          ) : undefined
        }
      />
      <Card>
        <CardContent className="pt-6">
          {showPrivacyBanner && (
            <div
              role="status"
              className="mb-4 flex items-start gap-3 rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-100"
              data-testid="members-privacy-banner"
            >
              <Shield className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <div>
                <p className="font-medium">
                  {meta?.callerRole === "member"
                    ? "You can only see yourself in this list."
                    : "You're seeing only members you invited plus existing team members."}
                </p>
                <p className="mt-1 text-xs opacity-90">
                  Members invited by other admins are private to them. The org
                  owner and super admins can see everyone.
                </p>
              </div>
            </div>
          )}
          {members === null ? (
            <PageLoader size="section" />
          ) : members.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Users className="h-12 w-12 mx-auto mb-3 opacity-30" />
              <p>No members yet. Invite your first teammate.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Role</TableHead>
                  {seats && wide && <TableHead>Seat</TableHead>}
                  {(wide || !seats) && <TableHead>Joined</TableHead>}
                  <TableHead className="w-12"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((m) => (
                  <TableRow key={m.memberId ?? m.id}>
                    <TableCell>
                      <div className="font-medium">{m.full_name ?? m.name ?? m.email}</div>
                      <div className="text-xs text-muted-foreground">{m.email}</div>
                      {/* on a phone the Seat column has no room: its state sits under the name instead */}
                      {seats && !wide && <div className="mt-1.5">{seatCellFor(m)}</div>}
                    </TableCell>
                    <TableCell>
                      <Badge className={roleColors[m.role] ?? ""} variant="secondary">
                        {m.role}
                      </Badge>
                    </TableCell>
                    {seats && wide && <TableCell>{seatCellFor(m)}</TableCell>}
                    {(wide || !seats) && (
                      <TableCell className="text-muted-foreground text-sm">
                        {new Date(m.createdAt).toLocaleDateString()}
                      </TableCell>
                    )}
                    <TableCell>
                      {isOwnerOrAdmin && m.role !== "owner" && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuLabel>Change role</DropdownMenuLabel>
                            <DropdownMenuItem onClick={() => changeRole(m.memberId ?? m.id!, "admin")}>
                              <Shield className="h-4 w-4 mr-2" />
                              Admin
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => changeRole(m.memberId ?? m.id!, "member")}>
                              <Users className="h-4 w-4 mr-2" />
                              Member
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={() => openAccessDialog(m)}>
                              <FolderKanban className="h-4 w-4 mr-2" />
                              Workspace access
                            </DropdownMenuItem>
                            {seats?.can_assign && rowSeat(m)?.has_seat && (
                              <DropdownMenuItem onClick={async () => {
                              const ok = await confirmDialog({
                                title: "Unassign this seat?",
                                description: "The accounts they connected keep working until they are disconnected.",
                                confirmLabel: "Unassign seat",
                                destructive: true,
                              });
                              if (ok) runSeat(m, (id) => unassignSeat.mutateAsync(id));
                            }}>
                                <Armchair className="h-4 w-4 mr-2" />
                                Unassign seat
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              className="text-destructive"
                              onClick={() => removeMember(m.memberId ?? m.id!)}
                            >
                              <Trash2 className="h-4 w-4 mr-2" />
                              Remove
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Invite a member</DialogTitle>
            <DialogDescription>
              They&apos;ll receive an email with a link to join your organization.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="invite-email">Email</Label>
              <Input
                id="invite-email"
                type="email"
                placeholder="teammate@example.com"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="invite-name">Full name (optional)</Label>
              <Input
                id="invite-name"
                placeholder="Jane Doe"
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
              />
            </div>
            <div>
              <Label>Role</Label>
              <div className="flex gap-2 mt-1">
                <Button
                  type="button"
                  variant={inviteRole === "member" ? "default" : "outline"}
                  onClick={() => setInviteRole("member")}
                >
                  Member
                </Button>
                <Button
                  type="button"
                  variant={inviteRole === "admin" ? "default" : "outline"}
                  onClick={() => setInviteRole("admin")}
                >
                  Admin
                </Button>
              </div>
            </div>
            {seatOption.show && (
              <div className="flex items-start gap-3 rounded-md border p-3" data-testid="invite-seat">
                <Checkbox id="invite-seat" checked={inviteAssignSeat && !seatOption.disabled} disabled={seatOption.disabled || inviting} onCheckedChange={(c) => setInviteAssignSeat(c === true)} className="mt-0.5" />
                <div>
                  <Label htmlFor="invite-seat">{seatOption.label}</Label>
                  {seatOption.note && <p className="mt-0.5 text-xs text-muted-foreground">{seatOption.note}</p>}
                </div>
              </div>
            )}
            <div>
              <Label>Workspace access</Label>
              <p className="mb-1 text-xs text-muted-foreground">{inviteRole === "member" ? "Choose which workspaces they can open. A member needs at least one." : "Admins can open every workspace."}</p>
              <WorkspacePicker
                idPrefix="invite-ws"
                workspaces={workspaces}
                selectedIds={inviteWorkspaceIds}
                onChange={setInviteWorkspaceIds}
                disabled={inviting}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setInviteOpen(false)} disabled={inviting}>
              Cancel
            </Button>
            <Button onClick={sendInvite} disabled={inviting}>
              {inviting ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Mail className="h-4 w-4 mr-1" />}
              Send invite
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={accessTarget !== null} onOpenChange={(open) => !open && setAccessTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Workspace access</DialogTitle>
            <DialogDescription>
              Choose which of your workspaces {accessTarget?.full_name ?? accessTarget?.name ?? accessTarget?.email} can open.
            </DialogDescription>
          </DialogHeader>
          <WorkspacePicker
            idPrefix="access-ws"
            workspaces={workspaces}
            selectedIds={accessWorkspaceIds}
            onChange={setAccessWorkspaceIds}
            disabled={savingAccess}
          />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAccessTarget(null)} disabled={savingAccess}>
              Cancel
            </Button>
            <Button onClick={saveAccess} disabled={savingAccess}>
              {savingAccess && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </motion.div>
  );
}


/** The Seat cell of a row: assigned (a chip with how many seats, and what is connected), Assign seat (a stepper), "No seats available" (owners also get Buy seats), or a plain no seat. */
function SeatCell({
  cell,
  seats,
  member,
  name,
  busy,
  onSave,
}: {
  cell: ReturnType<typeof seatCell>;
  seats: OrgSeats | null;
  member: { seats?: number; has_seat: boolean } | null;
  name: string;
  busy: boolean;
  onSave: (quantity: number) => void;
}) {
  if (cell.kind === "unknown") return <span className="text-sm text-muted-foreground">Unknown</span>;
  if (cell.kind === "assigned") {
    const chip = (
      <Badge variant="secondary" className="w-fit whitespace-nowrap bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">{cell.label}</Badge>
    );
    return (
      <div className="flex flex-col gap-0.5">
        {cell.change && seats ? (
          <SeatStepper seats={seats} member={member} name={name} busy={busy} onSave={onSave}>
            <button type="button" className="w-fit rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`${cell.label}. Change the number of seats for ${name}`}>
              {chip}
            </button>
          </SeatStepper>
        ) : (
          chip
        )}
        <span className="whitespace-nowrap text-xs text-muted-foreground">{cell.counts}</span>
      </div>
    );
  }
  if (cell.kind === "assign" && seats) {
    return (
      <SeatStepper seats={seats} member={member} name={name} busy={busy} onSave={onSave}>
        <Button variant="outline" size="sm" disabled={busy}>
          {busy && <Loader2 className="h-3 w-3 mr-1 animate-spin" />}
          {cell.label}
        </Button>
      </SeatStepper>
    );
  }
  if (cell.kind === "none-available") {
    return (
      <div className="flex flex-col items-start gap-0.5">
        <Button variant="outline" size="sm" disabled>{cell.label}</Button>
      </div>
    );
  }
  return <span className="text-sm text-muted-foreground">No seat</span>;
}
