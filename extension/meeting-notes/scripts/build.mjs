// Builds the extension: node scripts/build.mjs   (GP_ENV=production|review|dev, default production)
//   dist/<env>/            the unpacked extension (Chrome: chrome://extensions, Developer mode, Load unpacked)
//   dist/plutomis-meeting-notes-<env>-<version>.zip   the same files, zipped (sideloading and the Chrome Web Store upload)
// The API address is a BUILD-TIME constant: it is written into config.js and is the only host permission in the manifest.
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { makeZip } from "./zip.mjs";

export const PROFILES = {
  // Plutomis Community: the extension talks to YOUR installation. Set PLUTOMIS_API_URL and PLUTOMIS_APP_URL when building
  // (the web image passes APP_URL for both, since the web app forwards /api to the API); unset, it points at a local install.
  production: { api: (process.env.PLUTOMIS_API_URL || "http://localhost:4000").replace(/\/+$/, ""), app: (process.env.PLUTOMIS_APP_URL || "http://localhost:3000").replace(/\/+$/, ""), suffix: "" },
  dev: { api: "http://localhost:4000", app: "http://localhost:5173", suffix: " (dev)" },
  test: { api: "http://127.0.0.1:4180", app: "http://127.0.0.1:4181", suffix: " (test)" },
};

export const MEET_MATCHES = ["https://meet.google.com/*"];

export const DESCRIPTION = "Plutomis in your browser: meeting notes for booked calls, and LinkedIn and task tools when your workspace turns them on.";

/** The only site the LinkedIn tools ever touch. OPTIONAL: asked for when the person turns the tools on (page address) or presses Connect (cookies). */
export const LINKEDIN_HOSTS = ["https://www.linkedin.com/*"];

export function manifestFor(env, version, apiOrigin, extraHosts = [], { grantLinkedIn = false } = {}) {
  const profile = PROFILES[env];
  // The automated browser test cannot click Chrome's permission prompt, so ONLY the test build (GP_TEST_GRANT_LINKEDIN=1) declares the
  // LinkedIn permissions as granted at install. Every other build keeps them optional (checked by test/build.test.mjs).
  const linkedInRequired = env === "test" && grantLinkedIn;
  return {
    manifest_version: 3,
    name: `Plutomis${profile.suffix}`,
    short_name: "Plutomis",
    version,
    description: DESCRIPTION,
    minimum_chrome_version: "116",
    icons: { 16: "icons/icon-16.png", 32: "icons/icon-32.png", 48: "icons/icon-48.png", 128: "icons/icon-128.png" },
    action: { default_title: "Plutomis", default_popup: "popup.html", default_icon: { 16: "icons/icon-16.png", 32: "icons/icon-32.png" } },
    background: { service_worker: "background.js", type: "module" },
    permissions: ["tabCapture", "offscreen", "storage", "activeTab", "alarms", "sidePanel", ...(linkedInRequired ? ["cookies"] : [])],
    ...(linkedInRequired ? {} : { optional_permissions: ["cookies"] }),
    host_permissions: [`${apiOrigin}/*`, ...extraHosts, ...(linkedInRequired ? LINKEDIN_HOSTS : [])],
    ...(linkedInRequired ? {} : { optional_host_permissions: LINKEDIN_HOSTS }),
    side_panel: { default_path: "sidepanel.html" },
    // The only two scripts that ever run in a page, and only on Google Meet (the test build adds its fake call host). Both run at document start so the
    // page's calls to RTCPeerConnection and getUserMedia are seen; the first runs in the page's own world (it has to wrap those APIs), the second in the
    // extension's isolated world (banner and messages to the service worker).
    content_scripts: [
      { matches: [...MEET_MATCHES, ...extraHosts], js: ["content/meet-bridge.js"], run_at: "document_start", all_frames: false, match_about_blank: false },
      { matches: [...MEET_MATCHES, ...extraHosts], js: ["content/meet-main.js"], run_at: "document_start", world: "MAIN", all_frames: false, match_about_blank: false },
    ],
    content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
  };
}

/** `// @test-only-start ... // @test-only-end` stays only in the test build, `// @prod-only-start ... // @prod-only-end` only in the others. */
export function stripBlocks(text, env) {
  const drop = env === "test" ? "prod" : "test";
  const keep = env === "test" ? "test" : "prod";
  return text
    .replace(new RegExp(`^[ \\t]*// @${drop}-only-start[\\s\\S]*?// @${drop}-only-end[ \\t]*\\r?\\n`, "gm"), "")
    .replace(new RegExp(`^[ \\t]*// @${keep}-only-(start|end)[ \\t]*\\r?\\n`, "gm"), "");
}

/**
 * Content scripts are classic scripts: they cannot `import`. Their imports of ../core/*.js are inlined here (those modules have no imports of their
 * own beyond each other), and everything is wrapped in a function so no name leaks into the page's global scope.
 */
export function bundleContentScript(srcRoot, file) {
  const seen = new Set();
  const parts = [];
  const visit = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    let text = readFileSync(path, "utf8");
    const imports = [...text.matchAll(/^import\s*\{[^}]*\}\s*from\s*"(\.[^"]+)";?[ \t]*\r?\n/gm)];
    for (const m of imports) visit(join(dirname(path), m[1]));
    text = text.replace(/^import\s*\{[^}]*\}\s*from\s*"[^"]+";?[ \t]*\r?\n/gm, "").replace(/^export\s+(?=(async\s+)?(function|class|const|let|var)\b)/gm, "");
    parts.push(`// ---- ${relative(srcRoot, path).split("\\").join("/")} ----\n${text}`);
  };
  visit(file);
  return `(() => {\n${parts.join("\n")}\n})();\n`;
}

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

export function build({ env = process.env.GP_ENV || "production", apiOrigin = process.env.GP_API_ORIGIN, appOrigin = process.env.GP_APP_ORIGIN, outRoot, testHosts = process.env.GP_TEST_HOSTS, grantLinkedIn = process.env.GP_TEST_GRANT_LINKEDIN === "1" } = {}) {
  const profile = PROFILES[env];
  if (!profile) throw new Error(`GP_ENV must be one of ${Object.keys(PROFILES).join(", ")}`);
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const api = (apiOrigin || profile.api).replace(/\/$/, "");
  const app = (appOrigin || profile.app).replace(/\/$/, "");
  // A local test install (localhost) may use http; any other address must be https.
  if (env === "production" && !/^https:\/\//.test(api) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(api)) throw new Error("A production build must use an https API address (or http://localhost for a local test)");
  if (!/^https?:\/\/[^/\s*]+$/.test(api)) throw new Error(`API origin must be a bare origin such as https://backend.example.com, got ${api}`);
  // Only the automated browser test may add a host (the fake call page): a real tab capture needs the person's click on the toolbar icon, which a test cannot make.
  if (testHosts && env !== "test") throw new Error("GP_TEST_HOSTS is only for GP_ENV=test");
  if (grantLinkedIn && env !== "test") throw new Error("GP_TEST_GRANT_LINKEDIN is only for GP_ENV=test");
  const extraHosts = testHosts ? String(testHosts).split(",").map((h) => h.trim()).filter(Boolean) : [];
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const out = join(outRoot ?? join(root, "dist"), env);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const files = [];
  for (const file of walk(join(root, "src"))) {
    const name = relative(join(root, "src"), file).split("\\").join("/");
    let data = readFileSync(file);
    if (name.endsWith(".js")) data = Buffer.from(stripBlocks(data.toString("utf8"), env));
    if (name.startsWith("content/") && name.endsWith(".js")) data = Buffer.from(stripBlocks(bundleContentScript(join(root, "src"), file), env));
    if (name === "config.js") data = Buffer.from(`// Written by scripts/build.mjs\nexport const ENV_NAME = ${JSON.stringify(env)};\nexport const API_ORIGIN = ${JSON.stringify(api)};\nexport const APP_ORIGIN = ${JSON.stringify(app)};\n`);
    files.push({ name, data });
  }
  files.push({ name: "manifest.json", data: Buffer.from(`${JSON.stringify(manifestFor(env, pkg.version, api, extraHosts, { grantLinkedIn }), null, 2)}\n`) });
  for (const f of files) {
    const target = join(out, f.name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.data);
  }
  const zipPath = join(outRoot ?? join(root, "dist"), `plutomis-meeting-notes-${env}-${pkg.version}.zip`);
  writeFileSync(zipPath, makeZip(files));
  return { out, zipPath, files: files.map((f) => f.name), api, app };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = build();
  // --copy-to <dir>: also put the zip under a stable name (plutomis-meeting-notes.zip) where the web app serves downloads from, e.g. ../../sitev2/public/downloads
  const i = process.argv.indexOf("--copy-to");
  if (i > 0 && process.argv[i + 1]) {
    mkdirSync(process.argv[i + 1], { recursive: true });
    writeFileSync(join(process.argv[i + 1], "plutomis-meeting-notes.zip"), readFileSync(r.zipPath));
    console.log(`  copied to ${join(process.argv[i + 1], "plutomis-meeting-notes.zip")}`);
  }
  console.log(`built ${r.files.length} files\n  folder ${r.out}\n  zip    ${r.zipPath}\n  API    ${r.api}`);
}
