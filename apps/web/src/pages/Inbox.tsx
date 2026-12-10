"use client";

import { Suspense, lazy } from "react";
import { PageLoader } from "@/components/PageLoader";

const InboxShell = lazy(() => import("@/components/inbox/hub/InboxShell"));

/**
 * The Inbox: LinkedIn conversations and email threads in one list, with views, a thread, and a context panel
 * (design doc docs/agentic/design/inbox-redesign.md). The open view and conversation live in the address:
 * `/inbox?view=bot_drafts&c=li:<chat id>`; the old `?channel=email&thread=<id>` links still open the thread.
 */
export default function InboxPage() {
  return (
    <div className="h-[calc(100dvh-8rem)] min-h-[30rem] max-md:h-[calc(100dvh-6.25rem)]">
      <Suspense fallback={<PageLoader size="section" />}>
        <InboxShell />
      </Suspense>
    </div>
  );
}
