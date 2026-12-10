import { describe, expect, it } from "vitest";
import {
  computeSortOrders,
  dateInputToIso,
  describeActivity,
  filtersToParams,
  groupByStatus,
  isoToDateInput,
  EMPTY_FILTERS,
} from "../tasks";
import type { ActivityItem, Task } from "../api/tasks-api";

const task = (id: string, number: number, sort_order: number, status: Task["status"] = "todo"): Task =>
  ({ id, number, sort_order, status }) as Task;

describe("groupByStatus", () => {
  it("orders by sort_order, then newest number first", () => {
    const groups = groupByStatus([task("a", 1, 0), task("b", 2, 0), task("c", 3, -5), task("d", 4, 0, "done")]);
    expect(groups.todo.map((t) => t.id)).toEqual(["c", "b", "a"]);
    expect(groups.done.map((t) => t.id)).toEqual(["d"]);
  });
});

describe("computeSortOrders", () => {
  it("uses the midpoint when there is room", () => {
    const col = [task("a", 1, 0), task("b", 2, 1024)];
    expect(computeSortOrders(col, 1, "m")).toEqual({ m: 512 });
  });
  it("goes above the first and below the last", () => {
    const col = [task("a", 1, 100), task("b", 2, 200)];
    expect(computeSortOrders(col, 0, "m")).toEqual({ m: 100 - 1024 });
    expect(computeSortOrders(col, 2, "m")).toEqual({ m: 200 + 1024 });
    expect(computeSortOrders([], 0, "m")).toEqual({ m: 0 });
  });
  it("renumbers the column when neighbours are tied", () => {
    const col = [task("a", 1, 0), task("b", 2, 0), task("c", 3, 0)];
    const result = computeSortOrders(col, 1, "m");
    expect(result.m).toBe(1024);
    expect(result.b).toBe(2048);
    expect(result.c).toBe(3072);
    expect(result.a).toBeUndefined();
  });
});

describe("filtersToParams", () => {
  it("sends only what is set", () => {
    expect(filtersToParams(EMPTY_FILTERS)).toEqual({ limit: 500 });
    expect(filtersToParams({ ...EMPTY_FILTERS, status: ["todo", "done"], assignee: "me", priority: [1], q: " x " })).toEqual({
      limit: 500,
      status: "todo,done",
      assignee: "me",
      priority: "1",
      q: "x",
    });
  });
  it("leaves multi priority to the client", () => {
    expect(filtersToParams({ ...EMPTY_FILTERS, priority: [1, 2] })).toEqual({ limit: 500 });
  });
});

describe("due dates", () => {
  it("round trips a picked day", () => {
    const iso = dateInputToIso("2026-11-05")!;
    expect(isoToDateInput(iso)).toBe("2026-11-05");
    expect(dateInputToIso("nope")).toBeNull();
  });
});

describe("describeActivity", () => {
  const item = (action: string, payload: unknown): ActivityItem =>
    ({ id: "1", action, actor: { type: "user", id: "u", name: "A" }, payload, occurred_at: "" }) as ActivityItem;
  it("reads status changes", () => {
    expect(describeActivity(item("status_changed", { from: "todo", to: "in_progress" }))).toBe("changed status from todo to in progress");
  });
  it("copes with an empty payload", () => {
    expect(describeActivity(item("status_changed", null))).toBe("changed the status");
    expect(describeActivity(item("something_new", {}))).toBe("something new");
  });
});
