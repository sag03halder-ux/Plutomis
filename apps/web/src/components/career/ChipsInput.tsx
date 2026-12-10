import { useId, useState } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** A short list of words (target roles, places): type and press Enter or Add; each one is a chip with a remove button. */
export function ChipsInput({ label, value, onChange, max, placeholder, disabled, hint }: { label: string; value: string[]; onChange: (v: string[]) => void; max: number; placeholder?: string; disabled?: boolean; hint?: string }) {
  const id = useId();
  const [text, setText] = useState("");
  const add = () => {
    const t = text.trim().slice(0, 80);
    if (!t || value.some((v) => v.toLowerCase() === t.toLowerCase()) || value.length >= max) return;
    onChange([...value, t]);
    setText("");
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={`${label} added`}>
          {value.map((v) => (
            <li key={v} className="inline-flex max-w-full items-center gap-1 rounded-full bg-secondary py-0.5 pl-2.5 pr-1 text-xs">
              <span className="truncate">{v}</span>
              {!disabled && (
                <button type="button" onClick={() => onChange(value.filter((x) => x !== v))} aria-label={`Remove ${v}`} className="rounded-full p-1 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:p-2">
                  <XIcon className="size-3" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <div className="flex gap-2">
          <Input id={id} value={text} maxLength={80} placeholder={value.length >= max ? `Up to ${max}` : placeholder} disabled={value.length >= max} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} className="max-sm:h-11" />
          <Button type="button" variant="outline" onClick={add} disabled={!text.trim() || value.length >= max} className="max-sm:h-11">Add</Button>
        </div>
      )}
    </div>
  );
}
