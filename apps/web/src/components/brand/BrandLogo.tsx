import { buildAssetUrl } from "@/lib/brand-api";
import type { BrandConfig } from "@/lib/BrandContext";
import { logoKind } from "@/lib/brand-logo";
import { currentHostname } from "@/components/auth/brand-panel";
import { cn } from "@/lib/utils";
import { PLUTOMIS_MARK_URI } from "./mark-data";

/**
 * The logo of the current brand, in one place:
 *  - the organisation's own logo when it set one (white-label stays exactly as it was),
 *  - otherwise the Plutomis mark,
 *  - and on a white-label brand without a logo, the coloured letter tile (the platform's mark never shows there).
 * `auth` prefers the sign-in logo. `className` sets the size and shape (default size-8).
 */
export function BrandLogo({
  brand,
  name,
  auth = false,
  decorative = false,
  className = "size-8 rounded",
  letterClassName = "text-xs",
}: {
  brand: BrandConfig;
  /** The text shown next to the logo; its first letter is the tile's letter. */
  name?: string | null;
  auth?: boolean;
  /** The name is written next to the logo, so the image adds nothing for a screen reader. */
  decorative?: boolean;
  className?: string;
  letterClassName?: string;
}) {
  const kind = logoKind(brand, currentHostname(), { auth });
  if (kind === "custom") {
    const id = (auth ? brand.auth_logo_id || brand.logo_id : brand.logo_id) as string;
    return <img src={buildAssetUrl(id)} alt={decorative ? "" : name ?? "Logo"} data-logo="custom" className={cn("shrink-0 object-contain", className)} />;
  }
  if (kind === "default") {
    return <img src={PLUTOMIS_MARK_URI} alt={decorative ? "" : "Plutomis"} width={32} height={32} data-logo="default" className={cn("shrink-0 object-contain", className)} />;
  }
  const letter = ((name ?? brand.app_name ?? "A").trim()[0] ?? "A").toUpperCase();
  return (
    <div
      data-logo="letter"
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center font-bold text-white", className, letterClassName)}
      style={{ backgroundColor: brand.primary_color }}
    >
      {letter}
    </div>
  );
}
