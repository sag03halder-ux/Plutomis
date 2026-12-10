// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { alertDialog, confirmDialog, DialogHost } from "./dialogs";

afterEach(() => cleanup());

describe("in-app dialogs", () => {
  it("confirmDialog resolves true on confirm and false on cancel", async () => {
    const user = userEvent.setup();
    render(<DialogHost />);
    const yes = confirmDialog({ title: "Remove this member?", description: "Line one\nLine two", confirmLabel: "Remove", destructive: true });
    const modal = await screen.findByTestId("app-dialog");
    expect(within(modal).getByText("Remove this member?")).toBeTruthy();
    expect(within(modal).getByText(/Line one/)).toBeTruthy();
    await user.click(within(modal).getByRole("button", { name: "Remove" }));
    await expect(yes).resolves.toBe(true);
    await waitFor(() => expect(screen.queryByTestId("app-dialog")).toBeNull());

    const no = confirmDialog({ title: "Sure?" });
    await user.click(within(await screen.findByTestId("app-dialog")).getByRole("button", { name: "Cancel" }));
    await expect(no).resolves.toBe(false);
  });

  it("Escape cancels", async () => {
    const user = userEvent.setup();
    render(<DialogHost />);
    const p = confirmDialog({ title: "Sure?" });
    await screen.findByTestId("app-dialog");
    await user.keyboard("{Escape}");
    await expect(p).resolves.toBe(false);
  });

  it("alertDialog has one button and resolves when it is closed", async () => {
    const user = userEvent.setup();
    render(<DialogHost />);
    const p = alertDialog({ title: "Could not upload", description: "Try again.", tone: "error" });
    const modal = await screen.findByTestId("app-dialog");
    expect(within(modal).queryByRole("button", { name: "Cancel" })).toBeNull();
    await user.click(within(modal).getByRole("button", { name: "OK" }));
    await expect(p).resolves.toBeUndefined();
  });

  it("window.alert is replaced by the same modal while the host is mounted, and restored after", async () => {
    const native = vi.fn();
    window.alert = native;
    const { unmount } = render(<DialogHost />);
    window.alert("Something went wrong");
    expect(native).not.toHaveBeenCalled();
    expect(await screen.findByText("Something went wrong")).toBeTruthy();
    unmount();
    expect(window.alert).toBe(native);
  });

  it("dialogs asked together are shown one after the other", async () => {
    const user = userEvent.setup();
    render(<DialogHost />);
    const a = confirmDialog({ title: "First" });
    const b = confirmDialog({ title: "Second" });
    await user.click(within(await screen.findByTestId("app-dialog")).getByRole("button", { name: "Confirm" }));
    await expect(a).resolves.toBe(true);
    expect(await screen.findByText("Second")).toBeTruthy();
    await user.click(within(await screen.findByTestId("app-dialog")).getByRole("button", { name: "Confirm" }));
    await expect(b).resolves.toBe(true);
  });
});

// The browser's own dialogs look foreign and block the page. This keeps them from coming back.
describe("no browser dialogs in the app source", () => {
  const root = join(__dirname, "..");
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p); continue; }
      if (/\.(ts|tsx)$/.test(name) && !/\.test\.|__tests__/.test(p) && !p.endsWith(join("lib", "dialogs.tsx"))) files.push(p);
    }
  };
  walk(root);
  it("calls none of alert(), confirm() or prompt() on window", () => {
    const bad: string[] = [];
    for (const f of files) {
      const lines = readFileSync(f, "utf8").split("\n");
      lines.forEach((line, i) => {
        const code = line.replace(/\/\/.*$/, "");
        if (/(^|[^.\w$])(window\.)?(alert|prompt)\(/.test(code) && !/Dialog\(|\.alert\(|toast/.test(code)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
        if (/window\.confirm\(|(^|[^.\w$])confirm\(\s*["'`]/.test(code)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
