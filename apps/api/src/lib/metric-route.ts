/**
 * The "route" label on the HTTP metrics. A matched route is its pattern ("/api/v1/campaigns/:id"), never the real URL, so ids do not
 * make new series. A request that matched no route (a 404: scanners asking for /.env and the like) all share one label. Using the raw
 * URL there gave every probe its own series, an unbounded number that anyone on the internet could keep growing.
 */
export const UNMATCHED_ROUTE = "unmatched";

export function metricRoute(request: { routeOptions?: { url?: string } | null; is404?: boolean }): string {
    if (request.is404) return UNMATCHED_ROUTE;
    return request.routeOptions?.url || UNMATCHED_ROUTE;
}
