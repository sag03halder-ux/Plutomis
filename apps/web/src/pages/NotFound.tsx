import { useLocation } from "react-router-dom";
import { CompassIcon } from "lucide-react";
import { EmptyState, PageContainer, usePageTitle } from "@/components/ds";

/**
 * Any address the app does not know. Signed-in people land here (inside the app shell, so the sidebar still works) instead of being
 * silently sent to Today, which hid typos and old links; signed-out visitors are sent to sign in first by the route's auth check.
 */
export default function NotFoundPage() {
  const { pathname } = useLocation();
  usePageTitle("Page not found");
  const shown = pathname.length > 60 ? `${pathname.slice(0, 57)}...` : pathname;
  return (
    <PageContainer width="narrow" className="py-10">
      <EmptyState
        variant="first-use"
        icon={CompassIcon}
        title="Page not found"
        description={
          <>
            There is no page at <span className="break-all font-mono text-xs">{shown}</span>. The link may be old or mistyped.
          </>
        }
        action={{ label: "Go to Today", href: "/today" }}
        secondary={{ label: "Open Guides", href: "/guides" }}
      />
    </PageContainer>
  );
}
