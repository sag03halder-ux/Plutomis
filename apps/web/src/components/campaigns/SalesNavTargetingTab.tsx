"use client";

/**
 * Sales Navigator targeting tab.
 *
 * 1:1 port of v2/agency-site/components/campaigns/SalesNavTargetingTab.jsx,
 * adapted to use sitev2's `leadsApi` from @/lib/api/leads-api instead of
 * the legacy @/api/functions wrapper. UI structure (sidebar + main area,
 * Accordion sections, include/exclude filter badges, debounced auto-search)
 * is byte-equivalent in structure and behavior to the agency-site version.
 */

import { PictureOrFallback } from "@/components/ds/PictureOrFallback";
import { useState, useEffect, useCallback, useRef } from "react";
import { toast } from "sonner";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Building2,
  Briefcase,
  User,
  Heart,
  GitBranch,
  ArrowRightLeft,
  ListFilter,
  Search,
  Loader2,
  UserPlus,
  X,
  ChevronDown,
  Plus,
  Minus,
} from "lucide-react";
import { leadsApi } from "@/lib/api/leads-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";

// Helper hook for debouncing values
function useDebounce<T>(value: T, delay: number): T {
  const [debouncedValue, setDebouncedValue] = useState(value);
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delay);
    return () => {
      clearTimeout(handler);
    };
  }, [value, delay]);
  return debouncedValue;
}

// Inline port of agency-site/utils/leadSheetType.js isTargetingLeadSheet().
// Lead sheets are differentiated from real campaigns by source_type / type
// values and the absence of a `status` field.
const LEAD_SHEET_SOURCE_TYPES = new Set<string>([
  "linkedin_search",
  "sales_navigator",
  "post_engagers",
  "url_search",
  "custom_list",
  "incoming_invitations",
  "sent_connection_requests",
  "existing_connections",
  "feed_automation",
  "scheduled_post_campaigns",
  "icp_daily",
]);

function isTargetingLeadSheet(
  entity: any,
  explicit: boolean | undefined,
): boolean {
  if (explicit === true) return true;
  if (explicit === false) return false;
  if (!entity?.id) return false;
  if (entity._isLeadSheet === true) return true;
  const col = entity.$collectionId;
  if (col === "lead_sheets") return true;
  const st = entity.source_type || entity.type;
  if (st && LEAD_SHEET_SOURCE_TYPES.has(st)) return true;
  return entity.status === undefined || entity.status === null;
}

// Enhanced DynamicFilterInput component with include/exclude functionality
type FilterSelection = { include: any[]; exclude: any[] };

const DynamicFilterInput = ({
  apiType,
  accountId,
  selectedItems, // Now an object: { include: [], exclude: [] }
  onSelectionChange, // Now receives the updated { include: [], exclude: [] } object
  placeholder,
  allowExclude = true,
}: {
  apiType: string;
  accountId?: string | null;
  selectedItems: FilterSelection;
  onSelectionChange: (selection: FilterSelection) => void;
  placeholder: string;
  /** LinkedIn cannot exclude by group or by "connections of", so those two filters turn this off. */
  allowExclude?: boolean;
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const [options, setOptions] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  // why the suggestions could not be loaded; an empty list for a search that failed must not read as "no results"
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const debouncedSearchTerm = useDebounce(searchTerm, 500);

  useEffect(() => {
    const fetchOptions = async () => {
      if (!accountId) {
        setOptions([]);
        return;
      }
      if (debouncedSearchTerm.length < 2) {
        setOptions([]);
        return;
      }
      setIsLoading(true);
      setOptionsError(null);
      try {
        const { data, error: paramsError } = await leadsApi.getFilterParams({
          account_id: accountId,
          type: apiType,
          keywords: debouncedSearchTerm,
        });
        if (paramsError) {
          setOptionsError(paramsError.message);
          setOptions([]);
        } else if (data && (data as any).parameters) {
          const parameters = (data as any).parameters;
          const items = parameters?.items ?? parameters;
          const normalized = (Array.isArray(items) ? items : []).map(
            (item: any) =>
              item && typeof item === "object"
                ? { ...item, name: item.name ?? item.title ?? "" }
                : item,
          );
          const validParameters = normalized.filter(
            (item: any) => item && item.id && item.name && item.id !== "undefined",
          );
          setOptions(validParameters);
        } else {
          setOptions([]);
        }
      } catch (error) {
        console.error(`Failed to fetch ${apiType}`, error);
        setOptionsError(error instanceof Error ? error.message : "Could not load suggestions");
        setOptions([]);
      } finally {
        setIsLoading(false);
      }
    };
    if (accountId) fetchOptions();
  }, [debouncedSearchTerm, apiType, accountId]);

  const handleInclude = (item: any) => {
    if (!item || !item.id || !item.name) return;

    const newSelection: FilterSelection = {
      include: [...(selectedItems.include || [])],
      exclude: [...(selectedItems.exclude || [])],
    };

    newSelection.exclude = newSelection.exclude.filter(
      (i: any) => i && i.id !== item.id,
    );

    const existsInInclude = newSelection.include.some(
      (i: any) => i && i.id === item.id,
    );
    if (!existsInInclude) {
      newSelection.include.push(item);
    }

    onSelectionChange(newSelection);
  };

  const handleExclude = (item: any) => {
    if (!allowExclude) return;
    if (!item || !item.id || !item.name) return;

    const newSelection: FilterSelection = {
      include: [...(selectedItems.include || [])],
      exclude: [...(selectedItems.exclude || [])],
    };

    newSelection.include = newSelection.include.filter(
      (i: any) => i && i.id !== item.id,
    );

    const existsInExclude = newSelection.exclude.some(
      (i: any) => i && i.id === item.id,
    );
    if (!existsInExclude) {
      newSelection.exclude.push(item);
    }

    onSelectionChange(newSelection);
  };

  const toggleIncludeExclude = (item: any, currentType: "include" | "exclude") => {
    if (!allowExclude && currentType === "include") return;
    const newSelection: FilterSelection = {
      include: [...(selectedItems.include || [])],
      exclude: [...(selectedItems.exclude || [])],
    };

    if (currentType === "include") {
      newSelection.include = newSelection.include.filter(
        (i: any) => i && i.id !== item.id,
      );
      if (
        !newSelection.exclude.some((i: any) => i && i.id === item.id)
      ) {
        newSelection.exclude.push(item);
      }
    } else {
      newSelection.exclude = newSelection.exclude.filter(
        (i: any) => i && i.id !== item.id,
      );
      if (
        !newSelection.include.some((i: any) => i && i.id === item.id)
      ) {
        newSelection.include.push(item);
      }
    }

    onSelectionChange(newSelection);
  };

  const removeItem = (item: any, type: "include" | "exclude") => {
    const newSelection: FilterSelection = {
      include: [...(selectedItems.include || [])],
      exclude: [...(selectedItems.exclude || [])],
    };
    if (type === "include") {
      newSelection.include = newSelection.include.filter(
        (i: any) => i && i.id !== item.id,
      );
    } else {
      newSelection.exclude = newSelection.exclude.filter(
        (i: any) => i && i.id !== item.id,
      );
    }
    onSelectionChange(newSelection);
  };

  const totalSelected =
    (selectedItems.include?.length || 0) + (selectedItems.exclude?.length || 0);

  return (
    <div className="space-y-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            className="w-full justify-start text-left font-normal h-9 border-border hover:bg-accent hover:text-accent-foreground transition-colors"
          >
            <Search className="mr-2 h-4 w-4" />
            {totalSelected > 0 ? `${totalSelected} selected` : placeholder}
            <ChevronDown className="ml-auto h-4 w-4 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="w-96 p-0 border-border bg-popover shadow-lg"
          align="start"
          side="bottom"
          sideOffset={4}
        >
          <Command className="rounded-lg border-0">
            <CommandInput
              placeholder="Type at least 2 characters to search..."
              value={searchTerm}
              onValueChange={setSearchTerm}
              className="h-11 border-0 focus:ring-0"
            />
            <CommandList className="max-h-60">
              {isLoading ? (
                <div className="flex justify-center items-center py-10">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : (
                <>
                  {options.length > 0 ? (
                    <CommandGroup className="p-1.5">
                      {options.map((option: any) => {
                        const isIncluded = selectedItems.include?.some(
                          (i: any) => i && i.id === option.id,
                        );
                        const isExcluded = selectedItems.exclude?.some(
                          (i: any) => i && i.id === option.id,
                        );

                        return (
                          <CommandItem
                            key={option.id}
                            value={option.name}
                            onSelect={() => {
                              // Prevent default selection - only buttons handle actions
                              return;
                            }}
                            className={`flex items-center gap-3 px-3 py-3 rounded-md transition-all cursor-default ${
                              isIncluded
                                ? "bg-green-500/10 border border-green-500/30 shadow-sm"
                                : isExcluded
                                  ? "bg-red-500/10 border border-red-500/30 shadow-sm"
                                  : "hover:bg-accent/50 border border-transparent"
                            }`}
                          >
                            <div className="flex-1 min-w-0">
                              <span
                                className={`block text-sm leading-5 break-words ${
                                  isExcluded
                                    ? "text-red-400 font-medium"
                                    : isIncluded
                                      ? "text-green-400 font-medium"
                                      : "text-foreground"
                                }`}
                              >
                                {option.name}
                              </span>
                            </div>
                            <div
                              className="flex items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <TooltipProvider delayDuration={200}>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      size="sm"
                                      variant={isIncluded ? "default" : "outline"}
                                      className={`h-7 px-3 text-xs font-medium border-border transition-all ${
                                        isIncluded
                                          ? "bg-green-600 hover:bg-green-700 text-white border-green-600 shadow-sm"
                                          : "hover:bg-green-50 hover:text-green-700 hover:border-green-300 dark:hover:bg-green-950 dark:hover:text-green-400"
                                      }`}
                                      onClick={() => handleInclude(option)}
                                    >
                                      <Plus className="h-3 w-3 mr-1" />
                                      Include
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>Include this in your search</p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                              {allowExclude && (
                              <TooltipProvider delayDuration={200}>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      size="sm"
                                      variant={isExcluded ? "default" : "outline"}
                                      className={`h-7 px-3 text-xs font-medium border-border transition-all ${
                                        isExcluded
                                          ? "bg-red-600 hover:bg-red-700 text-white border-red-600 shadow-sm"
                                          : "hover:bg-red-50 hover:text-red-700 hover:border-red-300 dark:hover:bg-red-950 dark:hover:text-red-400"
                                      }`}
                                      onClick={() => handleExclude(option)}
                                    >
                                      <Minus className="h-3 w-3 mr-1" />
                                      Exclude
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    <p>Exclude this from your search</p>
                                  </TooltipContent>
                                </Tooltip>
                              </TooltipProvider>
                              )}
                            </div>
                          </CommandItem>
                        );
                      })}
                    </CommandGroup>
                  ) : (
                    <CommandEmpty>
                      <div className="py-8 text-center" role={optionsError ? "alert" : undefined}>
                        <p className="text-sm text-muted-foreground">
                          {optionsError
                            ? `Could not load suggestions: ${optionsError}`
                            : debouncedSearchTerm.length > 1
                            ? `No results found for "${debouncedSearchTerm}"`
                            : "Type at least 2 characters to search"}
                        </p>
                      </div>
                    </CommandEmpty>
                  )}
                </>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {/* Display selected items with include/exclude badges */}
      {(selectedItems.include?.length > 0 ||
        selectedItems.exclude?.length > 0) && (
        <div className="flex flex-wrap gap-2 mt-2">
          {selectedItems.include?.filter(Boolean).map((item: any) => (
            <Badge
              key={`include-${item.id}`}
              className="bg-green-500/10 text-green-400 border-green-500/30 flex items-center gap-1.5 hover:bg-green-500/20 hover:border-green-500/40 max-w-48 px-2.5 py-1 transition-all shadow-sm"
            >
              <Plus className="h-3 w-3 shrink-0" />
              <span className="truncate text-xs font-medium">{item.name}</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="ml-0.5 rounded-full hover:bg-green-500/30 p-0.5 transition-colors shrink-0 flex items-center justify-center">
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="border-border bg-popover shadow-lg">
                  {allowExclude && (
                    <DropdownMenuItem
                      onClick={() => toggleIncludeExclude(item, "include")}
                      className="cursor-pointer"
                    >
                      <Minus className="h-3.5 w-3.5 mr-2 text-red-500" />
                      Change to Exclude
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    onClick={() => removeItem(item, "include")}
                    className="text-red-600 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5 mr-2" />
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </Badge>
          ))}
          {selectedItems.exclude?.filter(Boolean).map((item: any) => (
            <Badge
              key={`exclude-${item.id}`}
              className="bg-red-500/10 text-red-400 border-red-500/30 flex items-center gap-1.5 hover:bg-red-500/20 hover:border-red-500/40 max-w-48 px-2.5 py-1 transition-all shadow-sm"
            >
              <Minus className="h-3 w-3 shrink-0" />
              <span className="truncate text-xs font-medium">{item.name}</span>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="ml-0.5 rounded-full hover:bg-red-500/30 p-0.5 transition-colors shrink-0 flex items-center justify-center">
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="border-border bg-popover shadow-lg">
                  <DropdownMenuItem
                    onClick={() => toggleIncludeExclude(item, "exclude")}
                    className="cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5 mr-2 text-green-500" />
                    Change to Include
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => removeItem(item, "exclude")}
                    className="text-red-600 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5 mr-2" />
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
};

// Helper component for a filter section within an accordion
const FilterSection = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <Accordion type="multiple" className="w-full">
    <AccordionItem value={title} className="border-border">
      <AccordionTrigger className="text-sm font-medium hover:no-underline py-2 text-foreground">
        {title}
      </AccordionTrigger>
      <AccordionContent className="pt-2 pb-4 space-y-3">
        {children}
      </AccordionContent>
    </AccordionItem>
  </Accordion>
);

// Define static filter options outside the component
const headcountRanges = [
  "1-10", "11-50", "51-200", "201-500", "501-1,000",
  "1,001-5,000", "5,000-10,000", "10,000+",
];
const companyTypes = [
  "Public Company", "Privately Held", "Self-Employed", "Government Agency", "Nonprofit",
];
const seniorityLevelOptions = [
  { label: "Owner / Partner", value: "owner/partner" },
  { label: "CXO", value: "cxo" },
  { label: "VP", value: "vice_president" },
  { label: "Director", value: "director" },
  { label: "Manager", value: "experienced_manager" },
  { label: "Entry Level Manager", value: "entry_level_manager" },
  { label: "Strategic", value: "strategic" },
  { label: "Senior", value: "senior" },
  { label: "Entry", value: "entry_level" },
  { label: "Training", value: "in_training" },
];
const profileLanguages = [
  { label: "Arabic", code: "ar" },
  { label: "English", code: "en" },
  { label: "Spanish", code: "es" },
  { label: "Portuguese", code: "pt" },
  { label: "Chinese", code: "zh" },
  { label: "French", code: "fr" },
  { label: "Italian", code: "it" },
  { label: "Russian", code: "ru" },
  { label: "German", code: "de" },
  { label: "Dutch", code: "nl" },
  { label: "Turkish", code: "tr" },
  { label: "Tagalog", code: "tl" },
  { label: "Polish", code: "pl" },
  { label: "Korean", code: "ko" },
  { label: "Japanese", code: "ja" },
  { label: "Malay", code: "ms" },
  { label: "Norwegian", code: "no" },
  { label: "Danish", code: "da" },
  { label: "Romanian", code: "ro" },
  { label: "Swedish", code: "sv" },
  { label: "Indonesian", code: "id" },
  { label: "Czech", code: "cs" },
];

interface SalesNavTargetingTabProps {
  campaign?: { id?: string; [k: string]: any };
  account?: { id?: string; account_id?: string; [k: string]: any } | null;
  accounts?: Array<{ id: string; name?: string }>;
  onAccountChange?: (accountId: string) => void;
  onLeadsImported?: (count: number) => void;
  isLeadSheet?: boolean;
  leadSheetId?: string;
}

export default function SalesNavTargetingTab({
  campaign,
  account,
  onLeadsImported,
  isLeadSheet,
}: SalesNavTargetingTabProps) {
  const { workspaceId } = useWorkspace();
  // Initialize state with all possible search parameters
  const [searchParams, setSearchParams] = useState<any>({
    keywords: "",
    company: { include: [], exclude: [] },
    past_company: { include: [], exclude: [] },
    industry: { include: [], exclude: [] },
    company_headcount: [],
    company_type: [],
    company_location: { include: [], exclude: [] },
    function: { include: [], exclude: [] },
    role: { include: [], exclude: [] },
    seniority: [],
    past_role: { include: [], exclude: [] },
    tenure_at_company: [],
    tenure_at_role: [],
    location: { include: [], exclude: [] },
    first_name: "",
    last_name: "",
    profile_language: [],
    tenure: [],
    groups: { include: [], exclude: [] },
    school: { include: [], exclude: [] },
    following_your_company: false,
    viewed_your_profile_recently: false,
    network_distance: [],
    connections_of: { include: [], exclude: [] },
    past_colleague: false,
    shared_experiences: false,
    changed_jobs: false,
    posted_on_linkedin: false,
  });
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedLeads, setSelectedLeads] = useState<Set<string>>(new Set());
  const [totalCount, setTotalCount] = useState(0);
  const [isAutoImporting, setIsAutoImporting] = useState(false);
  const [autoImportCount, setAutoImportCount] = useState(100);
  const [error, setError] = useState<string | null>(null);
  // Paging: Unipile's continuation token for the next 50 results, the exact (formatted) filters it belongs to,
  // and a counter so a slow response for old filters can never overwrite (or extend) a newer search.
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  // the last search failed at the API (not a message about the filters or a missing subscription), so the banner offers Try again
  const [searchFailed, setSearchFailed] = useState(false);
  const lastSearchParamsRef = useRef<Record<string, unknown> | null>(null);
  const searchRequestRef = useRef(0);

  // Debounce search parameters to prevent excessive API calls
  const debouncedSearchParams = useDebounce(searchParams, 700);

  // Memoized function for search logic to prevent unnecessary re-renders in useEffect
  const handleSearch = useCallback(async () => {
    const requestId = ++searchRequestRef.current;
    setSearchFailed(false);
    setNextCursor(null);
    lastSearchParamsRef.current = null;
    if (!account?.id) {
      setSearchResults([]);
      setTotalCount(0);
      setError(null);
      return;
    }

    // Check if all filter parameters are empty or default values
    const isFilterEmpty = Object.keys(debouncedSearchParams).every((key) => {
      const param = debouncedSearchParams[key];
      if (typeof param === "string") return param === "";
      if (Array.isArray(param)) return param.length === 0;
      if (typeof param === "boolean") return param === false;
      if (
        typeof param === "object" &&
        param !== null &&
        ("include" in param || "exclude" in param)
      ) {
        const validIncludes =
          param.include?.filter((item: any) => item && item.id && item.id !== "undefined") || [];
        const validExcludes =
          param.exclude?.filter((item: any) => item && item.id && item.id !== "undefined") || [];
        return validIncludes.length === 0 && validExcludes.length === 0;
      }
      return true;
    });

    if (isFilterEmpty) {
      setSearchResults([]);
      setTotalCount(0);
      setIsSearching(false);
      setError(null);
      return;
    }

    setIsSearching(true);
    setSearchResults([]);
    setSelectedLeads(new Set());
    setTotalCount(0);
    setError(null);

    // Format searchParams for the API, creating a deep copy to avoid mutating state
    const formattedParams = JSON.parse(JSON.stringify(debouncedSearchParams));

    // Transform the parameters to match Unipile's expected format
    Object.keys(formattedParams).forEach((key) => {
      const param = formattedParams[key];

      // Handle include/exclude objects (e.g., company, industry, location)
      if (
        typeof param === "object" &&
        param !== null &&
        !Array.isArray(param) &&
        ("include" in param || "exclude" in param)
      ) {
        const newParamValue: any = {};
        let hasContent = false;

        if (Array.isArray(param.include)) {
          const includeIds = param.include
            .filter((item: any) => item && item.id && item.id !== "undefined")
            .map((item: any) => item.id);
          if (includeIds.length > 0) {
            newParamValue.include = includeIds;
            hasContent = true;
          }
        }

        if (Array.isArray(param.exclude)) {
          const excludeIds = param.exclude
            .filter((item: any) => item && item.id && item.id !== "undefined")
            .map((item: any) => item.id);
          if (excludeIds.length > 0) {
            newParamValue.exclude = excludeIds;
            hasContent = true;
          }
        }

        if (hasContent) {
          formattedParams[key] = newParamValue;
        } else {
          delete formattedParams[key];
        }
      }
      // Handle empty arrays (e.g., company_headcount, seniority, profile_language)
      else if (Array.isArray(param) && param.length === 0) {
        delete formattedParams[key];
      }
      // Handle empty strings (e.g., keywords, first_name, last_name)
      else if (typeof param === "string" && param.trim() === "") {
        delete formattedParams[key];
      }
      // Handle false booleans (e.g., following_your_company, changed_jobs)
      else if (typeof param === "boolean" && param === false) {
        delete formattedParams[key];
      }
    });

    console.log("[SalesNav Search] Formatted params:", formattedParams);

    try {
      const { data, error: apiError } = await leadsApi.searchSalesNav({
        account_id: account.id,
        searchParams: formattedParams,
        workspace_id: workspaceId ?? undefined,
      });
      if (requestId !== searchRequestRef.current) return; // newer search started meanwhile

      // `leadsApi` never throws, it answers { data, error }. A refused or failed call (the account is gone, a rate limit, a server
      // error) used to land in the "unexpected response format" message below, which hid the real reason.
      if (apiError) {
        setError(apiError.message);
        setSearchFailed(true);
        setSearchResults([]);
        setTotalCount(0);
        return;
      }

      const payload = (data as any) ?? {};
      // Order matters: check error conditions FIRST. payload.items may be
      // an empty array `[]` which is truthy in JS, so a naive
      // `if (payload.items)` would silently swallow subscription errors
      // and show the "Start your search" empty state instead of the banner.
      if (payload && payload.needsUpgrade) {
        setError(
          payload.message ||
            "Sales Navigator subscription required. Please upgrade this LinkedIn account.",
        );
        setSearchResults([]);
        setTotalCount(0);
      } else if (payload && payload.error) {
        console.error("Search failed:", payload.error);
        let errorMessage = payload.error;
        if (payload.message) {
          errorMessage = payload.message;
        }
        if (payload.details) {
          if (Array.isArray(payload.details)) {
            errorMessage += "\n\nDetails:\n" + payload.details.map((d: any) => `- ${d}`).join("\n");
          } else if (typeof payload.details === "string") {
            errorMessage += "\n\nDetails: " + payload.details;
          }
        }
        setError(errorMessage);
        setSearchResults([]);
        setTotalCount(0);
      } else if (payload && payload.items) {
        setSearchResults(payload.items);
        setTotalCount(payload.paging?.total_count || payload.items.length);
        setNextCursor(payload.cursor || null);
        lastSearchParamsRef.current = formattedParams;
        setError(null);
      } else {
        setError("Search failed - unexpected response format");
        setSearchResults([]);
        setTotalCount(0);
      }
    } catch (err: any) {
      if (requestId !== searchRequestRef.current) return;
      console.error("Error searching profiles:", err);
      setError(err?.response?.data?.message || err?.message || "Failed to search profiles");
      setSearchResults([]);
      setTotalCount(0);
    } finally {
      if (requestId === searchRequestRef.current) setIsSearching(false);
    }
  }, [account?.id, debouncedSearchParams, workspaceId]);

  // Next 50 results for the SAME filters. The server only ever returned the first page, so a search with
  // thousands of matches could never show (or select, or import) more than 50 of them by hand.
  const handleLoadMore = useCallback(async () => {
    const cursor = nextCursor;
    const params = lastSearchParamsRef.current;
    if (!cursor || !params || !account?.id || isLoadingMore) return;
    const requestId = searchRequestRef.current;
    setIsLoadingMore(true);
    try {
      const { data, error: apiError } = await leadsApi.searchSalesNav({
        account_id: account.id,
        searchParams: params,
        cursor,
        workspace_id: workspaceId ?? undefined,
      });
      if (requestId !== searchRequestRef.current) return; // filters changed while loading
      const payload = (data as any) ?? {};
      if (apiError || payload.error || !Array.isArray(payload.items)) {
        toast.error("Couldn't load more results", { description: apiError?.message || payload.message || payload.error });
        return;
      }
      setSearchResults((prev: any[]) => {
        const seen = new Set(prev.map((l: any) => String(l.profile_id ?? l.id ?? "")));
        return [...prev, ...payload.items.filter((l: any) => !seen.has(String(l.profile_id ?? l.id ?? "")))];
      });
      setNextCursor(payload.cursor || null);
    } finally {
      setIsLoadingMore(false);
    }
  }, [nextCursor, account?.id, workspaceId, isLoadingMore]);

  // Trigger search when debouncedSearchParams or account changes
  useEffect(() => {
    handleSearch();
  }, [handleSearch]);

  // Handler for direct filter changes (now handles complex objects too)
  const handleFilterChange = useCallback((key: string, value: any) => {
    setSearchParams((prev: any) => ({ ...prev, [key]: value }));
  }, []);

  const handleSelectLead = (profile_id: string) => {
    setSelectedLeads((prev) => {
      const newSelected = new Set(prev);
      if (newSelected.has(profile_id)) newSelected.delete(profile_id);
      else newSelected.add(profile_id);
      return newSelected;
    });
  };

  // Sales Navigator items can carry their id as `id` only; keying on `profile_id` alone made one tick select every row.
  const leadKey = (lead: any): string => String(lead.profile_id ?? lead.id ?? "");

  const handleSelectAll = () => {
    if (selectedLeads.size === searchResults.length && searchResults.length > 0) {
      setSelectedLeads(new Set());
    } else {
      setSelectedLeads(new Set(searchResults.map((lead: any) => leadKey(lead))));
    }
  };

  const handleImportLeads = async () => {
    const leadsToImport = searchResults.filter((lead: any) => selectedLeads.has(leadKey(lead)));
    if (leadsToImport.length === 0) return;

    // Import exactly the rows that were ticked. This used to start an auto-import of the first N search
    // results (ignoring the selection), never reported a failure, and cleared the selection regardless.
    try {
      const target: { lead_sheet_id?: string; campaign_id?: string } =
        isTargetingLeadSheet(campaign, isLeadSheet) && campaign?.id
          ? { lead_sheet_id: campaign.id }
          : { campaign_id: campaign?.id };
      const { data, error } = await leadsApi.importLeads({ profiles: leadsToImport as any, ...target });
      if (error) {
        toast.error("Import failed", { description: error.message });
        return;
      }
      const imported = (data as any)?.imported ?? leadsToImport.length;
      const skipped = (data as any)?.skipped ?? 0;
      toast.success(`${imported} lead${imported === 1 ? "" : "s"} imported`, {
        description: skipped ? `${skipped} already in this list were skipped.` : undefined,
      });
      onLeadsImported?.(imported);
      setSelectedLeads(new Set());
    } catch (error: any) {
      toast.error("Import failed", { description: error?.message });
    }
  };

  // True when no real filter is set. Auto Import then asked Sales Navigator for "everyone" and imported up to
  // 2,000 arbitrary people into the list.
  const noFiltersSet = Object.keys(searchParams).every((key) => {
    const param = (searchParams as any)[key];
    if (typeof param === "string") return param.trim() === "";
    if (Array.isArray(param)) return param.length === 0;
    if (typeof param === "boolean") return param === false;
    if (typeof param === "object" && param !== null && ("include" in param || "exclude" in param)) {
      const ok = (item: any) => item && item.id && item.id !== "undefined";
      return !(param.include?.filter(ok).length || param.exclude?.filter(ok).length);
    }
    return true;
  });

  const handleAutoImport = async (e?: React.FormEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    console.log("[AutoImport] clicked", { account, campaign, autoImportCount });

    if (noFiltersSet) {
      toast.error("Add at least one filter before importing.");
      return;
    }
    if (!Number.isFinite(autoImportCount) || autoImportCount < 1) {
      toast.error("Enter how many leads to import (1 or more).");
      return;
    }

    if (!account || !campaign) {
      console.error("No account or campaign selected", { account, campaign });
      toast.error(
        !account
          ? "No LinkedIn account selected. Pick an account above before importing."
          : "No campaign context available. Reload the page and try again.",
      );
      return;
    }

    const importSearchParamsFormatted = JSON.parse(JSON.stringify(searchParams));
    Object.keys(importSearchParamsFormatted).forEach((key) => {
      const param = importSearchParamsFormatted[key];

      if (
        typeof param === "object" &&
        param !== null &&
        !Array.isArray(param) &&
        ("include" in param || "exclude" in param)
      ) {
        const newParamValue: any = {};
        let hasContent = false;

        if (Array.isArray(param.include)) {
          const includeIds = param.include
            .filter((item: any) => item && item.id && item.id !== "undefined")
            .map((item: any) => item.id);
          if (includeIds.length > 0) {
            newParamValue.include = includeIds;
            hasContent = true;
          }
        }

        if (Array.isArray(param.exclude)) {
          const excludeIds = param.exclude
            .filter((item: any) => item && item.id && item.id !== "undefined")
            .map((item: any) => item.id);
          if (excludeIds.length > 0) {
            newParamValue.exclude = excludeIds;
            hasContent = true;
          }
        }

        if (hasContent) {
          importSearchParamsFormatted[key] = newParamValue;
        } else {
          delete importSearchParamsFormatted[key];
        }
      } else if (Array.isArray(param) && param.length === 0) {
        delete importSearchParamsFormatted[key];
      } else if (typeof param === "string" && param.trim() === "") {
        delete importSearchParamsFormatted[key];
      } else if (typeof param === "boolean" && param === false) {
        delete importSearchParamsFormatted[key];
      }
    });

    setIsAutoImporting(true);
    try {
      const importParams: any = {
        target_count: Math.min(autoImportCount, 2000),
        search_params: {
          ...importSearchParamsFormatted,
          account_id: account.id,
        },
      };
      if (isTargetingLeadSheet(campaign, isLeadSheet) && campaign.id) {
        importParams.lead_sheet_id = campaign.id;
      } else {
        importParams.campaign_id = campaign.id;
      }
      const { data, error } = await leadsApi.autoImport(importParams);
      if (error) {
        console.error("Auto-import failed:", error);
        const msg = error.message || "Auto-import failed. Please try again.";
        toast.error("Auto-import failed", { description: msg });
        setError(msg);
        return;
      }
      if (data && (data as any).success === false) {
        const msg = (data as any).error?.message || (data as any).message || "Auto-import failed. Please try again.";
        console.error("Auto-import returned failure:", data);
        toast.error("Auto-import failed", { description: msg });
        setError(msg);
        return;
      }
      toast.success(
        `Auto Import started. Importing up to ${autoImportCount} leads in the background. Switch to the Audience tab to see them arrive.`,
      );
      onLeadsImported?.(autoImportCount);
    } catch (error: any) {
      console.error("Auto-import failed:", error);
      const message =
        error?.error?.message ||
        error?.message ||
        "Auto-import failed. Please try again.";
      toast.error("Auto-import failed", { description: message });
      setError(message);
    } finally {
      setIsAutoImporting(false);
    }
  };

  // Clear filters by resetting searchParams to initial state
  const handleClearFilters = () => {
    setSearchParams({
      keywords: "",
      company: { include: [], exclude: [] },
      past_company: { include: [], exclude: [] },
      industry: { include: [], exclude: [] },
      company_headcount: [],
      company_type: [],
      company_location: { include: [], exclude: [] },
      function: { include: [], exclude: [] },
      role: { include: [], exclude: [] },
      seniority: [],
      past_role: { include: [], exclude: [] },
      tenure_at_company: [],
      tenure_at_role: [],
      location: { include: [], exclude: [] },
      first_name: "",
      last_name: "",
      profile_language: [],
      tenure: [],
      groups: { include: [], exclude: [] },
      school: { include: [], exclude: [] },
      following_your_company: false,
      viewed_your_profile_recently: false,
      network_distance: [],
      connections_of: { include: [], exclude: [] },
      past_colleague: false,
      shared_experiences: false,
      changed_jobs: false,
      posted_on_linkedin: false,
    });
    setSearchResults([]);
    setSelectedLeads(new Set());
    setTotalCount(0);
    setError(null);
  };

  // Function to extract active filters for display
  const getActiveFilters = useCallback(() => {
    const filters: any[] = [];

    // Text inputs
    if (searchParams.keywords) {
      filters.push({
        id: "keywords",
        label: `Keywords: "${searchParams.keywords}"`,
        onRemove: () => handleFilterChange("keywords", ""),
      });
    }
    if (searchParams.first_name) {
      filters.push({
        id: "first_name",
        label: `First Name: "${searchParams.first_name}"`,
        onRemove: () => handleFilterChange("first_name", ""),
      });
    }
    if (searchParams.last_name) {
      filters.push({
        id: "last_name",
        label: `Last Name: "${searchParams.last_name}"`,
        onRemove: () => handleFilterChange("last_name", ""),
      });
    }

    // Boolean toggles
    if (searchParams.following_your_company) {
      filters.push({
        id: "following_your_company",
        label: "Following your company",
        onRemove: () => handleFilterChange("following_your_company", false),
      });
    }
    if (searchParams.viewed_your_profile_recently) {
      filters.push({
        id: "viewed_your_profile_recently",
        label: "Viewed your profile recently",
        onRemove: () => handleFilterChange("viewed_your_profile_recently", false),
      });
    }
    if (searchParams.past_colleague) {
      filters.push({
        id: "past_colleague",
        label: "Past colleague",
        onRemove: () => handleFilterChange("past_colleague", false),
      });
    }
    if (searchParams.shared_experiences) {
      filters.push({
        id: "shared_experiences",
        label: "Shared experiences",
        onRemove: () => handleFilterChange("shared_experiences", false),
      });
    }
    if (searchParams.changed_jobs) {
      filters.push({
        id: "changed_jobs",
        label: "Changed jobs",
        onRemove: () => handleFilterChange("changed_jobs", false),
      });
    }
    if (searchParams.posted_on_linkedin) {
      filters.push({
        id: "posted_on_linkedin",
        label: "Posted on LinkedIn",
        onRemove: () => handleFilterChange("posted_on_linkedin", false),
      });
    }

    // Array selections (e.g., headcount, seniority)
    const arrayMappings: Record<string, string> = {
      company_headcount: "Headcount",
      company_type: "Company Type",
      profile_language: "Language",
    };
    Object.entries(arrayMappings).forEach(([key, prefix]) => {
      searchParams[key]?.forEach((item: any) => {
        if (key === "profile_language") {
          const langOption = profileLanguages.find((l) => l.code === item);
          if (langOption) {
            filters.push({
              id: `${key}-${item}`,
              label: `${prefix}: ${langOption.label}`,
              onRemove: () =>
                handleFilterChange(key, searchParams[key].filter((i: any) => i !== item)),
            });
          }
        } else {
          filters.push({
            id: `${key}-${item}`,
            label: `${prefix}: ${item}`,
            onRemove: () =>
              handleFilterChange(key, searchParams[key].filter((i: any) => i !== item)),
          });
        }
      });
    });

    // Handle seniority specifically
    searchParams.seniority?.forEach((value: string) => {
      const option = seniorityLevelOptions.find((opt) => opt.value === value);
      if (option) {
        filters.push({
          id: `seniority-${value}`,
          label: `Seniority: ${option.label}`,
          onRemove: () =>
            handleFilterChange(
              "seniority",
              searchParams.seniority.filter((v: string) => v !== value),
            ),
        });
      }
    });

    // Handle network_distance specifically
    searchParams.network_distance?.forEach((value: string) => {
      filters.push({
        id: `network_distance-${value}`,
        label: `Connection Degree: ${value}`,
        onRemove: () =>
          handleFilterChange(
            "network_distance",
            searchParams.network_distance.filter((v: string) => v !== value),
          ),
      });
    });

    // DynamicFilterInput selections (include/exclude arrays)
    const dynamicFilterMappings: Record<string, string> = {
      company: "Current Company",
      past_company: "Past Company",
      industry: "Industry",
      company_location: "Company Location",
      function: "Function",
      role: "Current Role",
      past_role: "Past Role",
      location: "Geography",
      groups: "Group",
      school: "School",
      connections_of: "Connections of",
    };

    Object.entries(dynamicFilterMappings).forEach(([key, prefix]) => {
      searchParams[key]?.include?.filter(Boolean).forEach((item: any) => {
        if (item.id && item.name) {
          filters.push({
            id: `${key}-include-${item.id}`,
            label: `${prefix}: ${item.name}`,
            type: "include",
            onRemove: () =>
              handleFilterChange(key, {
                ...searchParams[key],
                include: searchParams[key].include.filter((i: any) => i.id !== item.id),
              }),
          });
        }
      });

      searchParams[key]?.exclude?.filter(Boolean).forEach((item: any) => {
        if (item.id && item.name) {
          filters.push({
            id: `${key}-exclude-${item.id}`,
            label: `${prefix}: ${item.name}`,
            type: "exclude",
            onRemove: () =>
              handleFilterChange(key, {
                ...searchParams[key],
                exclude: searchParams[key].exclude.filter((i: any) => i.id !== item.id),
              }),
          });
        }
      });
    });

    return filters;
  }, [searchParams, handleFilterChange]);

  const activeFilters = getActiveFilters();
  const hasActiveFilters = activeFilters.length > 0;

  return (
    <div className="flex flex-col mt-8">
      {/* Error Banner */}
      {error && (
        <div className="bg-red-900/20 border border-red-700 text-red-300 px-4 py-3 rounded-lg mb-4 flex items-start gap-3">
          <div className="shrink-0 mt-0.5">
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
              <path
                fillRule="evenodd"
                d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z"
                clipRule="evenodd"
              />
            </svg>
          </div>
          <div className="flex-1">
            <p className="font-semibold">Sales Navigator Error</p>
            <p className="text-sm mt-1" style={{ whiteSpace: "pre-line" }}>
              {error}
            </p>
            {searchFailed && (
              <Button type="button" variant="outline" size="sm" className="mt-2 border-red-700 bg-transparent text-red-200 hover:bg-red-900/30" onClick={() => void handleSearch()}>
                Try again
              </Button>
            )}
            {error.includes("subscription") && (
              <p className="text-xs mt-2">
                💡 Tip: Switch to <strong>LinkedIn Search</strong> campaign type
                or upgrade this LinkedIn account to Sales Navigator Premium.
              </p>
            )}
          </div>
          <button
            onClick={() => setError(null)}
            className="shrink-0 text-red-300 hover:text-red-100"
          >
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
              <path
                fillRule="evenodd"
                d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                clipRule="evenodd"
              />
            </svg>
          </button>
        </div>
      )}

      {/* Main Content: Editor and Preview — two-pane layout, only inner ScrollAreas scroll */}
      <div className="flex h-[calc(100vh-220px)] min-h-[600px] gap-8 overflow-hidden">
        {/* Left Sidebar for Filters — fixed-height column with its own ScrollArea */}
        <div className="w-[350px] shrink-0 flex flex-col bg-card border border-border rounded-lg shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border">
            <h2 className="text-lg font-semibold flex items-center gap-2 text-foreground">
              <ListFilter className="w-5 h-5 mr-1 text-muted-foreground" />
              Search Filters
            </h2>
          </div>

          {/* Keywords Search Section */}
          <div className="p-4 border-b border-border">
            <Label className="text-sm font-medium text-foreground mb-2 block">
              Keywords
            </Label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
              <Input
                placeholder="e.g., software engineer..."
                value={searchParams.keywords}
                onChange={(e) => handleFilterChange("keywords", e.target.value)}
                className="pl-10 bg-background border-border"
              />
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              Type at least 2 characters to trigger search
            </p>
          </div>

          <ScrollArea className="flex-grow">
            <div className="p-4">
              <Accordion type="multiple" className="w-full">
                {/* Company Section */}
                <AccordionItem value="company" className="border-border">
                  <AccordionTrigger className="text-base font-semibold hover:no-underline text-foreground">
                    <span className="flex items-center text-left"><Building2 className="w-5 h-5 mr-3 shrink-0 text-muted-foreground" /> Company</span>
                  </AccordionTrigger>
                  <AccordionContent className="pl-8 pt-2 space-y-2">
                    <FilterSection title="Current company">
                      <DynamicFilterInput
                        apiType="COMPANY"
                        accountId={account?.id}
                        selectedItems={searchParams.company}
                        onSelectionChange={(selection) => handleFilterChange("company", selection)}
                        placeholder="Search current companies..."
                      />
                    </FilterSection>
                    <FilterSection title="Company headcount">
                      {headcountRanges.map((range) => (
                        <div key={range} className="flex items-center space-x-2">
                          <Checkbox
                            id={`headcount-${range}`}
                            className="border-border"
                            checked={searchParams.company_headcount.includes(range)}
                            onCheckedChange={(checked) => {
                              const current = searchParams.company_headcount;
                              const newSelection = checked
                                ? [...current, range]
                                : current.filter((r: string) => r !== range);
                              handleFilterChange("company_headcount", newSelection);
                            }}
                          />
                          <Label
                            htmlFor={`headcount-${range}`}
                            className="font-normal text-foreground"
                          >
                            {range}
                          </Label>
                        </div>
                      ))}
                    </FilterSection>
                    <FilterSection title="Past company">
                      <DynamicFilterInput
                        apiType="COMPANY"
                        accountId={account?.id}
                        selectedItems={searchParams.past_company}
                        onSelectionChange={(selection) =>
                          handleFilterChange("past_company", selection)
                        }
                        placeholder="Search past companies..."
                      />
                    </FilterSection>
                    <FilterSection title="Company type">
                      {companyTypes.map((type) => (
                        <div key={type} className="flex items-center space-x-2">
                          <Checkbox
                            id={`type-${type}`}
                            className="border-border"
                            checked={searchParams.company_type.includes(type)}
                            onCheckedChange={(checked) => {
                              const current = searchParams.company_type;
                              const newSelection = checked
                                ? [...current, type]
                                : current.filter((t: string) => t !== type);
                              handleFilterChange("company_type", newSelection);
                            }}
                          />
                          <Label
                            htmlFor={`type-${type}`}
                            className="font-normal text-foreground"
                          >
                            {type}
                          </Label>
                        </div>
                      ))}
                    </FilterSection>
                    <FilterSection title="Company headquarters location">
                      <DynamicFilterInput
                        apiType="LOCATION"
                        accountId={account?.id}
                        selectedItems={searchParams.company_location}
                        onSelectionChange={(selection) =>
                          handleFilterChange("company_location", selection)
                        }
                        placeholder="Search locations..."
                      />
                    </FilterSection>
                  </AccordionContent>
                </AccordionItem>

                {/* Role Section */}
                <AccordionItem value="role" className="border-border">
                  <AccordionTrigger className="text-base font-semibold hover:no-underline text-foreground">
                    <span className="flex items-center text-left"><Briefcase className="w-5 h-5 mr-3 shrink-0 text-muted-foreground" /> Role</span>
                  </AccordionTrigger>
                  <AccordionContent className="pl-8 pt-2 space-y-2">
                    <FilterSection title="Function">
                      <DynamicFilterInput
                        apiType="DEPARTMENT"
                        accountId={account?.id}
                        selectedItems={searchParams.function}
                        onSelectionChange={(selection) =>
                          handleFilterChange("function", selection)
                        }
                        placeholder="Search functions..."
                      />
                    </FilterSection>
                    <FilterSection title="Current job title">
                      <DynamicFilterInput
                        apiType="JOB_TITLE"
                        accountId={account?.id}
                        selectedItems={searchParams.role}
                        onSelectionChange={(selection) =>
                          handleFilterChange("role", selection)
                        }
                        placeholder="Search job titles..."
                      />
                    </FilterSection>
                    <FilterSection title="Seniority level">
                      {seniorityLevelOptions.map((option) => (
                        <div key={option.value} className="flex items-center space-x-2">
                          <Checkbox
                            id={`level-${option.value}`}
                            className="border-border"
                            checked={searchParams.seniority.includes(option.value)}
                            onCheckedChange={(checked) => {
                              const current = searchParams.seniority;
                              const newSelection = checked
                                ? [...current, option.value]
                                : current.filter((l: string) => l !== option.value);
                              handleFilterChange("seniority", newSelection);
                            }}
                          />
                          <Label
                            htmlFor={`level-${option.value}`}
                            className="font-normal text-foreground"
                          >
                            {option.label}
                          </Label>
                        </div>
                      ))}
                    </FilterSection>
                    <FilterSection title="Past job title">
                      <DynamicFilterInput
                        apiType="JOB_TITLE"
                        accountId={account?.id}
                        selectedItems={searchParams.past_role}
                        onSelectionChange={(selection) =>
                          handleFilterChange("past_role", selection)
                        }
                        placeholder="Search past job titles..."
                      />
                    </FilterSection>
                  </AccordionContent>
                </AccordionItem>

                {/* Personal Section */}
                <AccordionItem value="personal" className="border-border">
                  <AccordionTrigger className="text-base font-semibold hover:no-underline text-foreground">
                    <span className="flex items-center text-left"><User className="w-5 h-5 mr-3 shrink-0 text-muted-foreground" /> Personal</span>
                  </AccordionTrigger>
                  <AccordionContent className="pl-8 pt-2 space-y-2">
                    <FilterSection title="Geography">
                      <DynamicFilterInput
                        apiType="LOCATION"
                        accountId={account?.id}
                        selectedItems={searchParams.location}
                        onSelectionChange={(selection) =>
                          handleFilterChange("location", selection)
                        }
                        placeholder="Search geographies..."
                      />
                    </FilterSection>
                    <FilterSection title="Industry">
                      <DynamicFilterInput
                        apiType="SALES_INDUSTRY"
                        accountId={account?.id}
                        selectedItems={searchParams.industry}
                        onSelectionChange={(selection) =>
                          handleFilterChange("industry", selection)
                        }
                        placeholder="Search industries..."
                      />
                    </FilterSection>
                    <FilterSection title="First name">
                      <Input
                        placeholder="e.g., John"
                        value={searchParams.first_name}
                        onChange={(e) => handleFilterChange("first_name", e.target.value)}
                        className="bg-background border-border"
                      />
                    </FilterSection>
                    <FilterSection title="Last name">
                      <Input
                        placeholder="e.g., Doe"
                        value={searchParams.last_name}
                        onChange={(e) => handleFilterChange("last_name", e.target.value)}
                        className="bg-background border-border"
                      />
                    </FilterSection>
                    <FilterSection title="Profile language">
                      {profileLanguages.map((lang) => (
                        <div key={lang.code} className="flex items-center space-x-2">
                          <Checkbox
                            id={`lang-${lang.code}`}
                            className="border-border"
                            checked={searchParams.profile_language.includes(lang.code)}
                            onCheckedChange={(checked) => {
                              const current = searchParams.profile_language;
                              const newSelection = checked
                                ? [...current, lang.code]
                                : current.filter((l: string) => l !== lang.code);
                              handleFilterChange("profile_language", newSelection);
                            }}
                          />
                          <Label
                            htmlFor={`lang-${lang.code}`}
                            className="font-normal text-foreground"
                          >
                            {lang.label}
                          </Label>
                        </div>
                      ))}
                    </FilterSection>
                    <FilterSection title="Groups">
                      <DynamicFilterInput
                        apiType="GROUPS"
                        accountId={account?.id}
                        selectedItems={searchParams.groups}
                        onSelectionChange={(selection) =>
                          handleFilterChange("groups", selection)
                        }
                        placeholder="Search groups..."
                        allowExclude={false}
                      />
                    </FilterSection>
                    <FilterSection title="School">
                      <DynamicFilterInput
                        apiType="SCHOOL"
                        accountId={account?.id}
                        selectedItems={searchParams.school}
                        onSelectionChange={(selection) =>
                          handleFilterChange("school", selection)
                        }
                        placeholder="Search schools..."
                      />
                    </FilterSection>
                  </AccordionContent>
                </AccordionItem>

                {/* Buyer Intent Section */}
                <AccordionItem value="buyer-intent" className="border-border">
                  <AccordionTrigger className="text-base font-semibold hover:no-underline text-foreground">
                    <span className="flex items-center text-left"><Heart className="w-5 h-5 mr-3 shrink-0 text-muted-foreground" /> Buyer Intent</span>
                  </AccordionTrigger>
                  <AccordionContent className="pl-8 pt-2 space-y-3">
                    <div className="flex items-center justify-between">
                      <Label
                        htmlFor="following-company"
                        className="font-normal text-foreground"
                      >
                        Following your company
                      </Label>
                      <Switch
                        id="following-company"
                        checked={searchParams.following_your_company}
                        onCheckedChange={(checked) =>
                          handleFilterChange("following_your_company", checked)
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <Label
                        htmlFor="viewed-profile"
                        className="font-normal text-foreground"
                      >
                        Viewed your profile recently
                      </Label>
                      <Switch
                        id="viewed-profile"
                        checked={searchParams.viewed_your_profile_recently}
                        onCheckedChange={(checked) =>
                          handleFilterChange("viewed_your_profile_recently", checked)
                        }
                      />
                    </div>
                  </AccordionContent>
                </AccordionItem>

                {/* Best Path In Section */}
                <AccordionItem value="best-path-in" className="border-border">
                  <AccordionTrigger className="text-base font-semibold hover:no-underline text-foreground">
                    <span className="flex items-center text-left"><GitBranch className="w-5 h-5 mr-3 shrink-0 text-muted-foreground" /> Best Path In</span>
                  </AccordionTrigger>
                  <AccordionContent className="pl-8 pt-2 space-y-2">
                    <FilterSection title="Connection">
                      <div className="space-y-2">
                        {["1st", "2nd", "3rd"].map((degree) => (
                          <div key={degree} className="flex items-center space-x-2">
                            <Checkbox
                              id={`degree-${degree}`}
                              className="border-border"
                              checked={searchParams.network_distance.includes(degree)}
                              onCheckedChange={(checked) => {
                                const current = searchParams.network_distance;
                                const newSelection = checked
                                  ? [...current, degree]
                                  : current.filter((d: string) => d !== degree);
                                handleFilterChange("network_distance", newSelection);
                              }}
                            />
                            <Label
                              htmlFor={`degree-${degree}`}
                              className="font-normal text-foreground"
                            >
                              {degree} degree
                            </Label>
                          </div>
                        ))}
                      </div>
                    </FilterSection>
                    <FilterSection title="Connections of">
                      <DynamicFilterInput
                        apiType="PEOPLE"
                        accountId={account?.id}
                        selectedItems={searchParams.connections_of}
                        onSelectionChange={(selection) =>
                          handleFilterChange("connections_of", selection)
                        }
                        placeholder="Search people..."
                        allowExclude={false}
                      />
                    </FilterSection>
                    <div className="flex items-center justify-between py-2">
                      <Label
                        htmlFor="past-colleague"
                        className="font-normal text-foreground"
                      >
                        Past colleague
                      </Label>
                      <Switch
                        id="past-colleague"
                        checked={searchParams.past_colleague}
                        onCheckedChange={(checked) =>
                          handleFilterChange("past_colleague", checked)
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between py-2">
                      <Label
                        htmlFor="shared-experiences"
                        className="font-normal text-foreground"
                      >
                        Shared experiences
                      </Label>
                      <Switch
                        id="shared-experiences"
                        checked={searchParams.shared_experiences}
                        onCheckedChange={(checked) =>
                          handleFilterChange("shared_experiences", checked)
                        }
                      />
                    </div>
                  </AccordionContent>
                </AccordionItem>

                {/* Recent Updates Section */}
                <AccordionItem value="recent-updates" className="border-border">
                  <AccordionTrigger className="text-base font-semibold hover:no-underline text-foreground">
                    <span className="flex items-center text-left"><ArrowRightLeft className="w-5 h-5 mr-3 shrink-0 text-muted-foreground" /> Recent Updates</span>
                  </AccordionTrigger>
                  <AccordionContent className="pl-8 pt-2 space-y-3">
                    <div className="flex items-center justify-between">
                      <Label
                        htmlFor="changed-jobs"
                        className="font-normal text-foreground"
                      >
                        Changed jobs
                      </Label>
                      <Switch
                        id="changed-jobs"
                        checked={searchParams.changed_jobs}
                        onCheckedChange={(checked) =>
                          handleFilterChange("changed_jobs", checked)
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between">
                      <Label
                        htmlFor="posted-linkedin"
                        className="font-normal text-foreground"
                      >
                        Posted on LinkedIn
                      </Label>
                      <Switch
                        id="posted-linkedin"
                        checked={searchParams.posted_on_linkedin}
                        onCheckedChange={(checked) =>
                          handleFilterChange("posted_on_linkedin", checked)
                        }
                      />
                    </div>
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            </div>
          </ScrollArea>

          <div className="p-4 mt-auto border-t border-border space-y-3">
            <Button variant="secondary" className="w-full" onClick={handleClearFilters}>
              Clear All Filters
            </Button>
          </div>
        </div>

        {/* Main Content Area for Results — fixed-height column with its own ScrollArea */}
        <div className="flex-1 min-w-0 flex flex-col bg-card border border-border rounded-lg shadow-sm overflow-hidden">
          <div className="p-4 border-b border-border shrink-0">
              <div className="flex justify-between items-center mb-3">
                <h3 className="text-lg font-semibold">
                  Search Results{" "}
                  <span className="text-sm text-muted-foreground font-normal">
                    ({totalCount.toLocaleString()} found)
                  </span>
                </h3>
                <div className="flex items-center gap-3">
                  <Button
                    size="sm"
                    onClick={handleImportLeads}
                    disabled={selectedLeads.size === 0 || isAutoImporting}
                  >
                    <UserPlus className="w-4 h-4 mr-2" />
                    Import ({selectedLeads.size})
                  </Button>
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      value={autoImportCount}
                      onChange={(e) => {
                        const val = parseInt(e.target.value) || 0;
                        if (val > 2000) setAutoImportCount(2000);
                        else setAutoImportCount(val);
                      }}
                      className="w-20 h-9 bg-background border-border"
                      min="1"
                      max="2000"
                    />
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => handleAutoImport()}
                      disabled={isAutoImporting || isSearching || noFiltersSet}
                      className="bg-primary hover:bg-primary/90"
                    >
                      {isAutoImporting ? (
                        <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      ) : null}
                      Auto Import
                    </Button>
                  </div>
                </div>
              </div>

              {hasActiveFilters && (
                <div className="flex items-center gap-2 flex-wrap text-sm text-muted-foreground">
                  <span className="font-medium mr-1">Selected Filters:</span>
                  {activeFilters.map((filter: any) => (
                    <Badge
                      key={filter.id}
                      variant="outline"
                      className={`flex items-center gap-1.5 font-normal ${
                        filter.type === "include"
                          ? "bg-green-900/50 border-green-700 text-green-300"
                          : filter.type === "exclude"
                            ? "bg-red-900/50 border-red-700 text-red-300"
                            : "border-border"
                      }`}
                    >
                      {filter.label}
                      <button
                        type="button"
                        onClick={filter.onRemove}
                        className="ml-1 rounded-full hover:bg-muted-foreground/20 p-0.5"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleClearFilters}
                    className="h-auto px-2 py-1 text-xs"
                  >
                    Clear All
                  </Button>
                </div>
              )}
            </div>

            {isSearching && searchResults.length === 0 && !error ? (
              <div className="flex-1 flex items-center justify-center">
                <Loader2 className="w-8 h-8 text-primary animate-spin" />
              </div>
            ) : searchResults.length === 0 && !isSearching && !error ? (
              <div className="flex-1 flex items-center justify-center">
                <div className="text-center">
                  <Search className="w-12 h-12 text-muted-foreground/30 mx-auto mb-4" />
                  <h3 className="text-lg font-semibold text-foreground">
                    Start your search
                  </h3>
                  <p className="text-muted-foreground">
                    Use the filters on the left to build your lead list.
                  </p>
                </div>
              </div>
            ) : (
              <ScrollArea className="flex-1">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="p-4 w-12 text-left">
                        <Checkbox
                          checked={
                            selectedLeads.size === searchResults.length &&
                            searchResults.length > 0
                          }
                          onCheckedChange={handleSelectAll}
                        />
                      </th>
                      <th className="p-4 text-left font-medium text-muted-foreground">
                        Lead
                      </th>
                      <th className="p-4 text-left font-medium text-muted-foreground">
                        Location
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {searchResults.map((lead: any) => (
                      <tr
                        key={leadKey(lead)}
                        className="border-b border-border/50 hover:bg-secondary/50"
                      >
                        <td className="p-4">
                          <Checkbox
                            checked={selectedLeads.has(leadKey(lead))}
                            onCheckedChange={() => handleSelectLead(leadKey(lead))}
                          />
                        </td>
                        <td className="p-4">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-secondary overflow-hidden flex items-center justify-center">
                              <PictureOrFallback
                                src={lead.profile_picture_url}
                                alt={lead.name}
                                className="w-full h-full object-cover"
                                fallback={<User className="w-5 h-5 text-muted-foreground" />}
                              />
                            </div>
                            <div>
                              <p className="font-semibold text-foreground">{lead.name}</p>
                              <p className="text-muted-foreground text-xs">{lead.headline}</p>
                            </div>
                          </div>
                        </td>
                        <td className="p-4 text-muted-foreground">{lead.location}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollArea>
            )}
            {searchResults.length > 0 && (
              <div className="p-4 border-t border-border flex items-center justify-between gap-3">
                <span className="text-xs text-muted-foreground">
                  Showing {searchResults.length.toLocaleString()}
                  {totalCount > searchResults.length ? ` of ${totalCount.toLocaleString()}` : ""}
                </span>
                {nextCursor && (
                  <Button type="button" variant="outline" size="sm" onClick={handleLoadMore} disabled={isLoadingMore}>
                    {isLoadingMore ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                    Load more results
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
  );
}