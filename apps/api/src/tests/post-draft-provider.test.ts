import { describe, it, expect, afterEach } from "vitest";
import { postDraftProvider } from "../services/trends/generate-post.service.js";

describe("postDraftProvider", () => {
  const prev = process.env.POST_DRAFT_PROVIDER;
  afterEach(() => { if (prev === undefined) delete process.env.POST_DRAFT_PROVIDER; else process.env.POST_DRAFT_PROVIDER = prev; });

  it("drafts with OpenAI gpt-5.4-mini by default", () => {
    delete process.env.POST_DRAFT_PROVIDER;
    const p = postDraftProvider();
    expect(p.name).toBe("openai");
    expect(p.model).toBe("gpt-5.4-mini");
  });
  it("goes back to MiniMax when asked", () => {
    process.env.POST_DRAFT_PROVIDER = "minimax";
    const p = postDraftProvider();
    expect(p.name).toBe("minimax");
    expect(p.model).toMatch(/minimax/i);
  });
  it("treats any other value as the default", () => {
    process.env.POST_DRAFT_PROVIDER = "bogus";
    expect(postDraftProvider().name).toBe("openai");
  });
});
