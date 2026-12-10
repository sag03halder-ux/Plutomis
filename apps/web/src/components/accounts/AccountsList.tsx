"use client";

import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AccountView } from "./account-view";
import { formatRelative } from "./accounts-model";
import { AccountAvatar, AccountMenu, StatusPill, type AccountActions } from "./AccountParts";

/**
 * The compact view for a long list (more than six accounts). One line per account; on a phone it keeps the name, the pill and
 * the menu, and on a wider screen it adds what the account is allowed and when it last did something.
 */
export function AccountsList({ views, actions, refreshingKey, label }: { views: AccountView[]; actions: AccountActions; refreshingKey: string | null; label: string }) {
  return (
    <ul aria-label={label} className="divide-y overflow-hidden rounded-lg border bg-card">
      {views.map((v) => {
        const meter = v.meters[0];
        return (
          <li key={`${v.provider}-${v.id}`} className={cn("flex items-center gap-3 px-3 py-3 md:px-4", v.needsFix && "bg-warning-bg/40")}>
            <AccountAvatar view={v} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{v.name}</p>
              <p className="truncate text-xs text-muted-foreground">{v.subtitle}</p>
            </div>
            <div className="hidden w-44 shrink-0 text-xs text-muted-foreground lg:block">
              {meter ? (
                <>
                  <span className="font-medium tabular-nums text-foreground">{meter.text}</span> {meter.label.toLowerCase()}
                </>
              ) : v.facts.length > 0 ? (
                <span className="tabular-nums" title={v.facts.map((f) => `${f.value} ${f.label.toLowerCase()}`).join(", ") + " a week"}>{v.facts.map((f) => f.value).join(" / ")} a week</span>
              ) : null}
            </div>
            <div className="hidden w-32 shrink-0 text-xs text-muted-foreground md:block">{formatRelative(v.lastActivity)}</div>
            <div className="flex shrink-0 justify-end sm:w-32">
              <StatusPill view={v} />
            </div>
            <Button variant="ghost" size="icon" className="hidden size-9 shrink-0 sm:inline-flex" onClick={() => actions.onSettings(v)} aria-label={`Settings for ${v.name}`}>
              <Settings2 className="size-4" />
            </Button>
            <AccountMenu view={v} actions={actions} refreshing={refreshingKey === v.apiKey} />
          </li>
        );
      })}
    </ul>
  );
}
