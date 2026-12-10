/**
 * The Knowledge tab, at workspace level and on a campaign. On a campaign it starts with the knowledge mode (use the
 * workspace sources, extend them, use a subset, or replace them with the campaign's own set).
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { docsApi } from "@/lib/api/docs-api";
import { JOB_LABEL } from "@/lib/docs-ai";
import { queryKeys } from "@/lib/query";
import { useBotActions, useBotItems, useBotSources } from "@/hooks/useBot";
import type { BotSettings, Effective, KnowledgeMode, SettingsPatch, SourceView } from "@/lib/api/bot-api";
import { KNOWLEDGE_MODE_INFO, KNOWLEDGE_MODE_ORDER, SOURCE_TYPE_LABEL } from "@/lib/bot";
import { ClassBadge, FieldBlock, OptionCards, Section, SourceChip } from "./BotBits";
import { ItemsEditor } from "./KnowledgeItems";
import { KnowledgeHealthCard, RetrievalPreview } from "./RetrievalPreview";
import { DOCUMENT_TYPES, SourcePicker, SourceRows } from "./KnowledgeSources";

export function KnowledgePanel(props: {
  campaignId: string | null;
  draft: BotSettings;
  update: (patch: SettingsPatch) => void;
  effective?: Effective;
  canEdit: boolean;
  canPreview: boolean;
}) {
  const { campaignId, draft, canEdit } = props;
  const actions = useBotActions(campaignId);
  const sources = useBotSources(campaignId);
  const items = useBotItems(campaignId);
  const [picker, setPicker] = useState(false);
  const campaign = campaignId !== null;
  const own = !campaign || draft.mode === "own";
  const mode: KnowledgeMode = campaign ? (draft.mode === "own" ? draft.knowledge_mode ?? "replace" : "inherit") : "inherit";
  const own_rows = sources.data?.sources ?? [];
  const documents = own_rows.filter((s) => DOCUMENT_TYPES.includes(s.source_type));
  const effectiveSources = props.effective?.knowledge.sources ?? [];

  return (
    <div className="space-y-6">
      {campaign && (
        <Section
          title="Which knowledge this campaign uses"
          description={own ? "Choose how this campaign's knowledge relates to the workspace knowledge." : "This campaign uses the workspace bot, so it uses the workspace knowledge. Switch to its own bot to change it."}
          aside={props.effective ? <SourceChip result={props.effective.knowledge.mode} /> : undefined}
        >
          <OptionCards<KnowledgeMode>
            name="knowledge-mode"
            legend="Knowledge mode"
            columns={4}
            value={mode}
            disabled={!canEdit || !own}
            options={KNOWLEDGE_MODE_ORDER.map((m) => ({ value: m, label: KNOWLEDGE_MODE_INFO[m].label, summary: KNOWLEDGE_MODE_INFO[m].summary, warning: KNOWLEDGE_MODE_INFO[m].warning }))}
            onChange={(m) => props.update({ knowledge_mode: m })}
          />
          {own && (mode === "extend" || mode === "restrict") && <WorkspaceSourceToggles campaignId={campaignId!} mode={mode} campaignRows={own_rows} actions={actions} canEdit={canEdit} />}
        </Section>
      )}

      {(!campaign || (own && mode !== "inherit" && mode !== "restrict")) && (
        <Section
          title={campaign ? "Sources for this campaign" : "Documents the bot may use"}
          description={campaign ? "SOP documents, Docs and Files added for this campaign only." : "SOP documents, Docs and Files. Nothing is visible to the bot until you add it here."}
          aside={canEdit ? <Button size="sm" onClick={() => setPicker(true)}><PlusIcon /> Add knowledge</Button> : undefined}
        >
          <SourceRows sources={documents} actions={actions} canEdit={canEdit} loading={sources.isPending} emptyText={campaign ? "Add the documents this campaign's bot should use." : "Add an SOP document, a Doc or a File so the bot can answer from it."} />
          {sources.isError && <p role="alert" className="text-sm text-destructive">We could not load the sources. <button className="underline" onClick={() => sources.refetch()}>Try again</button></p>}
        </Section>
      )}

      <TagSources campaignId={campaignId} ownRows={own_rows} actions={actions} canEdit={canEdit} />

      {(!campaign || (own && mode !== "inherit" && mode !== "restrict")) && (
        <Section title="Written answers" description="FAQ answers, product facts, pricing and objection guidance that you write here. They are used before documents.">
          <ItemsEditor items={items.data?.items} loading={items.isPending} error={items.isError} onRetry={() => items.refetch()} actions={actions} canEdit={canEdit} />
        </Section>
      )}

      <Section
        title="What the bot knows for this question"
        description={campaign ? "The effective sources of this campaign, then a retrieval preview. No model is called and nothing is sent." : "Try a question and see which passages the bot would use. No model is called and nothing is sent."}
      >
        {campaign && <EffectiveSources sources={effectiveSources} loading={!props.effective} />}
        <RetrievalPreview actions={actions} canRun={props.canPreview} />
      </Section>

      {!campaign && (
        <Section title="Knowledge health" description="Whether the documents are indexed and the search index can filter by workspace.">
          <KnowledgeHealthCard canProbe={props.canPreview} />
        </Section>
      )}
      <SourcePicker campaignId={campaignId} open={picker} onOpenChange={setPicker} actions={actions} />
    </div>
  );
}

/**
 * Docs tagged for the reply or booking job join the bot by themselves (Company Brain). They are listed here with a badge. On a
 * campaign each one can be left out; at workspace level the tags are changed in the doc's AI use panel.
 */
function TagSources(props: { campaignId: string | null; ownRows: SourceView[]; actions: ReturnType<typeof useBotActions>; canEdit: boolean }) {
  const { workspaceId } = useWorkspace();
  const q = useQuery({ queryKey: queryKeys.docs.botTagSources(workspaceId, props.campaignId), queryFn: ({ signal }) => docsApi.botTagSources(props.campaignId, signal) });
  const campaign = props.campaignId !== null;
  const list = q.data?.sources ?? [];
  return (
    <Section title="From document tags" description={campaign ? "Docs tagged for replies or booking are used here automatically. Leave one out for this campaign if it does not apply." : "Docs tagged for replies or booking are used by the bot automatically. Tag a doc from its AI use panel in Docs."}>
      {q.isPending ? <Skeleton className="h-16 w-full" /> : q.isError ? (
        <p role="alert" className="text-sm text-destructive">We could not load these. <button className="underline" onClick={() => q.refetch()}>Try again</button></p>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">No doc is tagged for replies or booking yet. Open a doc, choose AI use, and pick Outreach replies or Booking.</p>
      ) : (
        <ul className="divide-y rounded-lg border" aria-label="Documents used by tag">
          {list.map((s) => {
            const row = props.ownRows.find((r) => r.source_type === "doc" && r.source_id === s.doc_id);
            const used = campaign ? !(row && !row.enabled) : !s.excluded;
            const toggle = (next: boolean) => {
              if (next && row) props.actions.detach.mutate(row.id, { onSuccess: () => void q.refetch() });
              else if (!next) props.actions.attach.mutate({ source_type: "doc", source_id: s.doc_id, enabled: false }, { onSuccess: () => void q.refetch() });
            };
            return (
              <li key={s.doc_id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1 basis-48">
                  <Link to={`/docs/${s.doc_id}`} className="block truncate text-sm font-medium hover:underline">{s.title}</Link>
                  <p className="text-xs text-muted-foreground">{s.jobs.map((j) => JOB_LABEL[j as keyof typeof JOB_LABEL] ?? j).join(", ")}</p>
                </div>
                <Badge variant="secondary" className="font-normal">From document tags</Badge>
                <ClassBadge classification={s.classification} />
                {campaign && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Switch checked={used} disabled={!props.canEdit || s.attached_explicitly} onCheckedChange={toggle} aria-label={`Use ${s.title} in this campaign`} />
                    {used ? "Used" : "Left out"}
                  </label>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

/** For extend and restrict: the workspace sources with a switch per source for this campaign. */
function WorkspaceSourceToggles(props: { campaignId: string; mode: "extend" | "restrict"; campaignRows: SourceView[]; actions: ReturnType<typeof useBotActions>; canEdit: boolean }) {
  const ws = useBotSources(null);
  if (ws.isPending) return <Skeleton className="h-16 w-full" />;
  const list = ws.data?.sources ?? [];
  if (list.length === 0) return <p className="text-sm text-muted-foreground">The workspace has no knowledge sources yet.</p>;
  return (
    <FieldBlock label={props.mode === "extend" ? "Workspace sources" : "Pick the workspace sources to use"} help={props.mode === "extend" ? "Switch off any workspace source this campaign should not use." : "Only the sources that are on are used."}>
      <ul className="divide-y rounded-lg border">
        {list.map((s) => {
          const row = props.campaignRows.find((r) => r.source_type === s.source_type && r.source_id === s.source_id);
          const on = props.mode === "extend" ? !row || row.enabled : Boolean(row?.enabled);
          const toggle = (next: boolean) => {
            if (row) props.actions.updateSource.mutate({ id: row.id, enabled: next });
            else props.actions.attach.mutate({ source_type: s.source_type, source_id: s.source_id, enabled: next, classification: s.classification });
          };
          return (
            <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1 basis-48">
                <p className="truncate text-sm font-medium">{s.title}</p>
                <p className="text-xs text-muted-foreground">{SOURCE_TYPE_LABEL[s.source_type]}</p>
              </div>
              <ClassBadge classification={s.classification} />
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Switch checked={on} disabled={!props.canEdit || !s.enabled} onCheckedChange={toggle} aria-label={`Use ${s.title} in this campaign`} />
                {on ? "On" : "Off"}
              </label>
            </li>
          );
        })}
      </ul>
    </FieldBlock>
  );
}

function EffectiveSources({ sources, loading }: { sources: Effective["knowledge"]["sources"]; loading: boolean }) {
  if (loading) return <Skeleton className="h-12 w-full" />;
  if (sources.length === 0) return <p className="text-sm text-muted-foreground">With these settings the bot has no knowledge sources, so it will hand questions to a person.</p>;
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Effective knowledge sources">
      {sources.map((s) => (
        <li key={`${s.source_type}:${s.source_id}`} className="flex max-w-full flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm">
          <span className="max-w-56 truncate">{s.title}</span>
          <ClassBadge classification={s.classified ? s.classification : null} />
          {s.origin === "tags" ? <Badge variant="secondary" className="font-normal">From document tags</Badge> : <span className="text-xs text-muted-foreground">{s.origin === "workspace" ? "workspace" : s.origin === "legacy" ? "legacy SOP" : "this campaign"}</span>}
        </li>
      ))}
    </ul>
  );
}
