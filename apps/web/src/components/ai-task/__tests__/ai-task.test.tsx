// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { AiTask } from "@/lib/api/ai-tasks-api";

const api = vi.hoisted(() => ({ getLatestAiTask: vi.fn(), startAiTask: vi.fn(), dismissAiTask: vi.fn() }));
vi.mock("@/lib/api/ai-tasks-api", () => api);
vi.mock("@/contexts/WorkspaceContext", () => ({ useWorkspace: () => ({ workspaceId: "w1" }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
const playbooks = vi.hoisted(() => ({ invalidate: vi.fn() }));
vi.mock("@/hooks/usePlaybooks", async (orig) => ({
  ...(await orig<typeof import("@/hooks/usePlaybooks")>()),
  usePlaybookList: () => ({ isPending: false, isError: false, data: { playbooks: [] }, refetch: vi.fn() }),
  usePlaybook: () => ({ isPending: true }),
  useInvalidatePlaybooks: () => playbooks.invalidate,
}));

import { CompileReview } from "@/components/playbooks/CompileReview";
import { TaskPanel, currentStep, formatElapsed, type TaskStep } from "../TaskPanel";
import { useAiTask } from "@/hooks/useAiTask";

const base = (over: Partial<AiTask<any>> = {}): AiTask<any> => ({
  id: "t1", kind: "playbooks.compile", status: "running", stage: "find_rules", stages: [{ stage: "read", at: "2026-11-05T10:00:00Z", detail: "2 documents" }, { stage: "find_rules", at: "2026-11-05T10:00:05Z" }],
  params: {}, result: null, error: null, created_at: new Date(Date.now() - 42_000).toISOString(), updated_at: new Date().toISOString(), finished_at: null, ...over,
});
const done = (): AiTask<any> => base({ status: "done", stage: null, finished_at: new Date().toISOString(), result: { playbook: { id: "p1", name: "Compiled from my SOPs" }, created: 3, model: "m", calls: 1, tokens: 900, omitted_passages: 0, dropped: [{ reason: "quote_not_found", count: 2 }], docs: [{ doc_id: "d1", title: "Refund SOP", version: 4 }] } });
const failed = (code = "model_unavailable"): AiTask<any> => base({ status: "failed", stage: null, finished_at: new Date().toISOString(), error: { code, message: code === "no_sops" ? "There is no SOP to read yet." : "The model could not be reached. Nothing was changed.", status: 503 } });

const mount = (ui: React.ReactElement) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
};

beforeEach(() => { Object.values(api).forEach((m) => m.mockReset()); playbooks.invalidate.mockReset(); });
afterEach(() => cleanup());

describe("Compile from my SOPs after a refresh", () => {
  it("shows it still running, with the step it is on, and the button is disabled", async () => {
    api.getLatestAiTask.mockResolvedValue(base());
    mount(<CompileReview canEdit />);
    expect(await screen.findByTestId("task-running")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText(/keeps running here/i)).toBeTruthy();
    const current = document.querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain("Finding the rules");
    expect((screen.getByTestId("compile-button") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("task-elapsed").textContent).toMatch(/^0:4\d$/);
  });
  it("shows what it found when it finished while the page was closed, without any new request to the model", async () => {
    api.getLatestAiTask.mockResolvedValue(done());
    mount(<CompileReview canEdit />);
    expect(await screen.findByTestId("task-done")).toBeTruthy();
    expect(screen.getByText("Found 3 rules")).toBeTruthy();
    expect(screen.getByText(/Refund SOP \(version 4\)/)).toBeTruthy();
    expect(screen.getByText(/2 that had no quote that is really in the SOP/)).toBeTruthy();
    expect(api.startAiTask).not.toHaveBeenCalled();
    expect((screen.getByTestId("compile-button") as HTMLButtonElement).disabled).toBe(false);
    expect(playbooks.invalidate).not.toHaveBeenCalled();
  });
  it("starting it asks the server to run it and shows it running at once", async () => {
    api.getLatestAiTask.mockResolvedValue(null);
    api.startAiTask.mockResolvedValue({ task: base({ stage: null, stages: [] }), started: true });
    mount(<CompileReview canEdit />);
    await screen.findByText("Nothing waits for review");
    fireEvent.click(screen.getByTestId("compile-button"));
    expect(await screen.findByTestId("task-running")).toBeTruthy();
    expect(api.startAiTask).toHaveBeenCalledWith("playbooks.compile", undefined);
  });
  it("a viewer sees no Compile button", async () => {
    api.getLatestAiTask.mockResolvedValue(null);
    mount(<CompileReview canEdit={false} />);
    await screen.findByText("Nothing waits for review");
    expect(screen.queryByTestId("compile-button")).toBeNull();
    expect(screen.getByText("Only admins and owners can compile.")).toBeTruthy();
  });
  it("a failure says why and offers Run again; no SOP offers Open Docs; Hide removes it", async () => {
    api.getLatestAiTask.mockResolvedValue(failed("no_sops"));
    api.dismissAiTask.mockResolvedValue({ dismissed: true });
    mount(<CompileReview canEdit />);
    expect(await screen.findByTestId("task-failed")).toBeTruthy();
    expect(screen.getByText("There is no SOP to read yet.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Docs" }).getAttribute("href")).toBe("/docs");
    fireEvent.click(screen.getByRole("button", { name: "Hide" }));
    await waitFor(() => expect(screen.queryByTestId("task-failed")).toBeNull());
    expect(api.dismissAiTask).toHaveBeenCalledWith("t1");
  });
  it("Run again starts a new one", async () => {
    api.getLatestAiTask.mockResolvedValue(failed());
    api.startAiTask.mockResolvedValue({ task: base(), started: true });
    mount(<CompileReview canEdit />);
    fireEvent.click(await screen.findByRole("button", { name: /Run again/ }));
    expect(await screen.findByTestId("task-running")).toBeTruthy();
    expect(api.startAiTask).toHaveBeenCalledTimes(1);
  });
});

function Harness({ onFinished }: { onFinished: (t: AiTask<any>) => void }) {
  const t = useAiTask<any>("playbooks.compile", { onFinished });
  return <div data-testid="state">{t.task ? t.task.status : "none"}</div>;
}

describe("useAiTask", () => {
  it("polls while running, notices the end once, and does not announce a result that was already there", async () => {
    const onFinished = vi.fn();
    api.getLatestAiTask.mockResolvedValueOnce(base()).mockResolvedValue(done());
    mount(<Harness onFinished={onFinished} />);
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("running"));
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("done"), { timeout: 5000 });
    expect(onFinished).toHaveBeenCalledTimes(1);
    cleanup(); onFinished.mockReset();
    api.getLatestAiTask.mockReset(); api.getLatestAiTask.mockResolvedValue(done());
    mount(<Harness onFinished={onFinished} />);
    await waitFor(() => expect(screen.getByTestId("state").textContent).toBe("done"));
    expect(onFinished).not.toHaveBeenCalled();
  });
});

describe("TaskPanel helpers", () => {
  const steps: TaskStep[] = [{ id: "a", stage: "read", label: "A" }, { id: "b", stage: "find_rules", label: "B" }, { id: "c", stage: "save", label: "C" }];
  it("formats elapsed time", () => {
    expect([formatElapsed(0), formatElapsed(42_000), formatElapsed(187_000), formatElapsed(3_731_000), formatElapsed(-5)]).toEqual(["0:00", "0:42", "3:07", "1:02:11", "0:00"]);
  });
  it("maps the stage to a step: unknown or none is the first, done is past the last", () => {
    expect(currentStep(base({ stage: "save" }), steps)).toBe(2);
    expect(currentStep(base({ stage: null }), steps)).toBe(0);
    expect(currentStep(base({ stage: "something_new" }), steps)).toBe(0);
    expect(currentStep(done(), steps)).toBe(3);
  });
  it("a finished task without a result still renders", () => {
    mount(<TaskPanel task={base({ status: "done", result: null, finished_at: new Date().toISOString() })} steps={steps} runningTitle="x" renderResult={() => <p>result</p>} onRetry={() => undefined} onDismiss={() => undefined} />);
    expect(screen.getByTestId("task-done")).toBeTruthy();
    expect(screen.queryByText("result")).toBeNull();
  });
});
