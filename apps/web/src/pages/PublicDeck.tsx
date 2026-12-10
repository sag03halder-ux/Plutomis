"use client";

/**
 * The page an investor opens from a deck link: /deck/<token>. No login, no app shell, no cookies. It names the file and offers Open (PDF, in a new tab) and
 * Download. Opening the file is what the founder's view count counts. Every unknown, switched off or expired link shows the same "not valid" message.
 */
import { useEffect } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Download, ExternalLink, FileText, LinkIcon, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getPublicDeck, publicDeckFileUrl, PublicDeckError } from "@/lib/api/funding-raise-deck-api";
import { PlatformMark } from "@/components/brand/PlatformMark";
import { KIND_LABEL, formatBytes } from "@/lib/raise-deck";

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex,nofollow";
    document.head.appendChild(meta);
    const before = document.title;
    document.title = title;
    return () => { meta.remove(); document.title = before; };
  }, [title]);
  return (
    <div className="flex min-h-svh flex-col items-center justify-center bg-muted/50 px-4 py-10 text-foreground dark:bg-background" data-testid="public-deck">
      <PlatformMark className="mb-4 size-9" />
      <main className="w-full max-w-md rounded-xl border bg-card p-6 text-center shadow-sm">{children}</main>
    </div>
  );
}

export default function PublicDeckPage() {
  const { token = "" } = useParams();
  const q = useQuery({ queryKey: ["public-raise-deck", token], retry: false, staleTime: 30_000, queryFn: ({ signal }) => getPublicDeck(token, signal) });

  if (q.isPending) return <Frame title="Pitch deck"><div className="space-y-3" aria-busy="true" aria-label="Loading the deck"><Skeleton className="mx-auto size-12 rounded-lg" /><Skeleton className="mx-auto h-4 w-2/3" /><Skeleton className="mx-auto h-9 w-full" /></div></Frame>;
  if (q.isError) {
    if (q.error instanceof PublicDeckError && q.error.notFound) {
      return (
        <Frame title="This link is not valid">
          <LinkIcon className="mx-auto size-8 text-muted-foreground" aria-hidden />
          <h1 className="mt-3 text-lg font-semibold">This link is not valid</h1>
          <p className="mt-1 text-sm text-muted-foreground">It may have expired or been switched off. Ask the person who sent it for a new link.</p>
        </Frame>
      );
    }
    return (
      <Frame title="Pitch deck">
        <WifiOff className="mx-auto size-8 text-muted-foreground" aria-hidden />
        <h1 className="mt-3 text-lg font-semibold">Could not load the deck</h1>
        <p className="mt-1 text-sm text-muted-foreground">Check your connection and try again.</p>
        <Button type="button" variant="outline" className="mt-4" onClick={() => void q.refetch()}>Try again</Button>
      </Frame>
    );
  }
  const d = q.data;
  return (
    <Frame title={d.name}>
      <span className="mx-auto flex size-12 items-center justify-center rounded-lg bg-muted text-muted-foreground" aria-hidden><FileText className="size-6" /></span>
      <h1 className="mt-3 break-words text-lg font-semibold">{d.name}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{KIND_LABEL[d.kind]}, {formatBytes(d.size_bytes)}</p>
      <div className="mt-5 flex flex-col gap-2">
        {d.previewable && <Button asChild><a href={publicDeckFileUrl(token)} target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden /> Open the deck</a></Button>}
        <Button asChild variant={d.previewable ? "outline" : "default"}><a href={publicDeckFileUrl(token, true)}><Download aria-hidden /> Download</a></Button>
      </div>
      <p className="mt-4 text-xs text-muted-foreground">This is a private link. The sender sees how many times it was opened, and nothing about who opened it.</p>
    </Frame>
  );
}
