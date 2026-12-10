// @vitest-environment jsdom
/**
 * The shared infinite list: the hook (useInfiniteList) and the footer (InfiniteListFooter). 120 rows in three pages (50, 50, 20): the first page is 50,
 * the next page loads when the sentinel comes into view, the end is said, a failed page keeps the rows and offers Retry, and the Load more button
 * works without any observer (keyboard).
 */
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InfiniteListFooter } from "@/components/ds";
import { PAGE_SIZE, useInfiniteList, useWindowedList } from "@/hooks/useInfiniteList";
import { installIntersectionStub } from "./io-stub";

const TOTAL = 120;
const fetchPage = vi.fn();

function Harness({ noun = "things" }: { noun?: string }) {
  const list = useInfiniteList<{ id: string }, number>({
    queryKey: ["t"],
    firstCursor: 0,
    getId: (x) => x.id,
    fetchPage: (offset, signal) => fetchPage(offset, signal),
  });
  if (list.isLoading) return <p>loading</p>;
  if (list.isError) return <button onClick={() => list.refetch()}>first retry</button>;
  return (
    <div>
      <h2>Total {list.total}</h2>
      <ul>{list.items.map((x) => <li key={x.id} data-testid="row">{x.id}</li>)}</ul>
      <InfiniteListFooter loaded={list.items.length} total={list.total} hasMore={list.hasMore} isLoadingMore={list.isLoadingMore} failed={list.loadMoreFailed} errorMessage={(list.query.error as Error | null)?.message} onLoadMore={list.loadMore} onRetry={() => list.query.fetchNextPage()} noun={noun} />
    </div>
  );
}

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Harness /></QueryClientProvider>);

let io: ReturnType<typeof installIntersectionStub>;
beforeEach(() => {
  io = installIntersectionStub();
  fetchPage.mockReset().mockImplementation(async (offset: number) => {
    const n = Math.min(PAGE_SIZE, TOTAL - offset);
    return { items: Array.from({ length: n }, (_, i) => ({ id: `r${offset + i}` })), total: TOTAL, next: offset + n < TOTAL ? offset + n : null };
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("an infinite list", () => {
  it("loads 50 first, shows the server's total, and offers Load more", async () => {
    mount();
    expect(await screen.findAllByTestId("row")).toHaveLength(50);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage.mock.calls[0][0]).toBe(0);
    expect(screen.getByText("Total 120")).toBeTruthy();
    expect(screen.getByText("Showing 50 of 120")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Load more" })).toBeTruthy();
  });

  it("loads the next 50 when the sentinel comes into view, then the last 20, then says it is the end", async () => {
    mount();
    await screen.findAllByTestId("row");
    act(() => io.intersect());
    await waitFor(() => expect(screen.getAllByTestId("row")).toHaveLength(100));
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([0, 50]);
    expect(screen.queryByTestId("list-end")).toBeNull();
    act(() => io.intersect());
    await waitFor(() => expect(screen.getAllByTestId("row")).toHaveLength(120));
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([0, 50, 100]);
    expect(screen.getByTestId("list-end").textContent).toMatch(/end of the list/);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(io.live()).toBe(0); // nothing watches once there is no next page
    // no row twice
    const ids = screen.getAllByTestId("row").map((r) => r.textContent);
    expect(new Set(ids).size).toBe(120);
  });

  it("asks for one page at a time even if the sentinel fires again while a page is loading", async () => {
    let release: () => void = () => {};
    fetchPage.mockImplementationOnce(async () => ({ items: Array.from({ length: 50 }, (_, i) => ({ id: `r${i}` })), total: TOTAL, next: 50 }));
    mount();
    await screen.findAllByTestId("row");
    fetchPage.mockImplementationOnce(() => new Promise((res) => { release = () => res({ items: [{ id: "r50" }], total: TOTAL, next: null }); }));
    act(() => io.intersect());
    await screen.findByText("Loading more things");
    act(() => io.intersect());
    act(() => io.intersect());
    expect(fetchPage).toHaveBeenCalledTimes(2);
    await act(async () => release());
    await waitFor(() => expect(screen.getAllByTestId("row")).toHaveLength(51));
  });

  it("keeps the rows when a page fails, says so, and Retry loads it", async () => {
    mount();
    await screen.findAllByTestId("row");
    fetchPage.mockRejectedValueOnce(new Error("network down"));
    act(() => io.intersect());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not load more things: network down/);
    expect(screen.getAllByTestId("row")).toHaveLength(50);
    expect(io.live()).toBe(0); // paused: a failing request is not hammered
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getAllByTestId("row")).toHaveLength(100));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("works with the Load more button alone (no IntersectionObserver, keyboard)", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    mount();
    await screen.findAllByTestId("row");
    const btn = screen.getByRole("button", { name: "Load more" });
    btn.focus();
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(screen.getAllByTestId("row")).toHaveLength(100));
  });

  it("a failed first page is an error with a retry, not an empty list", async () => {
    fetchPage.mockRejectedValueOnce(new Error("boom"));
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "first retry" }));
    expect(await screen.findAllByTestId("row")).toHaveLength(50);
  });
});

describe("a list the server sent whole", () => {
  function Windowed() {
    const [items] = useState(() => Array.from({ length: 120 }, (_, i) => i));
    const w = useWindowedList(items);
    return <div><p>{w.items.length} of {w.total}</p><InfiniteListFooter loaded={w.items.length} total={w.total} hasMore={w.hasMore} onLoadMore={w.loadMore} noun="routes" /></div>;
  }
  it("shows 50 and reveals 50 more, like the paged lists", async () => {
    render(<Windowed />);
    expect(screen.getByText("50 of 120")).toBeTruthy();
    act(() => io.intersect());
    await screen.findByText("100 of 120");
    await userEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("120 of 120");
    expect(screen.getByTestId("list-end")).toBeTruthy();
  });
});
