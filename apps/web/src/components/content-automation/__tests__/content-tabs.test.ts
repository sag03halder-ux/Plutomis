import { describe, expect, it } from "vitest";
import { CONTENT_AUTOMATION_TABS, CONTENT_HOME, activeTab } from "@/components/content-automation/tabs";
import { NAV_SECTIONS, activeNavUrl } from "@/components/nav-config";
import { titleForPath } from "@/lib/page-title";

describe("Content tabs", () => {
  it("open on Posts, in the order Posts, Calendar, Trends, Auto comments, Settings", () => {
    expect(CONTENT_AUTOMATION_TABS.map((t) => t.label)).toEqual(["Posts", "Calendar", "Trends", "Auto comments", "Settings"]);
    expect(CONTENT_HOME).toBe("/posts");
  });
  it("keep their old routes, so old links still work", () => {
    expect(CONTENT_AUTOMATION_TABS.map((t) => t.to)).toEqual(["/posts", "/trend-calendar", "/trends", "/feed-automation", "/content-automation"]);
  });
  it("each page highlights its own tab", () => {
    expect(activeTab("/posts")?.label).toBe("Posts");
    expect(activeTab("/trend-calendar")?.label).toBe("Calendar");
    expect(activeTab("/trends")?.label).toBe("Trends");
    expect(activeTab("/trends/topics/abc")?.label).toBe("Trends");
    expect(activeTab("/trends/monitors")?.label).toBe("Trends");
    expect(activeTab("/feed-automation")?.label).toBe("Auto comments");
    expect(activeTab("/content-automation")?.label).toBe("Settings");
    expect(activeTab("/inbox")).toBeNull();
  });
});

describe("the sidebar's Content link", () => {
  const content = NAV_SECTIONS.flatMap((s) => s.items).find((i) => i.title === "Content")!;
  it("opens Posts", () => {
    expect(content.url).toBe("/posts");
  });
  it("stays highlighted on every content page, Post templates and the Calendar included", () => {
    for (const path of ["/posts", "/trend-calendar", "/trends", "/trends/topics/x", "/trends/monitors", "/feed-automation", "/content-automation", "/post-templates"]) {
      expect(activeNavUrl(path), path).toBe("/posts");
    }
    expect(activeNavUrl("/templates")).toBe("/templates"); // the message library is not content
  });
});

describe("page titles", () => {
  it("use the new names", () => {
    expect(titleForPath("/content-automation")).toBe("Content settings");
    expect(titleForPath("/feed-automation")).toBe("Auto comments");
    expect(titleForPath("/trend-calendar")).toBe("Content calendar");
  });
});
