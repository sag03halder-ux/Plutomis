"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { GlobeIcon, LinkedinIcon, LinkIcon, TwitterIcon, YoutubeIcon } from "lucide-react";
import type { PublicPage } from "@/lib/api/booking-public-api";
import { EXTERNAL_REL, safeLinks, type SafeLink } from "@/lib/booking-public-media";
import { cn } from "@/lib/utils";
import { HostAvatar, HostCover, LogoChip } from "./HostMedia";
import { usePageLayout } from "./layout";
import { FOCUS_RING } from "@/components/calendar/calendar-ui";

export type HeroVariant = "full" | "slim" | "done";

const LINK_ICON: Record<SafeLink["kind"], typeof GlobeIcon> = { linkedin: LinkedinIcon, website: GlobeIcon, x: TwitterIcon, youtube: YoutubeIcon, other: LinkIcon };

/** The host's links as chips. Only https links survive `safeLinks`; each opens in a new tab with the rel the safety rules ask for. */
export function LinkChips({ links, className }: { links: SafeLink[]; className?: string }) {
  if (links.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap gap-2", className)} aria-label="Links">
      {links.map((l) => {
        const Icon = LINK_ICON[l.kind];
        return (
          <li key={l.href}>
            <a
              href={l.href}
              target="_blank"
              rel={EXTERNAL_REL}
              className={cn("inline-flex h-9 items-center gap-1.5 rounded-full border bg-card px-3.5 text-sm font-medium text-foreground/80 transition-colors hover:border-foreground/25 hover:bg-secondary hover:text-foreground motion-reduce:transition-none", FOCUS_RING)}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span className="max-w-[12rem] truncate">{l.label}</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** About text, three lines, "Read more" opens it in place. Always drawn as plain text: a host cannot put markup in here. */
export function AboutText({ text, className }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(text.length > 190);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    if (el.clientHeight > 0) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <div className={className}>
      <p ref={ref} className={cn("whitespace-pre-line break-words text-[15px] leading-relaxed text-foreground/75", !open && "line-clamp-3")}>{text}</p>
      {(overflows || open) && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={cn("mt-1 rounded text-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground", FOCUS_RING)}>
          {open ? "Show less" : "Read more"}
        </button>
      )}
    </div>
  );
}

interface HeroProps {
  page: PublicPage["page"];
  apiBase: string;
  /** full: the host's landing; slim: pages with no profile of their own (a lead link, a manage page); done: the confirmed screen */
  variant?: HeroVariant;
}

/**
 * Cover, overlapping host photo, name, headline, company logo, links and about. This is the one implementation of the top of the
 * page: the live page and the host's settings preview both draw it.
 */
export function BookingPageHero({ page, apiBase, variant = "full" }: HeroProps) {
  const layout = usePageLayout();
  const phone = layout === "phone";
  const coverH = variant === "full" ? (phone ? 150 : 220) : variant === "slim" ? (phone ? 104 : 132) : phone ? 112 : 148;
  const photo = variant === "full" ? (phone ? 88 : 112) : variant === "slim" ? (phone ? 64 : 80) : phone ? 72 : 88;
  const links = safeLinks(page.links);
  const pad = phone ? "px-5" : "px-8";

  const cover = <HostCover url={page.cover_url} preset={page.cover_preset} apiBase={apiBase} height={coverH} />;
  const avatar = <HostAvatar name={page.host_name} url={page.photo_url} apiBase={apiBase} size={photo} />;

  if (variant === "done") {
    return (
      <div>
        {cover}
        <div className="flex justify-center" style={{ marginTop: -photo / 2 }}>{avatar}</div>
      </div>
    );
  }

  const name = (
    <h1 className={cn("font-semibold tracking-tight text-foreground", variant === "slim" ? "text-2xl" : phone ? "text-[26px] leading-8" : "text-3xl leading-9")}>{page.host_name}</h1>
  );

  return (
    <header>
      {cover}
      <div className={cn(pad, phone ? "pb-1" : "pb-2")}>
        <div className={cn(phone ? "" : "flex items-start gap-6")}>
          <div style={{ marginTop: -photo / 2 }} className="shrink-0">{avatar}</div>
          <div className={cn("min-w-0", phone ? "mt-3" : "flex-1 pt-4")}>
            {name}
            {(page.headline || page.logo_url) && variant === "full" && (
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-2">
                {page.headline && <p className="text-base text-muted-foreground">{page.headline}</p>}
                <LogoChip url={page.logo_url} apiBase={apiBase} label={`${page.host_name} company logo`} />
              </div>
            )}
            {variant === "full" && links.length > 0 && <LinkChips links={links} className="mt-4" />}
            {variant === "full" && page.about && <AboutText text={page.about} className="mt-4 max-w-2xl" />}
          </div>
        </div>
      </div>
    </header>
  );
}
