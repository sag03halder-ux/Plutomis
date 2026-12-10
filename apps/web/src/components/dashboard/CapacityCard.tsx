"use client";

import { Link } from "react-router-dom";
import { PersonAvatar, SectionCard, StatusBadge, EmptyState } from "@/components/ds";
import { Skeleton } from "@/components/ui/skeleton";
import { capacityOf } from "@/lib/dashboard-model";
import type { CapacityResponse } from "@/lib/api/dashboard-api";
import { cn } from "@/lib/utils";

const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

/**
 * What each LinkedIn account has sent today against the daily budget the senders enforce. The bar fills toward the limit;
 * at the limit it says so in words (waiting, not broken). Counts reset at 00:00 UTC, shown in the viewer's local time.
 */
export function CapacityCard({ data, loading, error, onRetry }: { data?: CapacityResponse; loading: boolean; error: boolean; onRetry: () => void }) {
  return (
    <SectionCard
      title="Capacity today"
      footer={data && data.accounts.length > 0 ? `Counts start again at ${time(data.resets_at)} (00:00 UTC).` : undefined}
    >
      {loading ? (
        <div aria-busy="true" className="space-y-3">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-2 w-full" />
          <Skeleton className="h-2 w-full" />
        </div>
      ) : error ? (
        <EmptyState variant="error" title="Could not load capacity" action={{ label: "Retry", onClick: onRetry }} className="border-0 p-2" />
      ) : !data || data.accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No LinkedIn account is connected. <Link to="/accounts" className="font-medium text-primary hover:underline">Connect one</Link> to start sending.
        </p>
      ) : (
        <ul className="space-y-5">
          {data.accounts.map((a) => (
            <li key={a.id} className="space-y-2.5">
              <div className="flex items-center gap-2">
                <PersonAvatar name={a.name} src={a.picture_url} className="size-6" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.name}</span>
                {a.sending ? <StatusBadge tone="success">Connected</StatusBadge> : <StatusBadge tone="danger">{a.status.replace(/_/g, " ")}</StatusBadge>}
              </div>
              {a.channels.map((c) => {
                const cap = capacityOf(c.sent, c.limit);
                return (
                  <div key={c.key}>
                    <div className="flex items-baseline justify-between text-sm">
                      <span className="text-muted-foreground">{c.label}</span>
                      <span className="tabular-nums">
                        <span className="font-medium">{c.sent}</span> of {c.limit}
                        {cap.atLimit && <span className="ml-2 text-xs font-medium text-info-fg">Daily limit reached</span>}
                      </span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label={`${a.name} ${c.label.toLowerCase()} today`}
                      aria-valuemin={0}
                      aria-valuemax={c.limit}
                      aria-valuenow={Math.min(c.sent, c.limit)}
                      className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
                    >
                      <div className={cn("h-full rounded-full", cap.atLimit ? "bg-info" : "bg-primary", !a.sending && "opacity-40")} style={{ width: `${cap.percent}%` }} />
                    </div>
                  </div>
                );
              })}
              {!a.sending && <p className="text-xs text-muted-foreground">Not sending until it is reconnected.</p>}
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
