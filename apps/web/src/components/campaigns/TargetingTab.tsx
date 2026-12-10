"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { Loader2, Search, Zap } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { leadsApi } from "@/lib/api/leads-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { toast } from "sonner";
import {
  AccountPicker,
  AudienceRail,
  ImportCountField,
  ProfileRow,
  ResultsPanel,
  SetupStep,
  TargetingLayout,
} from "./targeting";
import { FilterPicker } from "./targeting/linkedin/FilterPicker";
import { KeywordChips } from "./targeting/linkedin/KeywordChips";
import {
  MAX_AUTO_IMPORT,
  filterCategories,
  safeParseJSON,
  searchFanOut,
  setFilterSummary,
  type FilterCategory,
  type FilterItem,
  type Filters,
  type Keyword,
} from "./targeting/linkedin/linkedin-model";

interface TargetingTabProps {
  campaign?: {
    id?: string;
    keywords?: Array<{ type: string; text: string }>;
    selected_filters?: Record<string, unknown>;
    auto_import_count?: number;
  };
  setCampaign?: (updater: any) => void;
  account?: { id: string; name?: string } | null;
  accounts?: Array<{ id: string; name?: string }>;
  onAccountChange?: (accountId: string) => void;
  onLeadsImported?: (count: number) => void;
  isLeadSheet?: boolean;
  leadSheetId?: string;
}

type Profile = {
  id: string;
  profile_id: string;
  name: string;
  first_name?: string;
  last_name?: string;
  profile_picture_url?: string;
  headline?: string;
  location?: string;
  shared_connections_count?: number;
  network_distance?: string;
  profile_url?: string;
  premium?: boolean;
  current_company?: string;
  occupation?: string;
};

export default function TargetingTab({
  campaign,
  account,
  accounts = [],
  onAccountChange,
  onLeadsImported,
  leadSheetId,
}: TargetingTabProps) {
  const { workspaceId } = useWorkspace();
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [newKeyword, setNewKeyword] = useState("");
  const [filters, setFilters] = useState<Filters>({});
  const [filterSearchTerms, setFilterSearchTerms] = useState<Record<string, string>>({});
  const [filterOptions, setFilterOptions] = useState<Record<string, FilterItem[]>>({});
  const [filterLoading, setFilterLoading] = useState<Record<string, boolean>>({});
  const [popoverOpen, setPopoverOpen] = useState<Record<string, boolean>>({});
  const [initializedId, setInitializedId] = useState<string | null>(null);

  const [searchResults, setSearchResults] = useState<Profile[]>([]);
  const [selectedProfiles, setSelectedProfiles] = useState<Set<string>>(new Set());
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  // Display only: tells "not searched yet" from "searched and found nobody".
  const [hasSearched, setHasSearched] = useState(false);

  const [autoImportCount, setAutoImportCount] = useState<number>(
    campaign?.auto_import_count ?? 100,
  );
  const [isAutoImporting, setIsAutoImporting] = useState(false);

  const [isImporting, setIsImporting] = useState(false);

  // Load keywords/filters from lead sheet on mount.
  // New lead sheets start with an empty keyword list (no default seeds) — the user
  // previously saw `["AI founder", "machine learning"]` as a "placeholder", which
  // they found confusing. Lead-sheets now begin truly empty.
  useEffect(() => {
    const id = campaign?.id || leadSheetId;
    if (!id || initializedId === id) return;
    const parsedKeywords = safeParseJSON<Keyword[]>(campaign?.keywords, []);
    const parsedFilters = safeParseJSON<Filters>(campaign?.selected_filters, {});
    setKeywords(parsedKeywords);
    setFilters(parsedFilters);
    setInitializedId(id);
  }, [campaign?.id, leadSheetId, initializedId, campaign?.keywords, campaign?.selected_filters]);

  // `leadsApi` never throws, it answers { data, error }: the result of the save used to be dropped, so keywords and filters looked
  // saved on screen when the server had refused them (and they were gone after a reload).
  const [saveError, setSaveError] = useState<string | null>(null);
  const latestTargeting = useRef({ keywords, filters });
  latestTargeting.current = { keywords, filters };
  const saveTargeting = async () => {
    const id = campaign?.id || leadSheetId;
    if (!id) return;
    const { error } = await leadsApi.updateLeadSheet(id, {
      keywords: JSON.stringify(latestTargeting.current.keywords),
      selected_filters: JSON.stringify(latestTargeting.current.filters),
      workspace_id: workspaceId ?? undefined,
    } as any);
    setSaveError(error ? error.message : null);
  };

  // Auto-save keywords + filters (debounced)
  useEffect(() => {
    if (!initializedId) return;
    const id = campaign?.id || leadSheetId;
    if (!id) return;
    const timer = setTimeout(() => void saveTargeting(), 1500);
    return () => clearTimeout(timer);
  }, [keywords, filters, initializedId, campaign?.id, leadSheetId, workspaceId]);

  // Search-as-you-type for filter autocomplete
  // Per-category / per-search request counters: a slow response for "ab" must not replace the options for "abc",
  // and a slow search must not overwrite the results of a newer one.
  const optionsRequestRef = useRef<Record<string, number>>({});
  const searchRequestRef = useRef(0);

  useEffect(() => {
    if (!account) return;
    const fetchOptions = async (categoryId: string, term: string) => {
      const requestId = (optionsRequestRef.current[categoryId] = (optionsRequestRef.current[categoryId] ?? 0) + 1);
      const category = filterCategories.find((c) => c.id === categoryId);
      if (!category) return;

      if (category.staticOptions) {
        const filtered = category.staticOptions.filter((o) =>
          o.name.toLowerCase().includes(term.toLowerCase()),
        );
        setFilterOptions((prev) => ({ ...prev, [categoryId]: filtered }));
        return;
      }

      if (term.trim().length < 1) {
        setFilterOptions((prev) => ({ ...prev, [categoryId]: [] }));
        return;
      }

      setFilterLoading((prev) => ({ ...prev, [categoryId]: true }));
      try {
        const { data, error } = await leadsApi.getFilterParams({
          account_id: account.id,
          type: category.apiType,
          keywords: term,
          workspace_id: workspaceId ?? undefined,
        });
        if (!error && requestId === optionsRequestRef.current[categoryId]) {
          // `leadsApi.request` already unwraps `body.data`, so the Unipile envelope
          // (`{ success, data: { parameters: ... } }`) is collapsed to:
          //   { parameters: { items: [...], paging: {...} } }
          // Unipile items are `{ object, title, id }` but the FilterItem type
          // expects `{ id, name, urn }`. Normalize here so the row renderer
          // (`<span>{item.name}</span>`, `f.urn === item.urn`) reads real values.
          const rawItems =
            (data as any)?.parameters?.items ?? (data as any)?.parameters ?? [];
          const params = rawItems.map((it: any) => ({
            id: String(it.id ?? ""),
            name: String(it.title ?? it.name ?? ""),
            urn: String(it.id ?? ""),
          }));
          setFilterOptions((prev) => ({ ...prev, [categoryId]: params }));
        }
      } finally {
        if (requestId === optionsRequestRef.current[categoryId]) {
          setFilterLoading((prev) => ({ ...prev, [categoryId]: false }));
        }
      }
    };

    const timer = setTimeout(() => {
      // Iterate the OPEN popovers, not the typed terms: the terms object starts empty, so a list with fixed
      // options (Profile Languages) showed nothing until the user typed something.
      Object.keys(popoverOpen).forEach((cid) => {
        if (popoverOpen[cid]) fetchOptions(cid, filterSearchTerms[cid] ?? "");
      });
    }, 400);
    return () => clearTimeout(timer);
  }, [filterSearchTerms, account, popoverOpen]);

  const handleAddKeyword = () => {
    const text = newKeyword.trim();
    if (!text || keywords.length >= 6) return;
    setKeywords([...keywords, { type: "include", text }]);
    setNewKeyword("");
  };

  const handleKeywordKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && newKeyword.trim() !== "" && keywords.length < 6) {
      e.preventDefault();
      handleAddKeyword();
    }
  };

  const handleRemoveKeyword = (index: number) => {
    setKeywords(keywords.filter((_, i) => i !== index));
  };

  const updateKeywordType = (index: number, type: Keyword["type"]) => {
    if (type === "remove") {
      handleRemoveKeyword(index);
      return;
    }
    setKeywords((prev) => prev.map((k, i) => (i === index ? { ...k, type } : k)));
  };

  const toggleFilter = (categoryId: FilterCategory, item: FilterItem) => {
    setFilters((prev) => {
      const existing = prev[categoryId] || [];
      const isSelected = existing.some((f) => f.urn === item.urn);
      const updated = isSelected
        ? existing.filter((f) => f.urn !== item.urn)
        : [...existing, item];
      return { ...prev, [categoryId]: updated };
    });
  };

  const selectedFiltersForAPI = useMemo(() => {
    const out: Record<string, Array<{ id?: string; urn?: string; name?: string }>> = {};
    if (filters.locations?.length) out.locations = filters.locations;
    if (filters.industries?.length) out.industries = filters.industries;
    if (filters.current_companies?.length) out.current_companies = filters.current_companies;
    if (filters.past_companies?.length) out.past_companies = filters.past_companies;
    if (filters.schools?.length) out.schools = filters.schools;
    if (filters.skills?.length) out.skills = filters.skills;
    if (filters.connections_of?.length) out.connections_of = filters.connections_of;
    if (filters.followers_of?.length) out.followers_of = filters.followers_of;
    if (filters.profile_languages?.length) out.profile_languages = filters.profile_languages;
    return out;
  }, [filters]);

  // Keywords marked "Must exclude" were saved but never sent, so they changed nothing. They go to the server as
  // `NOT "word"` on the search query (only meaningful next to at least one included keyword).
  const excludedKeywordList = keywords
    .filter((k) => k.type === "exclude")
    .map((k) => k.text.trim())
    .filter((t) => t.length > 0);

  const handleSearch = async (useCursor = false) => {
    if (!account) {
      toast.error("Select an account first");
      return;
    }
    const requestId = ++searchRequestRef.current;
    setIsSearching(true);
    setHasSearched(true);
    try {
      // Send keywords as an array so the backend's variation cycle can fan out.
      const keywordList = keywords
        .filter((k) => k.type === "include")
        .map((k) => k.text.trim())
        .filter((t) => t.length > 0);
      const { data, error } = await leadsApi.search({
        account_id: account.id,
        keywords: keywordList,
        excluded_keywords: excludedKeywordList,
        selectedFilters: selectedFiltersForAPI,
        cursor_id: useCursor ? nextCursor ?? undefined : undefined,
        workspace_id: workspaceId ?? undefined,
      });
      if (requestId !== searchRequestRef.current) return; // a newer search was started meanwhile
      if (error) {
        toast.error("Search failed", { description: error.message });
        return;
      }
      // `leadsApi.request` already unwraps `body.data`. The previous code had
      // a `?.data?.items || ?.items` chain as defensive fallback — that's
      // misleading because the first arm is always undefined. Read directly.
      const items = ((data as any)?.items || []) as Profile[];
      const cursor = (data as any)?.paging?.next_cursor || null;
      setSearchResults((prev) => (useCursor ? [...prev, ...items] : items));
      setNextCursor(cursor);
      if (!useCursor) setSelectedProfiles(new Set());
    } catch (err: any) {
      if (requestId === searchRequestRef.current) toast.error("Search error", { description: err?.message });
    } finally {
      if (requestId === searchRequestRef.current) setIsSearching(false);
    }
  };

  const toggleProfile = (profileId: string) => {
    const next = new Set(selectedProfiles);
    if (next.has(profileId)) next.delete(profileId);
    else next.add(profileId);
    setSelectedProfiles(next);
  };

  const handleSelectAll = () => {
    if (selectedProfiles.size === searchResults.length) {
      setSelectedProfiles(new Set());
    } else {
      setSelectedProfiles(new Set(searchResults.map((p) => p.id || p.profile_id || "")));
    }
  };

  const handleImportSelected = async () => {
    if (selectedProfiles.size === 0 || !leadSheetId) return;
    setIsImporting(true);
    try {
      const profiles = searchResults.filter((p) => selectedProfiles.has(p.id || p.profile_id || ""));
      const { data, error } = await leadsApi.importLeads({
        profiles: profiles as any,
        lead_sheet_id: leadSheetId,
      });
      if (error) {
        toast.error("Import failed", { description: error.message });
        return;
      }
      const imported = (data as any)?.imported ?? selectedProfiles.size;
      toast.success(`${imported} leads imported`);
      onLeadsImported?.(imported);
      setSelectedProfiles(new Set());
      setSearchResults([]);
      setNextCursor(null);
    } finally {
      setIsImporting(false);
    }
  };

  const handleAutoImport = async () => {
    if (!account || !leadSheetId) {
      toast.error("Select an account and lead sheet");
      return;
    }
    const target = Math.min(Math.max(1, autoImportCount), 800);
    setIsAutoImporting(true);
    try {
      const keywordList = keywords
        .filter((k) => k.type === "include")
        .map((k) => k.text.trim())
        .filter((t) => t.length > 0);
      const { data, error } = await leadsApi.autoImport({
        target_count: target,
        search_params: {
          account_id: account.id,
          keywords: keywordList,
          excluded_keywords: excludedKeywordList,
          selectedFilters: selectedFiltersForAPI,
        },
        lead_sheet_id: leadSheetId,
      });
      if (error) {
        toast.error("Auto-import failed", { description: error.message });
        return;
      }
      toast.success("Auto-import started", {
        description: (data as any)?.message || `Importing up to ${target} leads in background`,
      });
      onLeadsImported?.(0);
    } finally {
      setIsAutoImporting(false);
    }
  };

  const isProcessing =
    isSearching || isImporting || isAutoImporting;

  const fanOut = !isAutoImporting ? searchFanOut(keywords, filters) : null;
  const summary = setFilterSummary(keywords, filters);
  const clearKind = (kind: "keywords" | FilterCategory) => {
    if (kind === "keywords") setKeywords([]);
    else setFilters((prev) => ({ ...prev, [kind]: [] }));
  };
  const clearAllFilters = () => {
    setKeywords([]);
    setFilters({});
  };
  const loadingFirst = isSearching && !isAutoImporting && searchResults.length === 0;
  const railState = loadingFirst ? "searching" : searchResults.length > 0 || hasSearched ? "ready" : "idle";
  const allSelected = searchResults.length > 0 && selectedProfiles.size === searchResults.length;

  return (
    <div className="mt-4">
      {saveError && (
        <Alert variant="destructive" className="mb-4" data-testid="targeting-save-error">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>Your keywords and filters were not saved: {saveError}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void saveTargeting()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <TargetingLayout
        setup={
          <>
            <SetupStep step={1} title="Source" description="The LinkedIn account that runs the search." done={!!account}>
              <AccountPicker account={account} accounts={accounts} onChange={onAccountChange} />
            </SetupStep>

            <SetupStep step={2} title="Audience" description="Find people by keywords and filters. Choices are saved to this list as you go.">
              <div className="space-y-6">
                <KeywordChips
                  keywords={keywords}
                  value={newKeyword}
                  onValueChange={setNewKeyword}
                  onKeyDown={handleKeywordKeyDown}
                  onUpdateType={updateKeywordType}
                  onRemove={handleRemoveKeyword}
                />
                <div className="space-y-2">
                  <h4 className="text-sm font-medium">Filters</h4>
                  <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
                    {filterCategories.map((category) => (
                      <FilterPicker
                        key={category.id}
                        category={category}
                        selected={filters[category.id] || []}
                        open={popoverOpen[category.id] || false}
                        onOpenChange={(open) => setPopoverOpen((prev) => ({ ...prev, [category.id]: open }))}
                        term={filterSearchTerms[category.id] || ""}
                        onTermChange={(v) => setFilterSearchTerms((prev) => ({ ...prev, [category.id]: v }))}
                        options={filterOptions[category.id] || []}
                        loading={!!filterLoading[category.id]}
                        onToggle={(item) => toggleFilter(category.id, item)}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </SetupStep>
          </>
        }
        rail={
          <AudienceRail
            state={railState}
            loaded={searchResults.length}
            filters={summary.map((s) => ({ id: s.id, label: s.label, onRemove: () => clearKind(s.kind) }))}
            onClearAll={clearAllFilters}
            footer={fanOut ? `Will run ${fanOut} search${fanOut > 1 ? "es" : ""} (one per value of the largest filter axis), then dedup.` : undefined}
          >
            <Button type="button" onClick={() => handleSearch(false)} disabled={isProcessing || !account} className="w-full max-sm:h-11">
              {isSearching ? (
                <>
                  <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                  Searching...
                </>
              ) : (
                <>
                  <Search aria-hidden />
                  Search Profiles
                </>
              )}
            </Button>
            <div className="space-y-3 border-t pt-3">
              <ImportCountField
                id="auto-import-count"
                label="Auto import how many people"
                value={autoImportCount}
                max={MAX_AUTO_IMPORT}
                help="Runs in the background: searches for you and adds people to this list."
                onChange={(e) => {
                  const val = parseInt(e.target.value);
                  if (Number.isNaN(val)) return;
                  if (val > MAX_AUTO_IMPORT) setAutoImportCount(MAX_AUTO_IMPORT);
                  else setAutoImportCount(val);
                }}
              />
              <Button type="button" variant="outline" onClick={handleAutoImport} disabled={isProcessing || !account || !leadSheetId} className="w-full max-sm:h-11">
                {isAutoImporting ? (
                  <>
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                    Auto Importing...
                  </>
                ) : (
                  <>
                    <Zap aria-hidden />
                    Auto Import
                  </>
                )}
              </Button>
            </div>
          </AudienceRail>
        }
        results={
          <ResultsPanel
            title="Search Results"
            loading={loadingFirst}
            empty={!loadingFirst && searchResults.length === 0}
            emptyTitle={hasSearched ? "No profiles found" : "Nothing to preview yet"}
            emptyBody={hasSearched ? "Try fewer or broader keywords and filters." : "Add keywords or filters, then press Search Profiles to preview the people you would import."}
            shown={searchResults.length}
            selectedCount={selectedProfiles.size}
            allSelected={allSelected}
            onToggleAll={handleSelectAll}
            onClearSelection={() => setSelectedProfiles(new Set())}
            hasMore={!!nextCursor}
            loadingMore={isSearching && searchResults.length > 0}
            onLoadMore={() => handleSearch(true)}
            selectionActions={
              <Button type="button" size="sm" onClick={handleImportSelected} disabled={selectedProfiles.size === 0 || isProcessing || !leadSheetId} className="max-sm:h-11">
                {isImporting ? (
                  <>
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />
                    Importing...
                  </>
                ) : (
                  `Import Selected (${selectedProfiles.size})`
                )}
              </Button>
            }
          >
            {searchResults.map((profile) => {
              const profileId = profile.id || profile.profile_id || "";
              return <ProfileRow key={profileId} id={`profile-${profileId}`} profile={profile} checked={selectedProfiles.has(profileId)} onToggle={() => toggleProfile(profileId)} />;
            })}
          </ResultsPanel>
        }
      />
    </div>
  );
}
