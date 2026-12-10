import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { leadsApi } from "@/lib/api/leads-api";
import { applySuggestion, currentSegment, shouldSearch } from "@/lib/jobRoleInput";

interface Suggestion {
  title: string;
  job_family: string | null;
  status: "approved" | "pending";
}

interface JobRoleInputProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Without a workspace the field is a plain input. */
  workspaceId?: string;
  placeholder?: string;
  className?: string;
}

/**
 * The job keywords field with role names suggested from the shared list as the user types. Any text is accepted: a role that is not on the
 * list works as typed, and is sent to our team to consider adding.
 */
export default function JobRoleInput({ id, value, onChange, workspaceId, placeholder, className }: JobRoleInputProps) {
  const [open, setOpen] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [searched, setSearched] = useState<string | null>(null);
  const latest = useRef(0);
  const segment = currentSegment(value).trim();

  useEffect(() => {
    if (!workspaceId || !shouldSearch(value)) {
      setSuggestions([]);
      setSearched(null);
      return;
    }
    const ticket = ++latest.current;
    const timer = setTimeout(async () => {
      const { data } = await leadsApi.suggestJobRoles(segment, workspaceId);
      if (ticket !== latest.current) return; // a newer keystroke is already being looked up
      setSuggestions(Array.isArray(data) ? data : []);
      setSearched(segment);
    }, 250);
    return () => clearTimeout(timer);
  }, [value, workspaceId, segment]);

  const exact = suggestions.some((s) => s.title.toLowerCase() === segment.toLowerCase());
  const showList = open && suggestions.length > 0 && !exact;
  const showHint = open && searched === segment && suggestions.length === 0 && segment.length >= 3;

  return (
    <div className="relative">
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder={placeholder}
        className={className}
        autoComplete="off"
        aria-autocomplete="list"
      />
      {showList && (
        <ul className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-lg border bg-popover p-1 text-sm text-popover-foreground shadow-lg" role="listbox">
          {suggestions.map((s) => (
            <li key={`${s.status}-${s.title}`}>
              <button
                type="button"
                role="option"
                aria-selected="false"
                className="flex min-h-9 w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none max-sm:min-h-11"
                onMouseDown={(e) => { e.preventDefault(); onChange(applySuggestion(value, s.title)); }}
              >
                <span className="min-w-0 truncate">{s.title}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{s.status === "pending" ? "Your suggestion" : s.job_family ?? ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {showHint && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          &quot;{segment}&quot; is not on our list yet. It still works for your leads, and we will send it to our team to consider adding.
        </p>
      )}
    </div>
  );
}
