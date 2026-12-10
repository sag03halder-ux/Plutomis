import ReactDOM from "react-dom/client";
import { Toaster } from "sonner";
import { AuthProvider } from "@/contexts/AuthContext";
import { WorkspaceProvider } from "@/contexts/WorkspaceContext";
import { ThemeProvider } from "next-themes";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/query";
import { PostHogProvider } from "@/lib/posthog";
import App from "./App";
import ImpersonationBanner from "@/components/ImpersonationBanner";
import { bootstrapImpersonation } from "@/lib/impersonation";
import "./index.css";
import { initDensity } from "@/lib/density";
import { installChunkReload } from "@/lib/chunk-reload";
import { API_URL } from "@/lib/auth-api";
import { watchFetchForCreditsExhausted } from "@/lib/credits-exhausted";

// A tab opened before a deploy loads the new version instead of crashing on a missing page file.
installChunkReload();

// Apply the saved row density before the first paint.
initDensity();

// "View as user": must run before anything calls the API (see lib/impersonation.ts). A normal visit is unaffected.
bootstrapImpersonation(window, ((import.meta.env.VITE_API_URL as string | undefined) ?? "").replace(/\/$/, ""));

// One shared "your AI credits are used up" toast for every AI action (see lib/credits-exhausted.ts).
watchFetchForCreditsExhausted(API_URL.replace(/\/$/, ""));

ReactDOM.createRoot(document.getElementById("root")!).render(
  // PostHogProvider is mounted OUTSIDE ThemeProvider/AuthProvider so that
  // posthog-js initializes as early as possible (pageviews fire before any
  // other work). The provider no-ops when VITE_PUBLIC_POSTHOG_HOST/KEY are unset.
  <PostHogProvider>
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <WorkspaceProvider>
            <ImpersonationBanner />
            <App />
            <Toaster />
          </WorkspaceProvider>
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </PostHogProvider>,
);