"use client";

/**
 * The details a person fills in, editable: owner, tags and the custom properties. Used by the person page and by the lead modal
 * in CRM People, so both save the same way: every change is shown at once (optimistic), PATCH /crm/people/:id confirms it,
 * and a failure puts the old value back and says so in a toast.
 */

import { useCallback } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Check, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { MemberPicker } from "@/components/members/MemberPicker";
import { PropertiesPanel } from "@/components/crm/PropertiesPanel";
import { TagChip } from "@/components/crm/TagChip";
import { TagPicker } from "@/components/crm/TagPicker";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type PersonDetail, type PropertyValue, type Tag } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { useTags } from "@/hooks/useCrm";

export type PersonPatch = { owner_user_id?: string | null; tag_ids?: string[]; properties?: Record<string, PropertyValue> };

/** The person as it will look once the patch is saved. Pure, so the optimistic step is tested. */
export function applyPersonPatch(p: PersonDetail, patch: PersonPatch, tags: Tag[]): PersonDetail {
  return {
    ...p,
    ...(patch.owner_user_id !== undefined ? { owner_user_id: patch.owner_user_id } : {}),
    ...(patch.tag_ids ? { tags: patch.tag_ids.map((id) => p.tags.find((t) => t.id === id) ?? tags.find((t) => t.id === id)).filter((t): t is Tag => !!t) } : {}),
    ...(patch.properties ? { properties: { ...p.properties, ...patch.properties } } : {}),
  };
}

interface SaveDeps {
  qc: QueryClient;
  workspaceId: string | null;
  personId: string;
  tags: Tag[];
  update?: (id: string, patch: PersonPatch) => Promise<PersonDetail>;
  notify?: (message: string, description: string) => void;
}

/** The mutation of a person edit: optimistic, confirmed by the server, rolled back with a message on failure. Pure of React, so it is tested. */
export function personSaveOptions({ qc, workspaceId, personId, tags, update = crmApi.updatePerson, notify = (m, d) => void toast.error(m, { description: d }) }: SaveDeps) {
  const key = queryKeys.crm.person(workspaceId, personId);
  return {
    mutationFn: (patch: PersonPatch) => update(personId, patch),
    onMutate: async (patch: PersonPatch) => {
      await qc.cancelQueries({ queryKey: key });
      const previous = qc.getQueryData<PersonDetail>(key);
      if (previous) qc.setQueryData(key, applyPersonPatch(previous, patch, tags));
      return { previous };
    },
    onSuccess: (p: PersonDetail) => {
      qc.setQueryData(key, p);
      qc.invalidateQueries({ queryKey: queryKeys.crm.timeline(workspaceId, personId) });
      qc.invalidateQueries({ queryKey: ["crm", workspaceId, "people"] });
    },
    onError: (e: Error, _patch: PersonPatch, ctx: { previous?: PersonDetail } | undefined) => {
      if (ctx?.previous) qc.setQueryData(key, ctx.previous);
      notify("Could not save the change", e.message);
      qc.invalidateQueries({ queryKey: key });
    },
  };
}

/** Saves changes to one person with an optimistic update. `save.isPending` drives the "Saving" indicator. */
export function usePersonSave(personId: string) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { data: tags = [] } = useTags();
  return useMutation(personSaveOptions({ qc, workspaceId, personId, tags }));
}

/** "Saving…" while a change is on its way, "Saved" after it. */
export function SaveIndicator({ pending, saved }: { pending: boolean; saved: boolean }) {
  if (pending) return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" role="status"><Loader2 className="size-3 animate-spin" /> Saving…</span>;
  if (saved) return <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" role="status"><Check className="size-3" /> Saved</span>;
  return null;
}

interface Props {
  person: PersonDetail;
  canWrite: boolean;
  onSave: (patch: PersonPatch) => void;
}

export function PersonDetailsFields({ person: p, canWrite, onSave }: Props) {
  const tagIds = p.tags.map((t) => t.id);
  const changeProperty = useCallback((defId: string, v: PropertyValue) => onSave({ properties: { [defId]: v } }), [onSave]);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-[8rem_1fr] items-center gap-3">
        <span className="text-sm text-muted-foreground">Owner</span>
        <MemberPicker value={p.owner_user_id ? [p.owner_user_id] : []} onChange={(ids) => onSave({ owner_user_id: ids[0] ?? null })} placeholder="Unassigned" disabled={!canWrite} className="h-8 text-sm" />
      </div>
      <div className="grid grid-cols-[8rem_1fr] items-start gap-3">
        <span className="pt-1 text-sm text-muted-foreground">Tags</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {p.tags.map((t) => <TagChip key={t.id} tag={t} onRemove={canWrite ? () => onSave({ tag_ids: tagIds.filter((x) => x !== t.id) }) : undefined} />)}
          {canWrite && (
            <TagPicker value={tagIds} onChange={(ids) => onSave({ tag_ids: ids })}>
              <Button variant="ghost" size="sm" className="h-6 px-2 text-xs"><Plus className="size-3" /> {p.tags.length ? "Edit" : "Add tag"}</Button>
            </TagPicker>
          )}
          {p.tags.length === 0 && !canWrite && <span className="text-sm text-muted-foreground">None</span>}
        </div>
      </div>
      <PropertiesPanel objectType="person" values={p.properties} readOnly={!canWrite} onChange={changeProperty} />
    </div>
  );
}
