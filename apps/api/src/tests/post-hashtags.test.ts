import { describe, it, expect } from "vitest";
import { appendMissingHashtags } from "../services/trends/generate-post.service.js";

describe("appendMissingHashtags", () => {
  it("adds hashtags the body does not have", () => {
    expect(appendMissingHashtags("A post.", ["#SaaS", "Founders"])).toBe("A post.\n\n#SaaS #Founders");
  });
  it("does not repeat hashtags already in the body (case-insensitive), the real-draft bug", () => {
    const body = "Audit exposure.\n\n#SaaS #Cybersecurity #Founders";
    expect(appendMissingHashtags(body, ["#SaaS", "#cybersecurity", "#Founders"])).toBe(body);
  });
  it("adds only the missing ones and dedupes the list itself", () => {
    expect(appendMissingHashtags("Text #AI", ["#AI", "#Hiring", "#hiring", "Recruiting Ops"])).toBe("Text #AI\n\n#Hiring #RecruitingOps");
  });
  it("caps at five new tags", () => {
    expect(appendMissingHashtags("x", ["#a", "#b", "#c", "#d", "#e", "#f"]).split("\n\n")[1].split(" ")).toHaveLength(5);
  });
});
