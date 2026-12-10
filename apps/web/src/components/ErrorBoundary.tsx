"use client";

import React from "react";
import { useLocation } from "react-router-dom";
import { AlertCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isChunkLoadError, reloadOnceForNewVersion } from "@/lib/chunk-reload";

interface ErrorBoundaryState {
  hasError: boolean;
  error?: Error;
}

/**
 * Top-level React error boundary. Without this, a single page throwing during
 * render unmounts the entire router tree. The boundary catches the error,
 * shows a recovery UI, and lets the user navigate away via the sidebar.
 *
 * IMPORTANT: This resets its error state whenever the route changes — otherwise
 * a crashed page would persist the recovery UI across route changes and the
 * sidebar nav would feel "stuck" (URL changes, content doesn't).
 */
export class ErrorBoundary extends React.Component<
  { children: React.ReactNode; routeKey: string },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode; routeKey: string }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    // eslint-disable-next-line no-console
    console.error("[ErrorBoundary] Caught render error:", error, info);
    // a page file from before the last update is gone: load the new version instead of showing a crash
    if (isChunkLoadError(error)) reloadOnceForNewVersion();
  }

  componentDidMount() {
    // Reset error state on initial mount — this is critical.
    // componentDidUpdate only fires on UPDATES after mount, NOT on the first render.
    // Without this, a fresh ErrorBoundary instance would stay in error state
    // until the next componentDidUpdate (which might never come if the pathname
    // doesn't actually change in a way the comparison detects).
    if (this.state.hasError) {
      this.setState({ hasError: false, error: undefined });
    }
  }

  componentDidUpdate(prevProps: { routeKey: string }) {
    // Reset error state on route change so the next page can render
    if (this.state.hasError && prevProps.routeKey !== this.props.routeKey) {
      this.setState({ hasError: false, error: undefined });
    }
  }

  private handleReload = () => {
    this.setState({ hasError: false, error: undefined });
  };

  render() {
    if (this.state.hasError && isChunkLoadError(this.state.error)) {
      // the app was updated while this tab was open; retrying the same missing file cannot work, a full reload can
      return (
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 gap-4" data-testid="new-version-notice">
          <div className="rounded-full bg-primary/10 p-3">
            <RefreshCw className="w-8 h-8 text-primary" />
          </div>
          <div className="text-center max-w-md">
            <h2 className="text-xl font-semibold text-foreground mb-2">Plutomis was updated</h2>
            <p className="text-sm text-muted-foreground">Reload the page to get the latest version. Your work is saved.</p>
          </div>
          <Button onClick={() => window.location.reload()}>
            <RefreshCw className="w-4 h-4 mr-2" />
            Reload
          </Button>
        </div>
      );
    }
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 gap-4">
          <div className="rounded-full bg-destructive/10 p-3">
            <AlertCircle className="w-8 h-8 text-destructive" />
          </div>
          <div className="text-center max-w-md">
            <h2 className="text-xl font-semibold text-foreground mb-2">
              Something went wrong on this page
            </h2>
            <p className="text-sm text-muted-foreground mb-1">
              The page crashed while rendering. Click below to retry, or use
              the sidebar to navigate to another page.
            </p>
            {this.state.error && (
              <p className="text-xs text-muted-foreground/70 font-mono mt-2 break-all">
                {this.state.error.message}
              </p>
            )}
          </div>
          <Button onClick={this.handleReload} variant="outline">
            <RefreshCw className="w-4 h-4 mr-2" />
            Retry
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}

/**
 * Wrapper component that reads the current pathname and passes it to
 * ErrorBoundary as a key. When the route changes, the boundary resets.
 */
export function ErrorBoundaryWithRoute({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  return (
    <ErrorBoundary routeKey={location.pathname}>{children}</ErrorBoundary>
  );
}