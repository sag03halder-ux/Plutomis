"use client";

/**
 * Settings > Playbooks. The sidebar does not grow: the views live here, chosen with `?view=` (so Today, the lead modal and the agent can link straight to
 * them): the list (default), one playbook (`view=edit&id=`), the inbox of suggested steps, the template library and "Compile from my SOPs".
 * A playbook proposes next steps after events; it never sends a message or books a meeting by itself.
 */
import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { PauseCircleIcon, SettingsIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CountChip } from "@/components/ds";
import { usePlaybookOverview, useUpdateSettings } from "@/hooks/usePlaybooks";
import { cn } from "@/lib/utils";
import { CompileReview } from "./CompileReview";
import { InboxView } from "./InboxView";
import { PlaybookEditor } from "./PlaybookEditor";
import { PlaybookList } from "./PlaybookList";
import { SettingsPanel } from "./SettingsPanel";
import { TemplateLibrary } from "./TemplateLibrary";

const VIEWS = [["list", "Playbooks"], ["inbox", "Inbox"], ["library", "Library"], ["compile", "Compile from SOPs"]] as const;
type View = (typeof VIEWS)[number][0];

export default function PlaybooksTab() {
  const [params, setParams] = useSearchParams();
  const overview = usePlaybookOverview();
  const resume = useUpdateSettings();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const raw = params.get("view");
  const editId = raw === "edit" ? params.get("id") : null;
  const view: View = editId ? "list" : (VIEWS.find(([v]) => v === raw)?.[0] ?? "list");
  const canEdit = overview.data?.permissions.can_edit ?? false;
  const canApprove = overview.data?.permissions.can_approve ?? false;
  const go = (v: View | "edit", id?: string) => {
    const next = new URLSearchParams(params);
    next.delete("view"); next.delete("id");
    if (v !== "list") next.set("view", v);
    if (id) next.set("id", id);
    setParams(next, { replace: true });
  };
  const waiting = overview.data?.waiting ?? 0;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">Playbooks</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">Rules for what happens next. When a meeting is booked, nobody shows up or a deal goes quiet, a playbook proposes the next steps: tasks, drafts, CRM changes. You approve them. Nothing is sent or booked on its own.</p>
        </div>
        {overview.data && <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)} data-testid="playbook-settings-open"><SettingsIcon /> Limits</Button>}
      </div>

      {overview.data?.settings.kill_switch && (
        <Alert data-testid="paused-banner"><PauseCircleIcon className="size-4" /><AlertTitle>Playbooks are paused</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3"><span>Nothing new is proposed. What already waits in the inbox stays there.</span>{canEdit && <Button size="sm" variant="outline" disabled={resume.isPending} onClick={() => resume.mutate({ kill_switch: false })}>Resume playbooks</Button>}</AlertDescription>
        </Alert>
      )}

      {!editId && (
        <div role="tablist" aria-label="Playbooks" className="flex gap-1 overflow-x-auto border-b">
          {VIEWS.map(([v, label]) => (
            <button key={v} role="tab" type="button" aria-selected={view === v} onClick={() => go(v)} className={cn("-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors", view === v ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
              {label}{v === "inbox" && waiting > 0 && <CountChip>{waiting}</CountChip>}
            </button>
          ))}
        </div>
      )}

      {editId ? (
        <PlaybookEditor id={editId} canEdit={canEdit} onBack={() => go("list")} onDeleted={() => go("list")} />
      ) : view === "inbox" ? (
        <InboxView canApprove={canApprove} />
      ) : view === "library" ? (
        <TemplateLibrary canEdit={canEdit} onOpen={(id) => go("edit", id)} />
      ) : view === "compile" ? (
        <CompileReview canEdit={canEdit} />
      ) : (
        <PlaybookList canEdit={canEdit} onOpen={(id) => go("edit", id)} onLibrary={() => go("library")} onCompile={() => go("compile")} />
      )}
      {overview.data && <SettingsPanel open={settingsOpen} onOpenChange={setSettingsOpen} settings={overview.data.settings} canEdit={canEdit} />}
    </div>
  );
}
