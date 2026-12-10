import * as React from "react";
import { CalendarCheck, Inbox, Search } from "lucide-react";
import { buildAssetUrl } from "@/lib/brand-api";
import type { BrandConfig } from "@/lib/BrandContext";

/** True while the viewport matches, so a phone never builds (or downloads) the large-screen panel. */
function useMatches(query: string): boolean {
  const [matches, setMatches] = React.useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches);
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

const POINTS = [
  { icon: Search, text: "Find people and reach them on LinkedIn and email" },
  { icon: Inbox, text: "One inbox, with replies drafted for you to check" },
  { icon: CalendarCheck, text: "A booking page where people pick a time" },
];

/** Large screens, Plutomis's own hosts: what the product is, and what it looks like. Decorative apart from its words. */
function PlatformPanel() {
  const wide = useMatches("(min-width: 1024px)");
  return (
    <aside className="relative hidden overflow-hidden border-l bg-muted/50 lg:flex lg:flex-col" aria-label="About Plutomis">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{ background: "radial-gradient(70% 55% at 85% 0%, hsl(var(--primary) / 0.20), transparent 70%), radial-gradient(55% 45% at 0% 100%, hsl(var(--primary) / 0.10), transparent 70%)" }}
      />
      <div className="relative z-10 flex flex-col gap-7 px-12 pt-14 xl:px-16 xl:pt-20">
        <h2 className="max-w-[18ch] text-[40px] font-semibold leading-[1.06] tracking-tight xl:text-[46px]">The AI-driven client acquisition platform</h2>
        <ul className="grid max-w-md gap-3.5">
          {POINTS.map(({ icon: Icon, text }) => (
            <li key={text} className="flex items-start gap-3 text-[15px] text-foreground/80">
              <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary" aria-hidden="true">
                <Icon className="size-4" />
              </span>
              {text}
            </li>
          ))}
        </ul>
      </div>
      <div className="relative mt-auto pl-12 pt-12 xl:pl-16" aria-hidden="true">
        {wide && (
          <div className="-mb-[7%] w-[116%] origin-bottom-left animate-in fade-in slide-in-from-bottom-6 duration-700 motion-reduce:animate-none" style={{ transform: "perspective(1800px) rotateY(-5deg) rotateX(2deg)" }}>
            <picture className="dark:hidden">
              <img src="/auth/panel-inbox-light.webp" alt="" width={1600} height={1083} loading="lazy" decoding="async" className="block h-auto w-full drop-shadow-[0_30px_60px_rgba(15,23,42,0.28)]" />
            </picture>
            <picture className="hidden dark:block">
              <img src="/auth/panel-inbox-dark.webp" alt="" width={1600} height={1083} loading="lazy" decoding="async" className="block h-auto w-full drop-shadow-[0_30px_60px_rgba(0,0,0,0.6)]" />
            </picture>
          </div>
        )}
      </div>
    </aside>
  );
}

/** Large screens, a white-label host: the brand's own cover image, or its colours. Never the platform's words. */
function BrandedPanel({ brand, name }: { brand: BrandConfig; name: string | null }) {
  const cover = brand.auth_abstract_id ? buildAssetUrl(brand.auth_abstract_id) : null;
  return (
    <aside
      className="relative hidden overflow-hidden text-white lg:block"
      style={{ background: `linear-gradient(140deg, ${brand.primary_color}, ${brand.accent_color || brand.primary_color})` }}
      aria-label={name ? `About ${name}` : undefined}
    >
      {cover && <img src={cover} alt="" className="absolute inset-0 size-full object-cover" />}
      <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/10 to-black/10" />
      {name && (
        <div className="relative z-10 flex h-full flex-col justify-end p-12 xl:p-16">
          <p className="text-4xl font-semibold leading-tight tracking-tight xl:text-5xl">{name}</p>
        </div>
      )}
    </aside>
  );
}

export function AuthProductPanel({ brand, whiteLabel, name }: { brand: BrandConfig; whiteLabel: boolean; name: string | null }) {
  return whiteLabel ? <BrandedPanel brand={brand} name={name} /> : <PlatformPanel />;
}
