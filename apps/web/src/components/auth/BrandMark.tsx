import type { BrandConfig } from "@/lib/BrandContext";
import { BrandLogo } from "@/components/brand/BrandLogo";
import { PlatformLockup } from "@/components/brand/PlatformLockup";
import { logoKind } from "@/lib/brand-logo";
import { currentHostname } from "@/components/auth/brand-panel";

/** The brand's logo and name. The platform's own brand shows the Plutomis lockup (Bloom mark, then the name); an organisation's own logo wins; a white-label brand without a logo keeps the coloured letter. */
export function BrandMark({ brand, name }: { brand: BrandConfig; name: string }) {
  if (logoKind(brand, currentHostname(), { auth: true }) === "default") {
    // 28 px on phones so "Back to plutomis.com" stays on one line beside it, 40 px from the sm breakpoint up
    return <PlatformLockup height={40} className="h-7 w-auto sm:h-10" />;
  }
  return (
    <span className="flex items-center gap-2.5 text-[15px] font-semibold tracking-tight">
      <BrandLogo brand={brand} name={name} auth decorative className="size-7 rounded-md" letterClassName="text-xs" />
      <span>{name}</span>
    </span>
  );
}
