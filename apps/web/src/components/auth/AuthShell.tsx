import type { ReactNode } from "react";
import type { BrandConfig } from "@/lib/BrandContext";
import { AuthProductPanel } from "./AuthProductPanel";
import { BrandMark } from "./BrandMark";
import { PLATFORM_SITE_URL, legalLinks } from "./brand-panel";

/** "Welcome to" is what the brand holds before it has loaded: never show it as a name. */
export function displayName(brand: BrandConfig, whiteLabel: boolean): string | null {
  const n = (brand.app_name ?? "").trim();
  if (n && n !== "Welcome to") return n;
  return whiteLabel ? null : "Plutomis";
}

function LegalLine({ brand, whiteLabel }: { brand: BrandConfig; whiteLabel: boolean }) {
  const { terms, privacy } = legalLinks(brand, whiteLabel);
  if (!terms && !privacy) return null;
  const link = "underline underline-offset-4 hover:text-foreground";
  return (
    <p className="text-balance text-center text-xs text-muted-foreground lg:text-left">
      By continuing you agree to the{" "}
      {terms ? (
        <a href={terms} target="_blank" rel="noopener noreferrer" className={link}>
          Terms
        </a>
      ) : (
        "Terms"
      )}{" "}
      and the{" "}
      {privacy ? (
        <a href={privacy} target="_blank" rel="noopener noreferrer" className={link}>
          Privacy Policy
        </a>
      ) : (
        "Privacy Policy"
      )}
      .
    </p>
  );
}

/**
  The shared frame of every sign-in page: the form column (brand, a way back, the card, the legal line) and,
  on large screens, the panel. `panel={false}` keeps the single column (the reset-password page).
*/
export function AuthShell({ brand, whiteLabel, children, panel = true, legal = true }: { brand: BrandConfig; whiteLabel: boolean; children: ReactNode; panel?: boolean; legal?: boolean }) {
  const name = displayName(brand, whiteLabel);
  return (
    <div className={panel ? "grid min-h-svh bg-background lg:grid-cols-[minmax(440px,0.85fr)_1.15fr]" : "grid min-h-svh bg-background"}>
      <div className="flex min-h-svh flex-col px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] sm:px-10 lg:px-14 lg:py-8">
        <header className="flex items-center justify-between gap-4">
          <BrandMark brand={brand} name={name ?? ""} />
          {!whiteLabel && (
            <a href={PLATFORM_SITE_URL} className="shrink-0 whitespace-nowrap text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
              Back to plutomis.com
            </a>
          )}
        </header>
        {!whiteLabel && <p className="mt-5 text-sm text-muted-foreground lg:hidden">The AI-driven client acquisition platform</p>}
        <main className="flex flex-1 items-start justify-center pb-10 pt-[clamp(1.25rem,7vh,5.5rem)]">
          <div className="w-full max-w-[400px]">{children}</div>
        </main>
        {legal && <LegalLine brand={brand} whiteLabel={whiteLabel} />}
      </div>
      {panel && <AuthProductPanel brand={brand} whiteLabel={whiteLabel} name={name} />}
    </div>
  );
}
