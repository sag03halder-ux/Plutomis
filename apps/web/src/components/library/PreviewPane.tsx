"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronsUpDown, Shuffle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { leadsApi } from "@/lib/api/leads-api";
import { accountsApi } from "@/lib/api/accounts-api";
import { renderTemplate, type LeadSample, type SenderSample } from "@/lib/template-variables";
import { leadLabel, leadToSample, senderToSample } from "./library-model";

export interface PickedLead { id: string; label: string; sample: LeadSample }

const RECENT_KEY = "library.recentLeads";
const readRecent = (): PickedLead[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.slice(0, 5) : [];
  } catch {
    return [];
  }
};
const writeRecent = (l: PickedLead) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([l, ...readRecent().filter((x) => x.id !== l.id)].slice(0, 5)));
  } catch {
    /* private mode: the choice is just not remembered */
  }
};

/** The people the preview can use: a first page of the workspace's leads, and a search. Nothing is written. */
export function useSampleLeads(search = "") {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: ["message-library", workspaceId, "sample-leads", search],
    enabled: !!workspaceId,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await leadsApi.listPage({ workspaceId: workspaceId!, search, limit: search ? 8 : 25, orderBy: "recent" });
      if (error || !data) throw new Error(error?.message ?? "Could not load people");
      return data.leads.map((l) => ({ id: String((l as any).id), label: leadLabel(l as any), sample: leadToSample(l as any) })) as PickedLead[];
    },
  });
}

export function useSender(): SenderSample {
  const { workspaceId } = useWorkspace();
  const { data } = useQuery({
    queryKey: ["message-library", workspaceId, "sender"],
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data: accounts } = await accountsApi.listLinkedInAccounts({ workspace_id: workspaceId! });
      return senderToSample((accounts ?? [])[0] as any);
    },
  });
  return data ?? {};
}

interface Props {
  message: string;
  subject?: string | null;
  showSubject: boolean;
  picked: PickedLead | null;
  onPick: (l: PickedLead | null) => void;
}

/** The message filled in for a real person, with empty variables marked in place. A "Shuffle" tries another person. */
export function PreviewPane({ message, subject, showSubject, picked, onPick }: Props) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  const sample = useSampleLeads("");
  const found = useSampleLeads(debounced);
  const sender = useSender();
  const recent = useMemo(() => (open ? readRecent() : []), [open]);

  // the first person of the workspace is the default, so the preview is never the placeholder text
  useEffect(() => {
    if (!picked && sample.data?.length) onPick(sample.data[0]!);
  }, [picked, sample.data, onPick]);

  const choose = (l: PickedLead) => {
    writeRecent(l);
    onPick(l);
    setOpen(false);
  };
  const shuffle = () => {
    const pool = (sample.data ?? []).filter((l) => l.id !== picked?.id);
    if (pool.length) onPick(pool[Math.floor(Math.random() * pool.length)]!);
  };

  const body = picked ? renderTemplate(message, picked.sample, sender) : null;
  const subj = picked && subject ? renderTemplate(subject, picked.sample, sender) : null;
  const list = debounced ? found.data ?? [] : sample.data ?? [];

  return (
    <section aria-label="Preview" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">Preview with</h3>
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="outline" size="sm" className="h-8 max-w-[16rem] justify-between gap-2 font-normal" aria-label="Choose the person to preview with">
              <span className="truncate">{picked?.label ?? (sample.isLoading ? "Loading people" : "No people yet")}</span>
              <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72 p-2">
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or company" aria-label="Search people" className="mb-2 h-8" />
            {!debounced && recent.length > 0 && (
              <div className="mb-1">
                <p className="px-2 py-1 text-xs font-medium text-muted-foreground">Recent</p>
                {recent.map((l) => <PersonRow key={`r-${l.id}`} l={l} onChoose={choose} />)}
              </div>
            )}
            <p className="px-2 py-1 text-xs font-medium text-muted-foreground">{debounced ? "Results" : "People in your workspace"}</p>
            <div className="max-h-56 overflow-y-auto">
              {(debounced ? found.isFetching : sample.isLoading) ? <Skeleton className="m-2 h-8" /> : list.length === 0 ? <p className="px-2 py-3 text-sm text-muted-foreground">No one found.</p> : list.map((l) => <PersonRow key={l.id} l={l} onChoose={choose} />)}
            </div>
          </PopoverContent>
        </Popover>
        <Button variant="ghost" size="sm" className="h-8 gap-1.5" onClick={shuffle} disabled={!sample.data || sample.data.length < 2}>
          <Shuffle className="size-3.5" /> Shuffle
        </Button>
      </div>

      {sample.isError ? (
        <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">Could not load people to preview with. <button className="underline" onClick={() => sample.refetch()}>Retry</button></p>
      ) : !picked ? (
        <p className="rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">{sample.isLoading ? "Loading people" : "Add leads to a list to see this message filled in for a real person."}</p>
      ) : (
        <div className="rounded-xl border bg-muted/30 p-4">
          {showSubject && (
            <p className="mb-2 border-b pb-2 text-sm font-medium">{subj && subject ? <Rendered segments={subj.segments} /> : <span className="font-normal text-muted-foreground">No subject yet</span>}</p>
          )}
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{body && message ? <Rendered segments={body.segments} /> : <span className="text-muted-foreground">Write a message to see it here.</span>}</p>
          {body && (body.missing.length > 0 || body.unknown.length > 0) && (
            <p className="mt-3 border-t pt-2 text-xs text-muted-foreground">
              {body.missing.length > 0 && <>No value for {[...new Set(body.missing)].join(", ")} for {picked.label}. </>}
              {body.unknown.length > 0 && <>Not replaced when sent: {[...new Set(body.unknown)].join(", ")}.</>}
            </p>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">Nothing is sent or saved by the preview.</p>
    </section>
  );
}

function PersonRow({ l, onChoose }: { l: PickedLead; onChoose: (l: PickedLead) => void }) {
  return (
    <button type="button" onClick={() => onChoose(l)} className="flex w-full flex-col rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none">
      <span className="truncate">{l.label}</span>
      {l.sample.company && <span className="truncate text-xs text-muted-foreground">{l.sample.company}</span>}
    </button>
  );
}

function Rendered({ segments }: { segments: ReturnType<typeof renderTemplate>["segments"] }) {
  return (
    <>
      {segments.map((s, i) =>
        s.kind === "text" ? <span key={i}>{s.text}</span>
        : s.kind === "filled" ? <span key={i}>{s.text}</span>
        : s.kind === "missing" ? <mark key={i} className="rounded bg-amber-100 px-1 text-xs text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">{s.token} is empty</mark>
        : s.kind === "ai" ? <mark key={i} className={cn("rounded bg-sky-100 px-1 text-xs text-sky-900 dark:bg-sky-500/20 dark:text-sky-200")}>written by AI when sent</mark>
        : <mark key={i} className="rounded bg-red-100 px-1 text-xs text-red-900 dark:bg-red-500/20 dark:text-red-200">{s.text} is not replaced</mark>,
      )}
    </>
  );
}
