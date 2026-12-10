import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AlertCircleIcon, LockIcon, SearchXIcon, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

export type EmptyVariant = "first-use" | "no-results" | "error" | "locked";

interface Action {
  label: string;
  onClick?: () => void;
  /** An in-app path. */
  href?: string;
}

const DEFAULT_ICON: Record<EmptyVariant, LucideIcon | null> = {
  "first-use": null,
  "no-results": SearchXIcon,
  error: AlertCircleIcon,
  locked: LockIcon,
};

/**
 * One empty state for every case: nothing yet (with the next step), nothing matches (Clear filters), a failed load
 * (Retry) and locked (upgrade or ask the owner). A failed load is never presented as an empty list.
 */
export function EmptyState({
  variant = "first-use",
  icon,
  title,
  description,
  action,
  secondary,
  className,
  children,
}: {
  variant?: EmptyVariant;
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: Action;
  secondary?: Action;
  className?: string;
  children?: ReactNode;
}) {
  const Icon = icon ?? DEFAULT_ICON[variant];
  const render = (a: Action, kind: "default" | "link") =>
    a.href ? (
      <Button asChild variant={kind === "link" ? "link" : "default"} size="sm">
        <Link to={a.href}>{a.label}</Link>
      </Button>
    ) : (
      <Button variant={kind === "link" ? "link" : variant === "error" ? "outline" : "default"} size="sm" onClick={a.onClick}>
        {a.label}
      </Button>
    );
  return (
    <Empty role={variant === "error" ? "alert" : undefined} className={cn("border border-dashed", className)}>
      <EmptyHeader>
        {Icon && (
          <EmptyMedia variant="icon">
            <Icon aria-hidden />
          </EmptyMedia>
        )}
        <EmptyTitle className="text-base font-semibold">{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {(action || secondary || children) && (
        <EmptyContent>
          {action && render(action, "default")}
          {children}
          {secondary && render(secondary, "link")}
        </EmptyContent>
      )}
    </Empty>
  );
}
