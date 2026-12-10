"use client";

/**
 * "Save as list": the decision makers of the chosen funds become the people of a new list (source "VC funds"). The dialog asks for a name and the
 * LinkedIn account that will send, then says exactly what happened: how many people were added, and every person who could not be added because no
 * LinkedIn profile is on file, by name. Nothing is sent: a campaign is started from the list as usual.
 */
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { accountsApi } from "@/lib/api/accounts-api";
import { saveFundsAsList, type FundFilters, type SaveListResult } from "@/lib/api/fundraising-api";

export interface SaveTarget {
  /** a chosen set of funds, or every fund matching the filters (the server caps this at 300) */
  fundIds?: string[];
  filters?: FundFilters;
  /** what the person sees: "3 funds" */
  label: string;
  suggestedName: string;
}

export function SaveFundsDialog({ open, onOpenChange, target }: { open: boolean; onOpenChange: (o: boolean) => void; target: SaveTarget | null }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [result, setResult] = useState<SaveListResult | null>(null);

  const accounts = useQuery({
    queryKey: ["fundraising", workspaceId, "accounts"],
    enabled: open && !!workspaceId,
    queryFn: async () => {
      const { data, error } = await accountsApi.listLinkedInAccounts({ workspace_id: workspaceId! });
      if (error) throw new Error(error.message);
      return ((data as any[]) ?? []).filter((a) => a.status === "active" && a.workspace_id === workspaceId) as Array<{ id: string; account_name?: string; name?: string }>;
    },
  });

  useEffect(() => {
    if (open) {
      setName(target?.suggestedName ?? "");
      setResult(null);
    }
  }, [open, target?.suggestedName]);
  useEffect(() => {
    if (open && !accountId && accounts.data?.length === 1) setAccountId(accounts.data[0].id);
  }, [open, accountId, accounts.data]);

  const save = useMutation({
    mutationFn: () => saveFundsAsList({ name: name.trim(), linkedin_account_id: accountId || null, ...(target?.fundIds ? { fund_ids: target.fundIds } : { filters: target?.filters ?? {} }) }),
    onSuccess: async (r) => {
      setResult(r);
      await qc.invalidateQueries({ queryKey: ["lists", workspaceId] });
    },
  });

  const canSubmit = name.trim().length > 0 && !!accountId && !save.isPending;
  const label = (a: { id: string; account_name?: string; name?: string }) => a.account_name || a.name || a.id;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!save.isPending) onOpenChange(o); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        {result ? (
          <>
            <DialogHeader>
              <DialogTitle>List saved</DialogTitle>
              <DialogDescription>
                {result.added} {result.added === 1 ? "person" : "people"} from {result.funds} {result.funds === 1 ? "fund" : "funds"} {result.added === 1 ? "was" : "were"} added to "{result.name}". Nobody has been contacted.
              </DialogDescription>
            </DialogHeader>
            {result.duplicates > 0 && (
              <p className="text-sm text-muted-foreground">{result.duplicates} {result.duplicates === 1 ? "person is" : "people are"} at more than one of these funds and {result.duplicates === 1 ? "was" : "were"} added once.</p>
            )}
            {result.without_linkedin_total > 0 && (
              <InlineNotice tone="warning" title={`${result.without_linkedin_total} ${result.without_linkedin_total === 1 ? "person has" : "people have"} no LinkedIn profile on file`}>
                <p>They are not in the list, because a person in a list is found by their LinkedIn profile. Look them up yourself if you want to reach them:</p>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                  {result.without_linkedin.map((p, i) => <li key={`${p.name}-${i}`}>{p.name}, {p.fund}</li>)}
                </ul>
                {result.without_linkedin_total > result.without_linkedin.length && <p className="mt-1">and {result.without_linkedin_total - result.without_linkedin.length} more.</p>}
              </InlineNotice>
            )}
            <DialogFooter className="gap-2 sm:gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)} className="max-sm:h-11">Close</Button>
              <Button asChild className="max-sm:h-11"><Link to={`/lists/${result.lead_sheet_id}`}>Open the list</Link></Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (canSubmit) save.mutate(); }} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Save as list</DialogTitle>
              <DialogDescription>
                The partners and principals who write cheques at {target?.label ?? "these funds"} become the people of a new list. You start outreach from the list, nothing is sent now.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="fund-list-name">List name</Label>
              <Input id="fund-list-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={255} autoFocus className="max-sm:h-11" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fund-list-account">LinkedIn account that will reach out</Label>
              {accounts.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading your accounts</p>
              ) : accounts.isError ? (
                <InlineNotice tone="danger" title="Could not load your LinkedIn accounts" action={<Button type="button" variant="outline" size="sm" onClick={() => accounts.refetch()}>Retry</Button>}>
                  {(accounts.error as Error).message}
                </InlineNotice>
              ) : !accounts.data?.length ? (
                <InlineNotice tone="warning" title="No LinkedIn account connected">
                  Connect one first in <Link to="/accounts" className="underline">LinkedIn accounts</Link>, then save the list.
                </InlineNotice>
              ) : (
                <Select value={accountId} onValueChange={setAccountId}>
                  <SelectTrigger id="fund-list-account" className="max-sm:h-11"><SelectValue placeholder="Choose an account" /></SelectTrigger>
                  <SelectContent>{accounts.data.map((a) => <SelectItem key={a.id} value={a.id}>{label(a)}</SelectItem>)}</SelectContent>
                </Select>
              )}
            </div>
            {save.isError && (
              <InlineNotice tone="danger" title="Could not save the list">{(save.error as Error).message}</InlineNotice>
            )}
            <DialogFooter className="gap-2 sm:gap-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending} className="max-sm:h-11">Cancel</Button>
              <Button type="submit" disabled={!canSubmit} className="max-sm:h-11">
                {save.isPending && <Loader2 className="animate-spin" aria-hidden />} Save list
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
