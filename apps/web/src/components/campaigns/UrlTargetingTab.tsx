"use client";

import { useState } from "react";
import { Loader2, Plus, UserPlus, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { leadsApi } from "@/lib/api/leads-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { toast } from "sonner";
import { AccountPicker, AudienceRail, ImportCountField, SetupStep, TargetingLayout } from "./targeting";
import { UrlList } from "./targeting/url/UrlList";

interface UrlTargetingTabProps {
  isLeadSheet?: boolean;
  account?: { id: string; name?: string } | null;
  accounts?: Array<{ id: string; name?: string }>;
  onAccountChange?: (accountId: string) => void;
  onLeadsImported?: (count: number) => void;
  leadSheetId?: string;
  campaign?: { id?: string };
}

export default function UrlTargetingTab({
  account,
  accounts = [],
  onAccountChange,
  onLeadsImported,
  leadSheetId,
  campaign,
}: UrlTargetingTabProps) {
  const { workspaceId } = useWorkspace();
  const [urls, setUrls] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [isAutoImporting, setIsAutoImporting] = useState(false);
  // String so the box can be cleared while typing (a number with `|| 100` snapped back on every backspace).
  const [autoImportCountText, setAutoImportCountText] = useState("100");
  const autoImportCount = Math.min(Math.max(1, Math.floor(Number(autoImportCountText)) || 0), 800);

  const targetId = leadSheetId || campaign?.id;

  // The server runs the URL as a LinkedIn people-SEARCH (a results page). A single profile link
  // (/in/...) is not a search and finds nothing, so say so instead of failing later with "No profiles found".
  const handleAdd = () => {
    const value = input.trim();
    if (!value) return;
    if (!/^https?:\/\/([a-z]+\.)?linkedin\.com\//i.test(value)) {
      toast.error("Enter a LinkedIn URL", { description: "Paste the address of a LinkedIn people-search results page." });
      return;
    }
    if (/linkedin\.com\/in\//i.test(value)) {
      toast.error("That's a profile link, not a search", {
        description: "Run your search on LinkedIn (People) and paste the address of the results page.",
      });
      return;
    }
    if (urls.includes(value)) {
      toast.info("That URL is already in the list");
      return;
    }
    setUrls([...urls, value]);
    setInput("");
  };

  const handleRemove = (url: string) => {
    setUrls(urls.filter((u) => u !== url));
  };

  const handleImport = async () => {
    if (!account || urls.length === 0 || !targetId) {
      toast.error("Account and at least one URL required");
      return;
    }
    setIsImporting(true);
    try {
      // One search per URL. They used to be joined with line breaks into a single "URL", which is not a
      // valid search address, so two or more URLs found nothing.
      const items: any[] = [];
      const seen = new Set<string>();
      const failed: string[] = [];
      for (const url of urls) {
        const { data, error } = await leadsApi.searchUrl({
          account_id: account.id,
          url,
          workspace_id: workspaceId ?? undefined,
        });
        if (error) {
          failed.push(error.message);
          continue;
        }
        // `leadsApi.request` already unwraps `body.data`; read `items` directly.
        for (const item of ((data as any)?.items || []) as any[]) {
          const key = String(item.id ?? item.profile_id ?? item.member_urn ?? "");
          if (key && seen.has(key)) continue;
          if (key) seen.add(key);
          items.push(item);
        }
      }
      if (items.length === 0) {
        toast.error(failed.length ? "Search failed" : "No profiles found", {
          description: failed[0],
        });
        return;
      }
      if (failed.length) {
        toast.warning(`${failed.length} of ${urls.length} URLs could not be searched`, { description: failed[0] });
      }
      const { data: impData, error: impError } = await leadsApi.importLeads({
        profiles: items,
        lead_sheet_id: targetId,
      });
      if (impError) {
        toast.error("Save failed", { description: impError.message });
        return;
      }
      const imported = (impData as any)?.imported ?? items.length;
      toast.success(`${imported} profiles imported`);
      onLeadsImported?.(imported);
      setUrls([]);
    } finally {
      setIsImporting(false);
    }
  };

  const handleAutoImport = async () => {
    if (!account || urls.length === 0 || !targetId) {
      toast.error("Account, URLs, and lead sheet required");
      return;
    }
    setIsAutoImporting(true);
    try {
      // One background import per URL, sharing the requested total between them.
      const perUrl = Math.max(1, Math.ceil(autoImportCount / urls.length));
      let started = 0;
      const failed: string[] = [];
      for (const url of urls) {
        const { error } = await leadsApi.autoImportUrl({
          target_count: perUrl,
          search_params: { account_id: account.id, url },
          lead_sheet_id: targetId,
        });
        if (error) failed.push(error.message);
        else started++;
      }
      if (started === 0) {
        toast.error("Auto-import failed", { description: failed[0] });
        return;
      }
      toast.success("Auto-import started", {
        description:
          urls.length > 1
            ? `Importing up to ${perUrl} leads from each of ${started} search${started === 1 ? "" : "es"}` +
              (failed.length ? ` (${failed.length} failed: ${failed[0]})` : "")
            : `Importing up to ${autoImportCount} leads`,
      });
      onLeadsImported?.(0);
    } finally {
      setIsAutoImporting(false);
    }
  };

  const perUrl = Math.max(1, Math.ceil(autoImportCount / Math.max(1, urls.length)));
  const headline =
    urls.length === 0
      ? { value: "No addresses yet", caption: "Add the address of a LinkedIn people search to begin." }
      : {
          value: `${urls.length} search ${urls.length === 1 ? "address" : "addresses"}`,
          caption: "Import results runs each search now and adds the people it finds. Auto Import does it in the background.",
        };

  return (
    <div className="mt-4">
      <TargetingLayout
        setup={
          <>
            <SetupStep step={1} title="Source" description="The LinkedIn account that runs the searches." done={!!account}>
              <AccountPicker account={account} accounts={accounts} onChange={onAccountChange} />
            </SetupStep>

            <SetupStep
              step={2}
              title="LinkedIn Search URL"
              description="Run a people search on LinkedIn, then paste the address of the results page. Add several to combine them."
              done={urls.length > 0}
            >
              <div className="space-y-5">
                <div className="space-y-1.5">
                  <Label htmlFor="targeting-url" className="text-sm font-medium">
                    Address of a people search
                  </Label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="targeting-url"
                      type="url"
                      inputMode="url"
                      autoComplete="off"
                      value={input}
                      onChange={(e) => setInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          handleAdd();
                        }
                      }}
                      placeholder="https://www.linkedin.com/search/results/people/?keywords=..."
                      className="h-10 flex-1 max-sm:h-11"
                    />
                    <Button type="button" onClick={handleAdd} variant="outline" className="h-10 max-sm:h-11">
                      <Plus aria-hidden />
                      Add
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    On LinkedIn choose People, set your filters, then copy the address from your browser. A link to one person's profile will not work.
                  </p>
                </div>
                <UrlList urls={urls} onRemove={handleRemove} />
              </div>
            </SetupStep>
          </>
        }
        rail={
          <AudienceRail state={urls.length > 0 ? "ready" : "idle"} title="Import" headline={headline} hideFilters>
            <ImportCountField
              id="auto-import-count"
              label="Auto import how many people"
              value={autoImportCountText}
              onChange={(e) => setAutoImportCountText(e.target.value)}
              max={800}
              help={urls.length > 1 ? `Shared between your ${urls.length} addresses, up to ${perUrl} from each.` : undefined}
            />
            <div className="flex flex-col gap-2">
              <Button type="button" onClick={handleImport} disabled={isImporting || !account || urls.length === 0} className="w-full max-sm:h-11">
                {isImporting ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <UserPlus aria-hidden />}
                Import results ({urls.length} URL{urls.length !== 1 ? "s" : ""})
              </Button>
              <Button type="button" variant="outline" onClick={handleAutoImport} disabled={isAutoImporting || !account || urls.length === 0} className="w-full max-sm:h-11">
                {isAutoImporting ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <Zap aria-hidden />}
                Auto Import
              </Button>
            </div>
          </AudienceRail>
        }
      />
    </div>
  );
}
