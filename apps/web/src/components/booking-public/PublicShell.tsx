"use client";

import { useEffect } from "react";
import { LinkIcon, RefreshCwIcon, WifiOffIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { accentStyle } from "@/lib/booking-accent";
import { cn } from "@/lib/utils";
import { PoweredByPlutomis } from "@/components/brand/PoweredByPlutomis";
import { GeneratedCover } from "./HostMedia";
import { LayoutProvider, useContainerLayout, usePageLayout, type PageLayout } from "./layout";
import { BookingStyles, useOnline } from "./parts";

/**
 * The frame of every public booking screen: no sidebar, no login, no account menu. Search engines are told not to index it.
 * The accent of the page host re-points the colour tokens inside this frame only, and the frame measures itself so the page
 * lays out for a phone, a tablet or a desktop from its own width.
 */
export function PublicShell({ accent, title, children, layout: forced }: { accent?: string | null; title: string; children: React.ReactNode; layout?: PageLayout }) {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex,nofollow";
    document.head.appendChild(meta);
    return () => {
      meta.remove();
    };
  }, []);
  useEffect(() => {
    const before = document.title;
    document.title = title;
    return () => {
      document.title = before;
    };
  }, [title]);
  const { ref, layout } = useContainerLayout<HTMLDivElement>(forced);
  const phone = layout === "phone";
  return (
    <div ref={ref} style={accentStyle(accent)} className={cn("flex min-h-svh flex-col bg-muted/50 text-foreground dark:bg-background", phone ? "" : layout === "tablet" ? "px-6 py-8" : "px-6 py-12")} data-testid="public-booking" data-layout={layout}>
      <BookingStyles />
      <LayoutProvider value={layout}>
        <main className={cn("mx-auto flex w-full flex-1 flex-col", layout === "desktop" ? "max-w-[1040px]" : layout === "tablet" ? "max-w-[760px]" : "")}>{children}</main>
        <footer className={cn("mx-auto w-full text-center text-xs text-muted-foreground", phone ? "py-4" : "mt-8 max-w-[1040px]")}><PoweredByPlutomis /></footer>
      </LayoutProvider>
    </div>
  );
}

/** A calm card with one message: the invalid link, a connection problem. */
function MessageCard({ icon, title, children, action }: { icon: React.ReactNode; title: string; children: React.ReactNode; action?: React.ReactNode }) {
  const layout = usePageLayout();
  return (
    <div className={cn("mx-auto my-auto w-full max-w-md overflow-clip bg-card text-center", layout === "phone" ? "" : "rounded-[24px] border shadow-[0_24px_60px_-30px_rgb(0_0_0/0.25)]")}>
      <div className="relative h-28">
        <GeneratedCover preset="waves" className="absolute inset-0" />
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-card/50 to-transparent" aria-hidden />
      </div>
      <div className="relative -mt-8 flex justify-center">
        <span className="flex size-16 items-center justify-center rounded-[28%] bg-card text-foreground/70 shadow-[0_6px_20px_-6px_rgb(0_0_0/0.35)] ring-4 ring-card">{icon}</span>
      </div>
      <div className="px-8 pb-9 pt-4">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <div className="mt-2 text-sm leading-relaxed text-muted-foreground">{children}</div>
        {action && <div className="mt-5">{action}</div>}
      </div>
    </div>
  );
}

/** The one screen for every bad link: unknown, switched off, expired, used up. It never says which. */
export function InvalidLink() {
  return (
    <PublicShell title="This link is not valid">
      <MessageCard icon={<LinkIcon className="size-6" aria-hidden />} title="This link is not valid">
        <p>It may have expired or been switched off. Ask the person who sent it for a new link.</p>
      </MessageCard>
    </PublicShell>
  );
}

/** The page or link could not be loaded for a reason that is not "not found": the network or our side. */
export function LoadFailed({ title, what, onRetry }: { title: string; what: string; onRetry: () => void }) {
  const online = useOnline();
  return (
    <PublicShell title={title}>
      <div role="alert" className="contents">
        <MessageCard
          icon={<WifiOffIcon className="size-6" aria-hidden />}
          title={online ? "We could not load this" : "You seem to be offline"}
          action={<Button variant="outline" className="rounded-xl" onClick={onRetry}><RefreshCwIcon /> Try again</Button>}
        >
          <p>{online ? `We could not load ${what}. Check your connection and try again.` : "Check your connection, then try again."}</p>
        </MessageCard>
      </div>
    </PublicShell>
  );
}

/** A skeleton in the shape of the final page: cover, photo, name lines, the meeting card and the calendar. */
export function PublicLoading({ label = "Loading" }: { label?: string }) {
  return (
    <PublicShell title={label}>
      <LoadingBody label={label} />
    </PublicShell>
  );
}

function LoadingBody({ label }: { label: string }) {
  const layout = usePageLayout();
  const phone = layout === "phone";
  const photo = phone ? 88 : 112;
  return (
    <div role="status" aria-label={label} className={cn("flex flex-1 flex-col overflow-clip bg-card", phone ? "" : "rounded-[24px] border shadow-[0_24px_60px_-30px_rgb(0_0_0/0.2)]")} data-testid="public-loading">
      <Skeleton className="w-full rounded-none bg-foreground/[0.09]" style={{ height: phone ? 150 : 220 }} />
      <div className={cn(phone ? "px-5" : "flex gap-6 px-8")}>
        <div style={{ marginTop: -photo / 2, width: photo, height: photo }} className="shrink-0 rounded-[28%] bg-card p-1">
          <Skeleton className="size-full rounded-[26%] bg-foreground/[0.09]" />
        </div>
        <div className={cn("space-y-3", phone ? "mt-3" : "flex-1 pt-4")}>
          <Skeleton className="h-8 w-56 bg-foreground/[0.09]" />
          <Skeleton className="h-4 w-72 max-w-full bg-foreground/[0.09]" />
          <div className="flex gap-2 pt-1">
            <Skeleton className="h-9 w-24 rounded-full bg-foreground/[0.09]" />
            <Skeleton className="h-9 w-24 rounded-full bg-foreground/[0.09]" />
          </div>
        </div>
      </div>
      <div className={cn("mt-8 gap-10", phone ? "space-y-6 px-5 pb-8" : layout === "desktop" ? "grid grid-cols-[19rem_minmax(0,1fr)] px-8 pb-10" : "space-y-6 px-8 pb-10")}>
        <Skeleton className={cn("rounded-2xl bg-foreground/[0.09]", phone ? "h-20" : "h-64")} />
        <div>
          <Skeleton className="mb-5 h-6 w-48 bg-foreground/[0.09]" />
          <div className={cn(phone ? "flex gap-2" : "grid grid-cols-[minmax(0,1fr)_15rem] gap-8")}>
            {phone ? Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[76px] w-14 shrink-0 rounded-2xl bg-foreground/[0.09]" />) : (
              <>
                <div className="grid grid-cols-7 gap-1.5">{Array.from({ length: 35 }, (_, i) => <Skeleton key={i} className="h-11 rounded-xl bg-foreground/[0.09]" />)}</div>
                <div className="space-y-2.5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-12 rounded-xl bg-foreground/[0.09]" />)}</div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
