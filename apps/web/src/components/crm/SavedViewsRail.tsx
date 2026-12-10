"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bookmark, Lock, MoreHorizontal, Plus, Users } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type CrmObjectType, type ListFilters, type ListSort, type SavedView } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { useViews, useWorkspaceRole } from "@/hooks/useCrm";
import { cn } from "@/lib/utils";

interface Props {
  kind: Exclude<CrmObjectType, "deal">;
  activeViewId: string | null;
  onSelect: (view: SavedView | null) => void;
  /** What "save" stores: the current filters, columns and sort. */
  current: { filters: ListFilters; columns: string[]; sort: ListSort };
  dirty: boolean;
  /** Outreach: a lead sheet or campaign is selected (it is saved with the view). "All people" is only highlighted without one. */
  hasSelection?: boolean;
  /** What goes under the "All people" entry: the Lead sheets | Campaigns names of the Outreach view. */
  children?: ReactNode;
}

/**
 * The left rail of CRM People: the "All people" entry, the lead sheet or campaign names (Outreach view only, as `children`)
 * and the saved views. Selecting a saved view loads its filters, columns, sort and selection; + saves the current ones.
 */
export function SavedViewsRail({ kind, activeViewId, onSelect, current, dirty, hasSelection = false, children }: Props) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { data: views, isLoading, isError } = useViews(kind);
  const { canWrite } = useWorkspaceRole();
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<SavedView | null>(null);
  const [newName, setNewName] = useState("");
  const [visibility, setVisibility] = useState<"workspace" | "private">("workspace");
  const active = views?.find((v) => v.id === activeViewId) ?? null;

  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.crm.views(workspaceId, kind) });
  const create = useMutation({
    mutationFn: () => crmApi.createView({ object_type: kind, name: name.trim(), visibility, filters: current.filters, columns: current.columns, sort: current.sort }),
    onSuccess: (v) => {
      refresh();
      setSaveOpen(false);
      setName("");
      onSelect(v);
      toast.success("View saved");
    },
    onError: (e: Error) => toast.error("Could not save the view", { description: e.message }),
  });
  const rename = useMutation({
    mutationFn: (v: { id: string; name: string }) => crmApi.updateView(v.id, { name: v.name }),
    onSuccess: () => { refresh(); setRenaming(null); toast.success("View renamed"); },
    onError: (e: Error) => toast.error("Could not rename the view", { description: e.message }),
  });
  const update = useMutation({
    mutationFn: (id: string) => crmApi.updateView(id, { filters: current.filters, columns: current.columns, sort: current.sort }),
    onSuccess: () => { refresh(); toast.success("View updated"); },
    onError: (e: Error) => toast.error("Could not update the view", { description: e.message }),
  });
  const remove = useMutation({
    mutationFn: (id: string) => crmApi.deleteView(id),
    onSuccess: (_d, id) => { refresh(); if (id === activeViewId) onSelect(null); toast.success("View deleted"); },
    onError: (e: Error) => toast.error("Could not delete the view", { description: e.message }),
  });

  return (
    <aside aria-label="Views" className="min-w-0 space-y-1">
      <div className="flex items-center justify-between px-2 pb-1">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Views</h2>
        {canWrite && (
          <Button variant="ghost" size="icon" className="size-7" aria-label="Save current view" onClick={() => setSaveOpen(true)}>
            <Plus />
          </Button>
        )}
      </div>
      <button
        type="button"
        onClick={() => onSelect(null)}
        aria-current={!activeViewId && !hasSelection ? "true" : undefined}
        className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors", !activeViewId && !hasSelection ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground")}
      >
        <Users className="size-4 shrink-0" />
        {kind === "person" ? "All people" : "All companies"}
      </button>
      {children}
      {children && <div className="my-2 border-t" role="separator" />}
      {isLoading && (
        <div className="space-y-1.5 px-2 pt-1">
          <Skeleton className="h-6 w-full" />
          <Skeleton className="h-6 w-4/5" />
        </div>
      )}
      {isError && <p className="px-2 text-xs text-muted-foreground">Could not load views.</p>}
      {views?.map((v) => (
        <div key={v.id} className={cn("group flex items-center rounded-md transition-colors", v.id === activeViewId ? "bg-muted" : "hover:bg-muted/60")}>
          <button type="button" onClick={() => onSelect(v)} className={cn("flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left text-sm", v.id === activeViewId ? "font-medium" : "text-muted-foreground group-hover:text-foreground")}>
            {v.visibility === "private" ? <Lock className="size-4 shrink-0" /> : <Bookmark className="size-4 shrink-0" />}
            <span className="truncate">{v.name}</span>
          </button>
          {v.editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={`Options for ${v.name}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onSelect={() => { setRenaming(v); setNewName(v.name); }}>
                  Rename view
                </DropdownMenuItem>
                <DropdownMenuItem disabled={v.id !== activeViewId || !dirty} onSelect={() => update.mutate(v.id)}>
                  Update with current filters
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem className="text-red-600 focus:text-red-600 dark:text-red-400" onSelect={() => remove.mutate(v.id)}>
                  Delete view
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ))}
      {views && views.length === 0 && <p className="px-2 pt-1 text-xs text-muted-foreground">Save the filters you use often as a view.</p>}
      {active && dirty && canWrite && active.editable && <p className="px-2 pt-1 text-xs text-muted-foreground">Filters changed since this view was saved.</p>}

      <Dialog open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Save view</DialogTitle>
            <DialogDescription>Keeps the current filters, columns and sort{hasSelection ? ", and the selected lead sheet or campaign," : ""} so you can come back to them.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="view-name">Name</Label>
              <Input id="view-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} placeholder="For example, Warm leads at SaaS companies" />
            </div>
            <div className="space-y-1.5">
              <Label>Who can see it</Label>
              <Select value={visibility} onValueChange={(v) => setVisibility(v as "workspace" | "private")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="workspace">Everyone in the workspace</SelectItem>
                  <SelectItem value="private">Only me</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSaveOpen(false)}>Cancel</Button>
            <Button disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>Save view</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Rename view</DialogTitle>
            <DialogDescription>Only the name changes. The filters stay as they were saved.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="view-rename">Name</Label>
            <Input id="view-rename" value={newName} maxLength={100} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && newName.trim() && renaming && rename.mutate({ id: renaming.id, name: newName.trim() })} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>Cancel</Button>
            <Button disabled={!newName.trim() || newName.trim() === renaming?.name || rename.isPending} onClick={() => renaming && rename.mutate({ id: renaming.id, name: newName.trim() })}>Rename</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
}
