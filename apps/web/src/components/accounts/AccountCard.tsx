"use client";

import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AccountView } from "./account-view";
import { formatRelative } from "./accounts-model";
import { AccountAvatar, AccountMenu, ChipRow, MeterBar, RefreshLabel, StatusPill, type AccountActions } from "./AccountParts";

/**
 * One account as a card: who it is, whether it works (pill, with the reason when it does not), what it is allowed to do,
 * when it last did something, and the actions. Settings is the main action; the rest sits in the menu.
 */
export function AccountCard({ view, actions, refreshing }: { view: AccountView; actions: AccountActions; refreshing: boolean }) {
  const headingId = `account-${view.provider}-${view.id}`;
  return (
    <article aria-labelledby={headingId} className={cn("flex min-w-0 flex-1 flex-col gap-4 rounded-lg border bg-card p-4 text-card-foreground md:p-5", view.needsFix && (view.status.tone === "danger" ? "border-danger/40" : "border-warning/40"))}>
      <div className="flex items-start gap-3">
        <AccountAvatar view={view} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 id={headingId} className="truncate text-base font-semibold leading-6">
              {view.name}
            </h3>
            <StatusPill view={view} />
          </div>
          <p className="line-clamp-2 text-sm text-muted-foreground">{view.subtitle}</p>
        </div>
      </div>

      {view.problemLine && <p className={cn("-mt-1 text-sm", view.status.tone === "info" ? "text-muted-foreground" : "text-foreground")}>{view.problemLine}</p>}

      {view.provider === "linkedin" && (view.premium || view.location || view.connections) ? (
        <p className="-mt-2 text-xs text-muted-foreground">
          {[view.premium ? "LinkedIn Premium" : null, view.location, view.connections ? `${view.connections.toLocaleString()} connections` : null].filter(Boolean).join(" · ")}
        </p>
      ) : null}

      {view.meters.length > 0 && (
        <div className="flex flex-col gap-3">
          {view.meters.map((m) => (
            <MeterBar key={m.key} meter={m} />
          ))}
        </div>
      )}

      {view.facts.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">Weekly limits you set</p>
          <dl className="grid grid-cols-3 gap-2">
            {view.facts.map((f) => (
              <div key={f.key} className="rounded-md bg-muted/50 px-2.5 py-2">
                <dd className="text-lg font-semibold leading-6 tabular-nums">{f.value}</dd>
                <dt className="text-xs leading-4 text-muted-foreground">{f.label}</dt>
              </div>
            ))}
          </dl>
        </div>
      )}

      <ChipRow chips={view.chips} />

      <div className="mt-auto flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">Last activity: {formatRelative(view.lastActivity)}</p>
        <div className="flex items-center gap-2 border-t pt-3">
          <Button variant="secondary" size="sm" className="h-9 flex-1" onClick={() => actions.onSettings(view)}>
            <Settings2 className="size-4" />
            Settings
          </Button>
          <Button variant="ghost" size="sm" className="h-9" disabled={refreshing} onClick={() => actions.onRefresh(view)} aria-label={`${view.provider === "email" ? "Check connection of" : "Refresh"} ${view.name}`}>
            <RefreshLabel refreshing={refreshing} provider={view.provider} />
          </Button>
          <AccountMenu view={view} actions={actions} refreshing={refreshing} />
        </div>
      </div>
    </article>
  );
}
