import { Link } from "react-router-dom";
import { splitBody, recordHref } from "@/components/messages/messages-model";
import { cn } from "@/lib/utils";

const URL_RE = /(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

const chip = "rounded bg-primary/10 px-1 font-medium text-primary";

/** A stored message body: plain text, links, @people, records and the @agent marker. Never raw HTML. */
export function MessageBody({ body, nameOf, className, suffix }: { body: string; nameOf: (id: string) => string; className?: string; suffix?: React.ReactNode }) {
  return (
    <p className={cn("whitespace-pre-wrap break-words text-sm leading-relaxed", className)}>
      {splitBody(body).map((part, i) => {
        if (part.kind === "user") return <span key={i} className={chip}>@{nameOf(part.id) !== "Member" ? nameOf(part.id) : part.label}</span>;
        if (part.kind === "agent") return <span key={i} className={chip}>{part.text}</span>;
        if (part.kind === "record") {
          const href = recordHref(part.type, part.id);
          return href ? (
            <Link key={i} to={href} className={cn(chip, "hover:underline")}>{part.label}</Link>
          ) : (
            <span key={i} className={chip}>{part.label}</span>
          );
        }
        return part.text.split(URL_RE).map((piece, j) =>
          j % 2 === 1 ? (
            <a key={`${i}-${j}`} href={piece} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">{piece}</a>
          ) : (
            <span key={`${i}-${j}`}>{piece}</span>
          ),
        );
      })}
      {suffix}
    </p>
  );
}
