import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/api/templates-api", () => ({ templatesApi: api }));

import { WARM_INTRO_TEMPLATES, addWarmIntroTemplates } from "@/lib/warm-intro-templates";
import { checkTemplate } from "@/lib/template-variables";

describe("the warm-intro templates", () => {
  it("are the two named ones, for LinkedIn follow-up messages", () => {
    expect(WARM_INTRO_TEMPLATES.map((t) => t.name)).toEqual(["Warm intro request", "Forwardable blurb"]);
    for (const t of WARM_INTRO_TEMPLATES) expect(t.type).toBe("follow_up");
  });
  it("use only variables the sender replaces, no blanks to fill, no dashes, and pass the library checks", () => {
    for (const t of WARM_INTRO_TEMPLATES) {
      expect(t.message).not.toMatch(/[–—]/);
      expect(t.message).not.toMatch(/\[[^\]]*\]/);
      expect(checkTemplate({ message: t.message, type: t.type }).filter((c) => c.level !== "info")).toEqual([]);
    }
  });
});

describe("addWarmIntroTemplates", () => {
  beforeEach(() => {
    api.list.mockReset();
    api.create.mockReset();
    api.create.mockResolvedValue({ data: {}, error: null });
  });
  it("creates both when the library has neither", async () => {
    api.list.mockResolvedValue({ data: [{ name: "Gentle follow-up" }], error: null });
    const r = await addWarmIntroTemplates("ws-1");
    expect(r).toEqual({ added: ["Warm intro request", "Forwardable blurb"], existing: [] });
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.create.mock.calls[0][0]).toMatchObject({ name: "Warm intro request", type: "follow_up", workspace_id: "ws-1" });
  });
  it("skips the ones already there (by name, ignoring case) and creates nothing the second time", async () => {
    api.list.mockResolvedValue({ data: [{ name: "warm intro request" }, { name: "Forwardable blurb" }], error: null });
    const r = await addWarmIntroTemplates("ws-1");
    expect(r).toEqual({ added: [], existing: ["Warm intro request", "Forwardable blurb"] });
    expect(api.create).not.toHaveBeenCalled();
  });
  it("throws the server's message when the list or a create fails", async () => {
    api.list.mockResolvedValue({ data: null, error: { message: "nope" } });
    await expect(addWarmIntroTemplates("ws-1")).rejects.toThrow("nope");
    api.list.mockResolvedValue({ data: [], error: null });
    api.create.mockResolvedValue({ data: null, error: { message: "full" } });
    await expect(addWarmIntroTemplates("ws-1")).rejects.toThrow("full");
  });
});
