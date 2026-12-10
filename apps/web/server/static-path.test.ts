import { describe, expect, it } from "vitest";
import path from "node:path";
import { resolveStaticPath } from "./static-path";

const DIST = "/app/public";

describe("resolveStaticPath", () => {
  it("resolves ordinary asset paths inside the build folder", () => {
    expect(resolveStaticPath(DIST, "assets/index-abc123.js")).toBe(path.join(DIST, "assets/index-abc123.js"));
    expect(resolveStaticPath(DIST, "favicon.ico")).toBe(path.join(DIST, "favicon.ico"));
    expect(resolveStaticPath(DIST, "/assets/app.css")).toBe(path.join(DIST, "assets/app.css"));
  });

  it("refuses anything that climbs out of the folder", () => {
    expect(resolveStaticPath(DIST, "../package.json")).toBeNull();
    expect(resolveStaticPath(DIST, "../../server/server.js")).toBeNull();
    expect(resolveStaticPath(DIST, "assets/../../package.json")).toBeNull();
    // what the router hands over after decoding %2e%2e%2f
    expect(resolveStaticPath(DIST, "../../etc/passwd.txt")).toBeNull();
  });

  it("does not treat a sibling folder with the same prefix as inside", () => {
    expect(resolveStaticPath(DIST, "../public-secrets/key.json")).toBeNull();
  });

  it("refuses null bytes", () => {
    expect(resolveStaticPath(DIST, "app.js\0.png")).toBeNull();
  });

  it("allows paths that go up and back down inside the folder", () => {
    expect(resolveStaticPath(DIST, "assets/../favicon.ico")).toBe(path.join(DIST, "favicon.ico"));
  });
});

describe("served file types", () => {
  it("serves the extension download: a .zip is a static file with the zip content type", async () => {
    const { STATIC_EXTENSIONS, MIME_TYPES } = await import("./static-path");
    expect(STATIC_EXTENSIONS.test("downloads/plutomis-meeting-notes.zip")).toBe(true);
    expect(MIME_TYPES[".zip"]).toBe("application/zip");
  });
  it("every listed extension has a content type, and unknown paths are not static", async () => {
    const { STATIC_EXTENSIONS, MIME_TYPES } = await import("./static-path");
    const listed = (STATIC_EXTENSIONS.source.match(/\((.*)\)\$/)?.[1] ?? "").split("|");
    for (const ext of listed) expect(MIME_TYPES[`.${ext}`], ext).toBeTruthy();
    expect(STATIC_EXTENSIONS.test("campaigns/123")).toBe(false);
  });
});
