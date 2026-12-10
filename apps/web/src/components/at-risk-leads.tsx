"use client";

import { AlertCircleIcon, RefreshCwIcon } from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ds/StatusBadge";
import type { Tone } from "@/components/ds/tone";

/**
 * Leads that are going quiet. It draws only the leads it is given; it used to ship five invented people with invented reconnect
 * chances. With none, it says so.
 */
export interface AtRiskItem {
  name: string;
  company?: string;
  risk: "high" | "medium" | "low";
  /** "14d ago". */
  lastContact?: string;
  /** Why it is flagged, only when the data says. */
  reason?: string;
}

const RISK: Record<AtRiskItem["risk"], { label: string; tone: Tone }> = {
  high: { label: "High", tone: "danger" },
  medium: { label: "Medium", tone: "warning" },
  low: { label: "Low", tone: "info" },
};

const initialsOf = (name: string) => name.split(" ").map((p) => p[0]).join("").toUpperCase().slice(0, 2);

export function AtRiskLeads({ leads = [] }: { leads?: AtRiskItem[] }) {
  const highCount = leads.filter((l) => l.risk === "high").length;

  return (
    <section aria-labelledby="at-risk-title" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="flex items-center justify-between gap-2 p-4 pb-2">
        <h3 id="at-risk-title" className="flex items-center gap-1.5 text-base font-semibold leading-6">
          <AlertCircleIcon aria-hidden className="size-4 text-muted-foreground" />
          At-Risk Leads
        </h3>
        <StatusBadge tone={highCount > 0 ? "danger" : "neutral"}>{highCount} High</StatusBadge>
      </header>
      <div className="p-4 pt-2">
        {leads.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No at-risk leads detected.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {leads.map((lead) => {
              const cfg = RISK[lead.risk];
              return (
                <li key={lead.name} className="group flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-accent/60 focus-within:bg-accent/60">
                  <Avatar className="size-8 shrink-0 ring-1 ring-border">
                    <AvatarFallback className="bg-muted text-xs font-semibold">{initialsOf(lead.name)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{lead.name}</span>
                      <StatusBadge tone={cfg.tone} className="shrink-0">
                        {cfg.label}
                      </StatusBadge>
                    </div>
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      {lead.company && <span className="truncate">{lead.company}</span>}
                      {lead.lastContact && <span className="shrink-0">{lead.lastContact}</span>}
                    </div>
                    {lead.reason && <p className="truncate text-xs text-muted-foreground">{lead.reason}</p>}
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0 px-2 text-xs opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 max-sm:h-11 max-sm:opacity-100"
                  >
                    <RefreshCwIcon aria-hidden /> Re-engage
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
