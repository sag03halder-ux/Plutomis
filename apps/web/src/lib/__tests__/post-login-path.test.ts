import { beforeEach, describe, expect, it } from "vitest";
import { clearPostLoginPath, peekPostLoginPath, rememberPostLoginPath } from "../post-login-path";

const store = new Map<string, string>();
(globalThis as any).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

describe("post-login path", () => {
  beforeEach(() => store.clear());

  it("remembers a deep link including its query string", () => {
    rememberPostLoginPath("/campaigndetails?id=abc/audience");
    expect(peekPostLoginPath()).toBe("/campaigndetails?id=abc/audience");
    clearPostLoginPath();
    expect(peekPostLoginPath()).toBeNull();
  });

  it("never stores an external or looping destination", () => {
    rememberPostLoginPath("https://evil.example/phish");
    expect(peekPostLoginPath()).toBeNull();
    rememberPostLoginPath("//evil.example");
    expect(peekPostLoginPath()).toBeNull();
    rememberPostLoginPath("/auth");
    expect(peekPostLoginPath()).toBeNull();
    rememberPostLoginPath("/");
    expect(peekPostLoginPath()).toBeNull();
  });

  it("rejects a tampered stored value", () => {
    store.set("gp_post_login_path", "javascript:alert(1)");
    expect(peekPostLoginPath()).toBeNull();
  });
});
