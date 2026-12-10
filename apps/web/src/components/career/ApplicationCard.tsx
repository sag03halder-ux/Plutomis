import { Link } from "react-router-dom";
import { BellIcon, UsersIcon } from "lucide-react";
import { StatusBadge } from "@/components/ds";
import type { Application, Stage } from "@/lib/api/career-api";
import { cn } from "@/lib/utils";
import { relativeDay, scoreTone } from "./career-format";
import { StageSelect } from "./StageSelect";

/** One job on the board or in a list: title, company, fit, next step, reminder (due in the warning tone), contacts, and the Move menu. */
export function ApplicationCard({ app, canWrite, onMove, quiet }: { app: Application; canWrite: boolean; onMove: (app: Application, stage: Stage) => void; quiet?: boolean }) {
  const name = `${app.title} at ${app.company_name || "an unnamed company"}`;
  return (
    <li className={cn("rounded-lg border bg-card transition-colors hover:border-foreground/20", quiet && "bg-muted/40")} data-testid="tracker-card">
      <div className="flex items-start gap-1 p-3 pb-1">
        <Link to={`/career/applications/${app.id}`} className="min-w-0 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Open ${name}`}>
          <p className="line-clamp-2 break-words text-sm font-medium">{app.title}</p>
          <p className="truncate text-xs text-muted-foreground">{[app.company_name, app.location].filter(Boolean).join(" · ") || "No company yet"}</p>
        </Link>
        {canWrite && <StageSelect variant="move" stage={app.stage} title={name} onChange={(s) => onMove(app, s)} />}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3 pt-1">
        {app.fit_score !== null && <StatusBadge tone={scoreTone(app.fit_score)}>Fit {app.fit_score}</StatusBadge>}
        {app.contacts > 0 && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><UsersIcon className="size-3" aria-hidden /> {app.contacts} {app.contacts === 1 ? "person" : "people"}</span>
        )}
        {app.reminder_at && (
          <StatusBadge tone={app.reminder_due ? "warning" : "neutral"} dot={false} className="gap-1">
            <BellIcon className="size-3" aria-hidden /> {app.reminder_due ? "Due" : "Reminder"} {relativeDay(app.reminder_at)}
          </StatusBadge>
        )}
        {app.next_step && <p className="w-full truncate text-xs text-muted-foreground" title={app.next_step}>Next: {app.next_step}</p>}
      </div>
    </li>
  );
}
