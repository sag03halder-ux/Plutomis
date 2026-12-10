/**
 * Picks LinkedIn locations (their ids are what the searches and job postings need). Looks names up through the existing filter-params route of the
 * chosen LinkedIn account, at most once per 400 ms of typing and only from 2 characters. Without an account it says so instead of failing.
 */
import { useEffect, useId, useState } from "react";
import { Loader2, MapPin, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { apiJson } from "@/lib/api/http";
import type { LocationRef } from "@/lib/api/recruit-api";

type Found = { id: string; title: string };

async function lookup(accountId: string, keywords: string, signal: AbortSignal): Promise<Found[]> {
  const qs = new URLSearchParams({ account_id: accountId, type: "LOCATION", keywords });
  const res = await apiJson<{ success: true; data: { parameters: any } }>(`/api/v1/unipile/filter-params?${qs}`, { signal });
  const raw = res.data?.parameters;
  const items = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];
  return items
    .map((i: any) => ({ id: String(i?.id ?? ""), title: String(i?.title ?? i?.name ?? "") }))
    .filter((i: Found) => /^\d+$/.test(i.id) && i.title)
    .slice(0, 8);
}

export function LocationPicker({ accountId, value, onChange, max = 10, disabled }: { accountId: string | null; value: LocationRef[]; onChange: (next: LocationRef[]) => void; max?: number; disabled?: boolean }) {
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<Found[]>([]);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const listId = useId();

  useEffect(() => {
    if (!accountId || term.trim().length < 2) { setFound([]); setState("idle"); return; }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      setState("loading");
      lookup(accountId, term.trim(), ctrl.signal).then((r) => { setFound(r); setState("idle"); }).catch((e) => { if (!ctrl.signal.aborted) { setFound([]); setState("error"); void e; } });
    }, 400);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [accountId, term]);

  const pick = (f: Found) => {
    if (!value.some((v) => v.id === f.id) && value.length < max) onChange([...value, { id: f.id, title: f.title }]);
    setTerm("");
    setFound([]);
  };

  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Chosen locations">
          {value.map((v) => (
            <li key={v.id} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-xs">
              <MapPin className="size-3 text-muted-foreground" aria-hidden />
              {v.title || v.id}
              {!disabled && (
                <button type="button" aria-label={`Remove ${v.title || v.id}`} onClick={() => onChange(value.filter((x) => x.id !== v.id))} className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <X className="size-3" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="relative">
        <Input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          disabled={disabled || !accountId || value.length >= max}
          placeholder={accountId ? "Type a city, region or country" : "Choose a LinkedIn account first"}
          aria-label="Find a LinkedIn location"
          aria-controls={listId}
          aria-autocomplete="list"
          className="max-sm:h-11"
        />
        {state === "loading" && <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Looking up" />}
      </div>
      {state === "error" && <p className="text-xs text-danger-fg" role="alert">Could not look that up on LinkedIn. Try again in a moment.</p>}
      {found.length > 0 && (
        <ul id={listId} role="listbox" aria-label="Matching locations" className="max-h-56 overflow-y-auto rounded-md border bg-popover p-1 shadow-sm">
          {found.map((f) => (
            <li key={f.id} role="option" aria-selected={false}>
              <button type="button" onClick={() => pick(f)} className="w-full rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:outline-none max-sm:py-3">
                {f.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
