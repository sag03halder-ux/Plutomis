"use client";

/**
 * A tiny, safe renderer for the assistant's text: paragraphs, "-" / "1." lists,
 * **bold** and `code`. It only ever produces React text nodes, so model output
 * can never inject markup.
 */

import { Fragment } from "react";

function inline(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{part.slice(1, -1)}</code>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

type Block = { kind: "p"; lines: string[] } | { kind: "ul"; items: string[] } | { kind: "ol"; items: string[] };

export function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      blocks.push({ kind: "p", lines: [] }); // paragraph break marker
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const number = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const last = blocks[blocks.length - 1];
    if (bullet) {
      if (last?.kind === "ul") last.items.push(bullet[1]);
      else blocks.push({ kind: "ul", items: [bullet[1]] });
    } else if (number) {
      if (last?.kind === "ol") last.items.push(number[1]);
      else blocks.push({ kind: "ol", items: [number[1]] });
    } else if (last?.kind === "p") {
      last.lines.push(line); // a continuation line, or the first line after a blank-line marker
    } else {
      blocks.push({ kind: "p", lines: [line] });
    }
  }
  return blocks.filter((b) => b.kind !== "p" || b.lines.length > 0);
}

export function Markdownish({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className}>
      {toBlocks(text).map((b, i) =>
        b.kind === "p" ? (
          <p key={i} className="whitespace-pre-line leading-relaxed [&:not(:first-child)]:mt-3">{inline(b.lines.join("\n"))}</p>
        ) : b.kind === "ul" ? (
          <ul key={i} className="mt-2 list-disc space-y-1 pl-5 leading-relaxed">{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ul>
        ) : (
          <ol key={i} className="mt-2 list-decimal space-y-1 pl-5 leading-relaxed">{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</ol>
        ),
      )}
    </div>
  );
}
