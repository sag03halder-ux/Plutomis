/**
 * Global active-workspace tracking for API wrappers.
 *
 * The frontend has 8 independent API wrappers (leads-api, feed-api,
 * conversations-api, accounts-api, dashboard-api, trends-api, post-templates-api,
 * templates-api, campaigns-api). Before this module, each one had to remember to
 * pass `workspace_id` / `x-workspace-id` per call — easy to forget, easy to drift
 * from the api-server's `verifyWorkspaceAccess` guard.
 *
 * The WorkspaceContext provider calls `setActiveWorkspaceId(currentWorkspace?.id)`
 * whenever the active workspace changes. Every request helper then reads this
 * singleton at fetch time and auto-injects the `x-workspace-id` header so the
 * api-server's workspace guard always succeeds.
 *
 * SSR-safe: defaults to null in non-browser environments and on first paint.
 */

let activeWorkspaceId: string | null = null;
const subscribers = new Set<() => void>();

export function setActiveWorkspaceId(id: string | null): void {
    activeWorkspaceId = id ?? null;
    for (const s of subscribers) {
        try {
            s();
        }
        catch {
            // ignore subscriber errors
        }
    }
}

export function getActiveWorkspaceId(): string | null {
    return activeWorkspaceId;
}

export function getAuthHeader(): Record<string, string> {
    return activeWorkspaceId ? { "x-workspace-id": activeWorkspaceId } : {};
}

/**
 * Subscribe to workspace-id changes (for components that need to refetch on
 * workspace switch). Returns an unsubscribe function.
 */
export function onActiveWorkspaceChange(cb: () => void): () => void {
    subscribers.add(cb);
    return () => subscribers.delete(cb);
}
