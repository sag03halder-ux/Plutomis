import { CreditsMeter } from "./CreditsMeter";

/** "1,240 credits left" near Pluto's input (and "Unlimited credits"). Hidden unless credits are shown to this workspace (enforce mode). The one component behind it is `CreditsMeter`. */
export function CreditsChip({ onNavigate, className }: { onNavigate?: () => void; className?: string }) {
  return <CreditsMeter variant="chip" onNavigate={onNavigate} className={className} />;
}
