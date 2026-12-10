"use client";

/**
 * Guides: a calm place to learn Plutomis. A search box over every guide, the Getting started path (seven steps, each with a live
 * status from the real workspace), the topics, and a "Need help now?" strip. The content is typed data in src/content/guides.
 */
import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { PageContainer, PageHeader } from "@/components/ds";
import { GuideCard } from "@/components/guides/GuideCard";
import { PathCard } from "@/components/guides/PathCard";
import { HelpStrip } from "@/components/guides/HelpStrip";
import { SearchBox, SearchResults } from "@/components/guides/GuideSearch";
import { useCopilotOptional } from "@/components/copilot/CopilotProvider";
import { GUIDES, TOPICS, guidesByTopic } from "@/content/guides";
import { useGuidePath } from "@/hooks/useGuidePath";
import { useWorkspaceGuideProgress } from "@/hooks/useGuideProgress";
import { searchGuides } from "@/lib/guides/search";

export default function GuidesPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const setQ = (v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set("q", v); else n.delete("q"); return n; }, { replace: true });
  const hits = useMemo(() => searchGuides(GUIDES, q), [q]);
  const searching = q.trim().length > 0;
  const { steps, summary, loading, setMarked } = useGuidePath();
  const { progress } = useWorkspaceGuideProgress();
  const copilot = useCopilotOptional();

  return (
    <PageContainer width="default" className="gap-6 pb-8">
      <PageHeader title="Guides" description="Short, plain guides to take you from sign up to your first reply. Read what you need, in any order." />
      <SearchBox value={q} onChange={setQ} />
      {searching ? (
        <SearchResults hits={hits} query={q} onClear={() => setQ("")} onAsk={copilot && !copilot.disabled ? () => copilot.openPanel("chat") : undefined} />
      ) : (
        <>
          <PathCard steps={steps} summary={summary} loading={loading} onMark={setMarked} />
          {TOPICS.map((t) => {
            const list = guidesByTopic(t.id);
            if (list.length === 0) return null;
            return (
              <section key={t.id} aria-labelledby={`topic-${t.id}`}>
                <h2 id={`topic-${t.id}`} className="text-base font-semibold">{t.label}</h2>
                <p className="mb-3 text-sm text-muted-foreground">{t.blurb}</p>
                <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {list.map((g) => <li key={g.slug}><GuideCard guide={g} read={progress.read.includes(g.slug)} /></li>)}
                </ul>
              </section>
            );
          })}
          <HelpStrip />
        </>
      )}
    </PageContainer>
  );
}
