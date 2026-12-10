import { Link } from "react-router-dom";
import { Building2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PROFILE_HREF, consumerById, type ProfileConsumerId } from "./consumers";

/**
 * The compact card on an agent's own setup page: "Uses your Business profile (edit)", one line on what it takes from there, and a link. Each agent
 * setup page keeps only its own specifics (schedule, limits, autonomy) and points here for the shared facts.
 */
export function UsesProfileCard({ consumer, className, line }: { consumer: ProfileConsumerId; className?: string; line?: string }) {
  const c = consumerById(consumer);
  return (
    <div role="note" data-uses-profile={consumer} className={cn("flex items-start gap-3 rounded-xl border bg-card px-4 py-3 text-sm", className)}>
      <Building2Icon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          Uses your Business profile{" "}
          <Link to={PROFILE_HREF} className="font-normal text-primary hover:underline">
            (edit)
          </Link>
        </p>
        <p className="text-xs text-muted-foreground">{line ?? c.usesLine}</p>
      </div>
    </div>
  );
}
