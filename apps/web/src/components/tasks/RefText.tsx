import { Fragment } from "react";
import { Link } from "react-router-dom";
import { parseRefs } from "@plutomis/shared-constants";
import { entityHref } from "@/lib/tasks";
import { cn } from "@/lib/utils";

const chip = "inline-flex items-center rounded bg-muted px-1.5 py-0.5 align-baseline text-[0.85em] font-medium";

/**
 * Task or comment text with [Label](gp:type/id) references shown as chips. User references render
 * as @Name; records link to their page. Everything else is plain text with line breaks kept.
 */
export function RefText({ text, className }: { text: string; className?: string }) {
  const refs = parseRefs(text);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  refs.forEach((ref, i) => {
    if (ref.start > cursor) parts.push(<Fragment key={`t${i}`}>{text.slice(cursor, ref.start)}</Fragment>);
    if (ref.type === "user") {
      parts.push(
        <span key={`r${i}`} className={cn(chip, "text-primary")}>
          @{ref.label}
        </span>,
      );
    } else {
      const href = entityHref(ref.type, ref.id);
      parts.push(
        href ? (
          <Link key={`r${i}`} to={href} className={cn(chip, "text-primary hover:underline")} onClick={(e) => e.stopPropagation()}>
            {ref.label}
          </Link>
        ) : (
          <span key={`r${i}`} className={chip}>
            {ref.label}
          </span>
        ),
      );
    }
    cursor = ref.end;
  });
  if (cursor < text.length) parts.push(<Fragment key="tail">{text.slice(cursor)}</Fragment>);
  return <div className={cn("whitespace-pre-wrap break-words text-sm", className)}>{parts}</div>;
}
