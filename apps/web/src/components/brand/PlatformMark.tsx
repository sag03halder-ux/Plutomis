import { useBrand } from "@/lib/BrandContext";
import { logoKind } from "@/lib/brand-logo";
import { currentHostname } from "@/components/auth/brand-panel";
import { cn } from "@/lib/utils";
import { PLUTOMIS_MARK_URI } from "./mark-data";

/**
 * The bare Plutomis mark for public pages (booking, deck links). Shown only while the brand is the default one:
 * on a white-label host it renders nothing, so the platform's mark never appears on a customer's own pages.
 */
export function PlatformMark({ className }: { className?: string }) {
  const { brand } = useBrand();
  if (logoKind(brand, currentHostname()) !== "default") return null;
  return <img src={PLUTOMIS_MARK_URI} alt="" aria-hidden="true" data-logo="platform" className={cn("shrink-0", className)} />;
}
