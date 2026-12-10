import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { searchWorkspace, type SearchGroup } from "@/lib/api/files-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { queryKeys } from "@/lib/query";
import { groupsForMenu } from "@/components/command-menu/search-groups";

const MIN_CHARS = 2;
const NAME_LIMIT = 4;
const FILE_TEXT_LIMIT = 3;

/**
 * Live results for the command menu: one automatic search across everything (people and leads by name, job title,
 * company, email or LinkedIn address; campaigns, lead sheets, docs, tasks, files and whatever else is indexed), plus,
 * from three characters, a text search over file contents merged into the Files group. People and leads are shown as
 * one "People" group. Debounced, and the previous results stay on screen while the next ones load.
 */
export function useWorkspaceSearch(rawQuery: string, enabled: boolean) {
  const { workspaceId } = useWorkspace();
  const q = rawQuery.trim();
  const [debounced, setDebounced] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 200);
    return () => clearTimeout(t);
  }, [q]);

  const active = enabled && !!workspaceId && debounced.length >= MIN_CHARS;
  const query = useQuery({
    queryKey: queryKeys.search.results(workspaceId, debounced, "command-menu"),
    queryFn: async ({ signal }): Promise<SearchGroup[]> => {
      const [byName, byText] = await Promise.all([
        searchWorkspace({ q: debounced, mode: "auto", limit: NAME_LIMIT }, signal),
        debounced.length >= 3
          ? searchWorkspace({ q: debounced, types: ["file"], mode: "text", limit: FILE_TEXT_LIMIT }, signal).catch(() => ({ groups: [] as SearchGroup[] }))
          : Promise.resolve({ groups: [] as SearchGroup[] }),
      ]);
      const groups = byName.groups.map((g) => ({ ...g, results: [...g.results] }));
      const textFiles = byText.groups.find((g) => g.type === "file");
      if (textFiles) {
        const existing = groups.find((g) => g.type === "file");
        if (existing) {
          const seen = new Set(existing.results.map((r) => r.id));
          existing.results.push(...textFiles.results.filter((r) => !seen.has(r.id)));
          existing.total = Math.max(existing.total, existing.results.length);
        } else groups.push({ ...textFiles, results: [...textFiles.results] });
      }
      return groupsForMenu(groups, debounced);
    },
    enabled: active,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: false,
  });

  return {
    groups: active ? query.data ?? [] : [],
    /** a search is typed but its results have not arrived (first load or debounce pending) */
    pending: enabled && q.length >= MIN_CHARS && (q !== debounced || query.isFetching),
    failed: active && query.isError,
    active: enabled && q.length >= MIN_CHARS,
  };
}
