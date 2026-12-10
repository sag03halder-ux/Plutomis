"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, GitMerge, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { IDENTIFIER_LABELS, initials } from "@/components/crm/crm-format";
import { crmApi, type MergeProposal, type PersonDetail } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

const FIELD_LABELS: Record<string, string> = {
  full_name: "Name", first_name: "First name", last_name: "Last name", headline: "Headline", location: "Location", avatar_url: "Photo",
  profile_url: "Profile link", company_id: "Company", company_name: "Company name", primary_email: "Email", owner_user_id: "Owner",
};

/**
 * Merge a duplicate into this person. Two steps: pick the duplicate, then review what will move and confirm. Nothing
 * changes until the confirm; the server keeps enough to undo the merge for 30 days.
 */
export function MergeDialog({ person, open, onOpenChange }: { person: PersonDetail; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [proposal, setProposal] = useState<MergeProposal | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    if (!open) {
      setProposal(null);
      setSearch("");
    }
  }, [open]);

  const candidates = useQuery({
    queryKey: ["crm", workspaceId, "merge-candidates", debounced],
    queryFn: ({ signal }) => crmApi.listPeople({ filters: { q: debounced }, sort: { field: "name", dir: "asc" }, limit: 8 }, signal),
    enabled: open && !proposal && debounced.length >= 2,
  });

  const propose = useMutation({
    mutationFn: (mergedId: string) => crmApi.proposeMerge(person.id, mergedId),
    onSuccess: setProposal,
    onError: (e: Error) => toast.error("Could not preview the merge", { description: e.message }),
  });
  const apply = useMutation({
    mutationFn: () => crmApi.applyMerge(person.id, proposal!.merged.id, proposal!.token),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: queryKeys.crm.all(workspaceId) });
      onOpenChange(false);
      toast.success("People merged", {
        description: "You can undo this for 30 days.",
        action: { label: "Undo", onClick: () => crmApi.undoMerge(r.merge_id).then(() => { qc.invalidateQueries({ queryKey: queryKeys.crm.all(workspaceId) }); toast.success("Merge undone"); }).catch((e: Error) => toast.error("Could not undo", { description: e.message })) },
      });
    },
    onError: (e: Error) => toast.error("Could not merge", { description: e.message }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Merge a duplicate into {person.full_name}</DialogTitle>
          <DialogDescription>
            {proposal ? "Review what moves. This person keeps its own values wherever both have one." : "Search for the duplicate record. Its leads, tags, properties and history move to this person."}
          </DialogDescription>
        </DialogHeader>

        {!proposal ? (
          <Command shouldFilter={false} className="rounded-lg border">
            <CommandInput placeholder="Search by name, company or email" value={search} onValueChange={setSearch} />
            <CommandList>
              {debounced.length < 2 ? (
                <div className="py-6 text-center text-sm text-muted-foreground">Type at least two letters.</div>
              ) : candidates.isLoading ? (
                <div className="py-6 text-center text-sm text-muted-foreground">Searching...</div>
              ) : (
                <>
                  <CommandEmpty>No one found.</CommandEmpty>
                  <CommandGroup>
                    {candidates.data?.items.filter((c) => c.id !== person.id).map((c) => (
                      <CommandItem key={c.id} value={c.id} disabled={propose.isPending} onSelect={() => propose.mutate(c.id)}>
                        <Avatar className="size-6">{c.avatar_url && <AvatarImage src={c.avatar_url} alt="" />}<AvatarFallback className="text-[10px]">{initials(c.full_name)}</AvatarFallback></Avatar>
                        <span className="min-w-0 flex-1"><span className="block truncate text-sm">{c.full_name}</span><span className="block truncate text-xs text-muted-foreground">{c.headline ?? c.primary_email ?? c.company_name ?? ""}</span></span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        ) : (
          <div className="space-y-4 text-sm">
            <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
              <div className="min-w-0 flex-1"><p className="truncate font-medium">{proposal.merged.full_name}</p><p className="truncate text-xs text-muted-foreground">{proposal.merged.primary_email ?? proposal.merged.headline ?? "Duplicate"}</p></div>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1"><p className="truncate font-medium">{proposal.survivor.full_name}</p><p className="truncate text-xs text-muted-foreground">Kept</p></div>
            </div>
            <ul className="space-y-1 rounded-lg border p-3">
              <li>{proposal.moves.leads} lead{proposal.moves.leads === 1 ? "" : "s"} move over</li>
              <li>{proposal.moves.identifiers.length} identifier{proposal.moves.identifiers.length === 1 ? "" : "s"} move over ({proposal.moves.identifiers.map((i) => IDENTIFIER_LABELS[i.kind] ?? i.kind).join(", ") || "none"})</li>
              {proposal.moves.deals > 0 && <li>{proposal.moves.deals} deal{proposal.moves.deals === 1 ? "" : "s"} move over</li>}
              <li>{proposal.moves.tags} tag{proposal.moves.tags === 1 ? "" : "s"}, {proposal.moves.links} link{proposal.moves.links === 1 ? "" : "s"} and {proposal.moves.activity_events} timeline event{proposal.moves.activity_events === 1 ? "" : "s"} move over</li>
              <li>{proposal.moves.property_values_moved} property value{proposal.moves.property_values_moved === 1 ? "" : "s"} move over{proposal.moves.property_values_dropped > 0 ? `, ${proposal.moves.property_values_dropped} are dropped because ${person.full_name} already has one` : ""}</li>
            </ul>
            {proposal.fields.some((f) => f.filled_from_merged) && (
              <div className="space-y-1">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Filled in from the duplicate</p>
                <ul className="space-y-0.5">
                  {proposal.fields.filter((f) => f.filled_from_merged).map((f) => <li key={f.field}><span className="text-muted-foreground">{FIELD_LABELS[f.field] ?? f.field}:</span> {String(f.result)}</li>)}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {proposal ? (
            <>
              <Button variant="outline" onClick={() => setProposal(null)} disabled={apply.isPending}>Back</Button>
              <Button onClick={() => apply.mutate()} disabled={apply.isPending}>{apply.isPending ? <Loader2 className="animate-spin" /> : <GitMerge />} Merge people</Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
