"use client";

/**
 * OrgSwitcher — Phase 4 frontend.
 *
 * Dropdown that lists all orgs the user belongs to (from /me.organizations).
 * Switching calls authClient.organization.setActive() and refreshes.
 *
 * Only renders when the user has >1 org membership. Hidden otherwise.
 */

import { useState } from "react";
import { Check, ChevronsUpDown, Loader2, Building2 } from "lucide-react";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/contexts/AuthContext";
import { organization } from "@/lib/auth-client";

export function OrgSwitcher() {
  const { user, refreshUser } = useAuth();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);

  const orgs = (user as any)?.organizations ?? [];
  const activeOrgId = (user as any)?.active_organization_id ?? null;

  // Only show if user has multiple orgs
  if (!orgs || orgs.length < 2) return null;

  const current = orgs.find((o: any) => o.id === activeOrgId) ?? orgs[0];

  const handleSwitch = async (orgId: string) => {
    if (orgId === activeOrgId) {
      setOpen(false);
      return;
    }
    setSwitching(true);
    try {
      const { error } = await organization.setActive(orgId);
      if (error) {
        throw new Error(error.message ?? "Failed to switch organization");
      }
      toast.success("Organization switched");
      // Refresh /me so new tenant.orgId is in context
      await refreshUser();
      // Force a reload so all org-scoped queries refetch
      window.location.reload();
    } catch (err: any) {
      toast.error(err.message ?? "Failed to switch organization");
    } finally {
      setSwitching(false);
      setOpen(false);
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-2"
          disabled={switching}
        >
          {switching ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Building2 className="h-4 w-4" />
          )}
          <span className="hidden sm:inline">{current?.name ?? "Select org"}</span>
          <ChevronsUpDown className="h-3 w-3 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel>Your organizations</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {orgs.map((o: any) => (
          <DropdownMenuItem
            key={o.id}
            onClick={() => handleSwitch(o.id)}
            className="flex items-center justify-between"
          >
            <div className="flex flex-col">
              <span className="font-medium">{o.name}</span>
              <span className="text-xs text-muted-foreground">{o.slug}</span>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant="outline" className="text-xs capitalize">
                {o.role}
              </Badge>
              {o.id === activeOrgId && <Check className="h-4 w-4 text-primary" />}
            </div>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
