"use client";

/** Settings > CRM: custom properties, tags, pipelines and the lead linking job. Owner and admin only for changes. */

import { Link, useSearchParams } from "react-router-dom";
import { ChevronLeft } from "lucide-react";
import { DataSettings } from "@/components/crm/settings/DataSettings";
import { PipelinesSettings } from "@/components/crm/settings/PipelinesSettings";
import { PropertiesSettings } from "@/components/crm/settings/PropertiesSettings";
import { TagsSettings } from "@/components/crm/settings/TagsSettings";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { cn } from "@/lib/utils";

const TABS = [
  { id: "properties", label: "Properties" },
  { id: "tags", label: "Tags" },
  { id: "pipelines", label: "Pipelines" },
  { id: "data", label: "Data" },
] as const;
type TabId = (typeof TABS)[number]["id"];

export default function CrmSettingsPage() {
  const [params, setParams] = useSearchParams();
  const { isAdmin } = useWorkspaceRole();
  const requested = params.get("tab");
  const tab: TabId = TABS.some((t) => t.id === requested) ? (requested as TabId) : "properties";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="space-y-1">
        <Link to="/settings" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ChevronLeft className="size-4" /> Settings</Link>
        <h1 className="text-2xl font-semibold tracking-tight">CRM settings</h1>
        <p className="text-sm text-muted-foreground">Define the fields, tags and pipelines your team uses on people, companies and deals.</p>
      </div>

      {!isAdmin ? (
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">Only a workspace owner or admin can change CRM settings.</p>
      ) : (
        <>
          <div role="tablist" aria-label="CRM settings" className="-mx-1 flex gap-1 overflow-x-auto px-1">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setParams(t.id === "properties" ? {} : { tab: t.id }, { replace: true })}
                className={cn("shrink-0 rounded-full px-3 py-1.5 text-sm font-medium transition-colors", tab === t.id ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground")}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === "properties" && <PropertiesSettings />}
          {tab === "tags" && <TagsSettings />}
          {tab === "pipelines" && <PipelinesSettings />}
          {tab === "data" && <DataSettings />}
        </>
      )}
    </div>
  );
}
