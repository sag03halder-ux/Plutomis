"use client";

import { useState, useCallback } from "react";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { Bold, Italic, Link2, Variable } from "lucide-react";

export interface RichTemplateEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  label?: string;
  rows?: number;
}

const VARIABLES = [
  { label: "First Name", value: "{{first_name}}" },
  { label: "Last Name", value: "{{last_name}}" },
  { label: "Company", value: "{{company}}" },
  { label: "Headline", value: "{{headline}}" },
  { label: "Connection Note", value: "{{connection_note}}" },
  { label: "Job Title", value: "{{job_title}}" },
  { label: "Location", value: "{{location}}" },
];

export function RichTemplateEditor({
  value,
  onChange,
  placeholder = "Write your message here...",
  label,
  rows = 6,
}: RichTemplateEditorProps) {
  const [showVariables, setShowVariables] = useState(false);
  const [activeFormats] = useState<Set<string>>(new Set());

  const insertText = useCallback(
    (text: string) => {
      onChange(value + text);
      setShowVariables(false);
    },
    [value, onChange],
  );

  const applyFormat = useCallback(
    (format: string) => {
      const textarea = document.querySelector(
        "[data-template-editor]",
      ) as HTMLTextAreaElement;
      if (!textarea) return;

      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const selectedText = value.substring(start, end);

      let newText = value;
      let newCursorPos = start;

      switch (format) {
        case "bold":
          newText =
            value.substring(0, start) + `**${selectedText}**` + value.substring(end);
          newCursorPos = start + selectedText.length + 4;
          break;
        case "italic":
          newText =
            value.substring(0, start) + `*${selectedText}*` + value.substring(end);
          newCursorPos = start + selectedText.length + 2;
          break;
        case "link":
          newText =
            value.substring(0, start) +
            `[${selectedText}](url)` +
            value.substring(end);
          newCursorPos = start + selectedText.length + 7;
          break;
      }

      onChange(newText);
      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(newCursorPos, newCursorPos);
      }, 0);
    },
    [value, onChange],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Tab to insert a variable
    if (e.key === "Tab") {
      e.preventDefault();
      insertText(" ");
    }
  };

  return (
    <div className="space-y-2">
      {label && <Label className="text-sm font-medium">{label}</Label>}

      {/* Toolbar */}
      <div className="flex items-center gap-1 flex-wrap border border-border rounded-md bg-muted/50 px-2 py-1.5">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "h-9 px-2 text-xs gap-1",
            activeFormats.has("bold") && "bg-accent text-accent-foreground",
          )}
          onClick={() => applyFormat("bold")}
          title="Bold" aria-label="Bold"
        >
          <Bold className="w-3.5 h-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "h-9 px-2 text-xs gap-1",
            activeFormats.has("italic") && "bg-accent text-accent-foreground",
          )}
          onClick={() => applyFormat("italic")}
          title="Italic" aria-label="Italic"
        >
          <Italic className="w-3.5 h-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "h-9 px-2 text-xs gap-1",
            activeFormats.has("link") && "bg-accent text-accent-foreground",
          )}
          onClick={() => applyFormat("link")}
          title="Link" aria-label="Link"
        >
          <Link2 className="w-3.5 h-3.5" />
        </Button>

        <div className="w-px h-5 bg-border mx-1" />

        {/* Variable dropdown */}
        <div className="relative">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(
              "h-9 px-2 text-xs gap-1",
              showVariables && "bg-accent text-accent-foreground",
            )}
            onClick={() => setShowVariables(!showVariables)}
            title="Insert variable" aria-haspopup="menu" aria-expanded={showVariables}
          >
            <Variable className="w-3.5 h-3.5" />
            <span>Variables</span>
          </Button>

          {showVariables && (
            <div className="absolute z-50 top-full left-0 mt-1 w-56 bg-popover border border-border rounded-md shadow-lg overflow-hidden">
              <div className="p-2 text-xs font-medium text-muted-foreground border-b border-border">
                Click to insert variable
              </div>
              <div className="py-1">
                {VARIABLES.map((v) => (
                  <button
                    key={v.value}
                    type="button"
                    onClick={() => insertText(v.value)}
                    className="w-full text-left px-3 py-1.5 text-xs hover:bg-accent transition-colors flex justify-between items-center"
                  >
                    <span>{v.label}</span>
                    <code className="text-[10px] bg-muted px-1.5 py-0.5 rounded text-muted-foreground">
                      {v.value}
                    </code>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Character count */}
        <div className="ml-auto text-[11px] text-muted-foreground tabular-nums">
          {value.length} chars
        </div>
      </div>

      {/* Textarea */}
      <div className="relative">
        <Textarea
          data-template-editor
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          rows={rows}
          className="resize-y font-mono text-sm"
        />
        {/* Variable highlight overlay (decorative) */}
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
          <div
            className="absolute inset-0 p-3 font-mono text-sm whitespace-pre-wrap break-words text-transparent caret-foreground"
            aria-hidden="true"
          >
            {value.split(/(\{\{[^}]+\}\})/).map((part, i) =>
              part.match(/^\{\{[^}]+\}\}$/) ? (
                <span
                  key={i}
                  className="bg-info-bg text-info-fg rounded px-1 py-0.5 text-[13px] font-medium"
                >
                  {part}
                </span>
              ) : (
                <span key={i}>{part}</span>
              ),
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
