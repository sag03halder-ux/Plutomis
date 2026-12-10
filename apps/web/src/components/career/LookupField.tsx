import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { careerApi, type LinkedInRef } from "@/lib/api/career-api";
import { useCareerKey, failureOf } from "./career-hooks";

/**
 * A LinkedIn place or company picker: type at least 2 letters, wait a moment (each lookup is a LinkedIn call, so it waits 400ms after the last key),
 * pick from the list; picks are chips with a remove button.
 */
export function LookupField({ type, label, value, onChange, max }: { type: "location" | "company"; label: string; value: LinkedInRef[]; onChange: (v: LinkedInRef[]) => void; max: number }) {
  const id = useId();
  const { workspaceId, key } = useCareerKey();
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setTerm(text.trim()), 400);
    return () => clearTimeout(t);
  }, [text]);
  const q = useQuery({
    queryKey: key("lookup", type, term),
    enabled: !!workspaceId && term.length >= 2 && open,
    queryFn: ({ signal }) => careerApi.lookup(type, term, signal),
    staleTime: 30 * 60_000,
    retry: false,
  });
  const options = (q.data?.items ?? []).filter((o) => !value.some((v) => v.id === o.id));
  const full = value.length >= max;
  const pick = (o: LinkedInRef) => {
    onChange([...value, o]);
    setText("");
    setTerm("");
    setOpen(false);
  };
  return (
    <div className="relative space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={`${label} chosen`}>
          {value.map((v) => (
            <li key={v.id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-secondary py-0.5 pl-2.5 pr-1 text-xs">
              <span className="truncate">{v.label}</span>
              <button type="button" onClick={() => onChange(value.filter((x) => x.id !== v.id))} aria-label={`Remove ${v.label}`} className="rounded-full p-1 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:p-2">
                <XIcon className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Input
        id={id}
        value={text}
        disabled={full}
        placeholder={full ? `Up to ${max}` : type === "location" ? "Type a city or country" : "Type a company name"}
        onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
        role="combobox"
        aria-expanded={open && term.length >= 2}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        className="max-sm:h-11"
      />
      {open && term.length >= 2 && (
        <div id={`${id}-list`} role="listbox" aria-label={`${label} suggestions`} className="absolute z-30 mt-1 max-h-60 w-full overflow-y-auto rounded-md border bg-popover p-1 text-sm shadow-md">
          {q.isFetching && !q.data ? (
            <p className="px-2 py-1.5 text-muted-foreground">Looking on LinkedIn...</p>
          ) : q.isError ? (
            <p className="px-2 py-1.5 text-danger-fg">{failureOf(q.error).message}</p>
          ) : options.length === 0 ? (
            <p className="px-2 py-1.5 text-muted-foreground">No match. Try another spelling.</p>
          ) : (
            options.map((o) => (
              <button key={o.id} type="button" role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)} className="block w-full truncate rounded-sm px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none max-sm:py-3">
                {o.label}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}
