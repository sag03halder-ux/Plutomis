import { useCallback, useEffect, useMemo, useState } from "react";
import { useBotActions, useBotConfig, useBotEffective } from "@/hooks/useBot";
import type { BotSettings, SettingsPatch } from "@/lib/api/bot-api";
import { ApiError } from "@/lib/api/http";
import { countChanges, diffPatch, violationsByField } from "@/lib/bot";
import { toast } from "sonner";

/**
 * The editable settings of one bot (workspace or a campaign): loaded from the server, edited locally, saved as a patch. Saving makes the
 * settings live at once (the server keeps every saved version in the history); there is no separate publish step.
 * `update` changes fields; a field set to null on a campaign goes back to inheriting the workspace value.
 * `waiting` is a change someone else prepared on the server (Pluto or a Company Brain fix writes a draft only): it goes live when a person saves.
 */
export function useBotDraft(campaignId: string | null) {
  const configQuery = useBotConfig(campaignId);
  const effectiveQuery = useBotEffective(campaignId, "draft");
  const actions = useBotActions(campaignId);
  const server = configQuery.data?.config;
  const [draft, setDraft] = useState<BotSettings | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Take the server copy whenever it changes and nothing is being edited.
  const serverKey = server ? `${server.id ?? "none"}:${server.revision}` : null;
  useEffect(() => {
    if (server) setDraft(server.settings);
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  const update = useCallback((patch: SettingsPatch) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    setErrors({});
  }, []);

  const changes = useMemo(() => (server && draft ? countChanges(server.settings, draft) : 0), [server, draft]);
  const waiting = !!server?.exists && !!server?.has_unpublished_changes;

  const save = useCallback(async (): Promise<boolean> => {
    if (!server || !draft) return false;
    const patch = diffPatch(server.settings, draft);
    if (Object.keys(patch).length === 0 && !waiting) return true;
    try {
      await actions.save.mutateAsync({ patch, revision: server.exists ? server.revision : undefined });
      toast.success("Saved. Your changes are live.");
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === "stale") {
        toast.error("Someone else changed this bot. Your edits were kept on screen; reload to see theirs.");
        return false;
      }
      const v = violationsByField(err);
      setErrors(v.fields);
      toast.error(Object.keys(v.fields).length > 0 ? "Some values need a change" : v.message);
      return false;
    }
  }, [server, draft, actions.save, waiting]);

  const discard = useCallback(() => {
    if (!server) return;
    // nothing edited here but a prepared change waits on the server: put the live version back
    if (countChanges(server.settings, draft ?? server.settings) === 0 && waiting && server.published_version !== null) actions.restore.mutate(server.published_version);
    setDraft(server.settings);
    setErrors({});
  }, [server, draft, waiting, actions.restore]);

  return {
    configQuery,
    effectiveQuery,
    actions,
    server,
    draft,
    errors,
    update,
    changes,
    waiting,
    save,
    discard,
    saving: actions.save.isPending || actions.restore.isPending,
    permissions: configQuery.data?.permissions,
    meta: configQuery.data,
    effective: effectiveQuery.data?.effective,
  };
}

export type BotDraft = ReturnType<typeof useBotDraft>;
