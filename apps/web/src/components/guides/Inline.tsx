import { Link } from "react-router-dom";
import { parseInline } from "@/lib/guides/inline";

/** Guide text with its small inline markup (bold, code, internal links) turned into elements. */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((t, i) => {
        switch (t.kind) {
          case "bold": return <strong key={i} className="font-semibold text-foreground">{t.text}</strong>;
          case "code": return <code key={i} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground">{t.text}</code>;
          case "link": return <Link key={i} to={t.to} className="font-medium text-primary underline underline-offset-2 hover:no-underline">{t.text}</Link>;
          default: return <span key={i}>{t.text}</span>;
        }
      })}
    </>
  );
}
