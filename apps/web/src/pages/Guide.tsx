"use client";

/**
 * One guide, in a reading layout: a title block, the body (steps, callouts, diagrams, checklists, "Try it now" buttons), a table of
 * contents beside it (a fold-out on a phone), a "Was this helpful?" and the previous and next guide.
 */
import { useEffect, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeftIcon, ArrowRightIcon, ClockIcon, PlayIcon, PrinterIcon } from "lucide-react";
import { PageContainer, PageHeader, Tag, EmptyState } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { GuideBody } from "@/components/guides/GuideBlocks";
import { GuideToc } from "@/components/guides/GuideToc";
import { HelpfulVote } from "@/components/guides/HelpfulVote";
import { useTourOptional } from "@/components/guides/TourProvider";
import { PATH_STEPS, TOPICS, guideBySlug, neighbours } from "@/content/guides";
import { useWorkspaceGuideProgress, usePersonGuideProgress } from "@/hooks/useGuideProgress";
import { useGuidePath } from "@/hooks/useGuidePath";

function NeighbourLink({ to, label, title, dir }: { to: string; label: string; title: string; dir: "prev" | "next" }) {
  return (
    <Link to={to} className="group flex min-w-0 flex-1 flex-col gap-1 rounded-xl border bg-card p-4 transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-dir={dir}>
      <span className={`flex items-center gap-1.5 text-xs text-muted-foreground ${dir === "next" ? "justify-end" : ""}`}>
        {dir === "prev" && <ArrowLeftIcon aria-hidden className="size-3.5" />}{label}{dir === "next" && <ArrowRightIcon aria-hidden className="size-3.5" />}
      </span>
      <span className={`text-sm font-semibold group-hover:text-primary ${dir === "next" ? "text-right" : ""}`}>{title}</span>
    </Link>
  );
}

export default function GuidePage() {
  const { slug } = useParams();
  const guide = guideBySlug(slug);
  const tour = useTourOptional();
  const { progress, markRead, setChecked } = useWorkspaceGuideProgress();
  const person = usePersonGuideProgress();
  const { steps } = useGuidePath();
  const end = useRef<HTMLDivElement>(null);

  // reading to the end counts as read
  useEffect(() => {
    if (!guide || !end.current || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) markRead(guide.slug); }, { threshold: 0.5 });
    io.observe(end.current);
    return () => io.disconnect();
  }, [guide, markRead]);
  useEffect(() => { window.scrollTo?.({ top: 0 }); }, [slug]);

  if (!guide) {
    return (
      <PageContainer width="narrow">
        <PageHeader title="Guide not found" breadcrumb={[{ label: "Guides", to: "/guides" }, { label: "Not found" }]} />
        <EmptyState variant="no-results" title="We could not find that guide" description="It may have moved. The Guides page lists every one." action={{ label: "Open the Guides", href: "/guides" }} />
      </PageContainer>
    );
  }

  const topic = TOPICS.find((t) => t.id === guide.topic);
  const { prev, next } = neighbours(guide.slug);
  const pathStep = guide.pathStep ? steps.find((s) => s.id === guide.pathStep) : undefined;
  const checked = progress.checks[guide.slug] ?? [];
  const def = guide.pathStep ? PATH_STEPS.find((s) => s.id === guide.pathStep) : undefined;

  return (
    <PageContainer width="default" className="gap-5 pb-10 print:gap-3">
      {/* printing a guide: only the guide, no sidebar, top bar or Pluto dock */}
      <style>{`@media print { div.peer[data-variant][data-side], .skip-link, #main ~ * { display: none !important; } body { background: #fff !important; } }`}</style>
      <PageHeader
        title={guide.title}
        description={guide.summary}
        breadcrumb={[{ label: "Guides", to: "/guides" }, { label: guide.title }]}
        actions={
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {guide.tour && tour && <Button type="button" variant="outline" onClick={() => tour.start(guide.tour!)}><PlayIcon /> Show me</Button>}
            <Button type="button" variant="ghost" size="icon" className="size-9 text-muted-foreground" aria-label="Print this guide" title="Print this guide" onClick={() => window.print()}><PrinterIcon /></Button>
          </div>
        }
      />
      <div className="-mt-2 flex flex-wrap items-center gap-2">
        {topic && <Tag>{topic.label}</Tag>}
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><ClockIcon aria-hidden className="size-3" />{guide.minutes} min read</span>
        {def && (
          <Link to="/guides" className="inline-flex h-5 items-center rounded-full bg-primary/10 px-2 text-[11px] font-medium text-primary hover:underline">
            Getting started, step {PATH_STEPS.indexOf(def) + 1}{pathStep && pathStep.status === "done" ? ", done" : ""}
          </Link>
        )}
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_15rem] lg:gap-10 print:block">
        <div className="order-2 min-w-0 space-y-8 lg:order-1">
          <GuideBody guide={guide} checked={checked} onCheck={(item, on) => setChecked(guide.slug, item, on)} />
          <div ref={end} className="space-y-4 print:hidden">
            <HelpfulVote vote={person.progress.helpful[guide.slug] ?? null} onVote={(v) => person.setHelpful(guide.slug, v)} />
            <nav aria-label="More guides" className="flex flex-col gap-3 sm:flex-row">
              {prev ? <NeighbourLink to={`/guides/${prev.slug}`} label="Previous" title={prev.title} dir="prev" /> : <span className="hidden flex-1 sm:block" />}
              {next ? <NeighbourLink to={`/guides/${next.slug}`} label="Next" title={next.title} dir="next" /> : <NeighbourLink to="/guides" label="All done" title="Back to all guides" dir="next" />}
            </nav>
          </div>
        </div>
        <div className="order-1 lg:order-2"><GuideToc guide={guide} /></div>
      </div>
    </PageContainer>
  );
}
