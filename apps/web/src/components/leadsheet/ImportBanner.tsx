import { ImportProgress } from "@/components/campaigns/targeting";
import { importPercent } from "./sheet-model";

/** Shown under the page header while a list is importing, so it is visible on every tab, not only in Settings. */
export function ImportBanner({ leadCount, target }: { leadCount: number | null | undefined; target: number | null | undefined }) {
  return (
    <ImportProgress
      state="in_progress"
      imported={leadCount || 0}
      target={target ?? 100}
      percent={importPercent(leadCount, target)}
    />
  );
}
