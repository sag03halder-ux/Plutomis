import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { after, describe, it } from "node:test";
import { DESCRIPTION, PROFILES, build, manifestFor, stripBlocks } from "../scripts/build.mjs";

const out = mkdtempSync(join(tmpdir(), "gp-ext-"));
after(() => rmSync(out, { recursive: true, force: true }));

function walk(dir) {
  return readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
}

describe("the built extension", () => {
  const r = build({ env: "production", outRoot: out });
  const manifest = JSON.parse(readFileSync(join(r.out, "manifest.json"), "utf8"));

  it("asks for exactly the permissions it justifies and nothing else; LinkedIn access is OPTIONAL and limited to www.linkedin.com", () => {
    assert.deepEqual([...manifest.permissions].sort(), ["activeTab", "alarms", "offscreen", "sidePanel", "storage", "tabCapture"]);
    assert.deepEqual(manifest.host_permissions, ["https://backend.plutomis.com/*"], "required host access only to the configured Plutomis API");
    assert.deepEqual(manifest.optional_permissions, ["cookies"], "the cookie permission is asked for when the person presses Connect");
    assert.deepEqual(manifest.optional_host_permissions, ["https://www.linkedin.com/*"], "one LinkedIn host, optional");
    for (const k of ["externally_connectable", "web_accessible_resources", "commands", "declarative_net_request", "sandbox"]) assert.equal(manifest[k], undefined, k);
    assert.ok(!JSON.stringify(manifest).includes("<all_urls>") && !JSON.stringify(manifest).includes("*://*") && !JSON.stringify(manifest).includes("*.linkedin.com"));
    assert.ok(!manifest.permissions.includes("tabs") && !manifest.permissions.includes("scripting") && !manifest.permissions.includes("webRequest") && !manifest.permissions.includes("cookies"));
    assert.deepEqual(manifest.side_panel, { default_path: "sidepanel.html" });
  });
  it("only the test build with GP_TEST_GRANT_LINKEDIN declares the LinkedIn permissions as granted (the browser test cannot click Chrome's prompt)", () => {
    const t = JSON.parse(readFileSync(join(build({ env: "test", grantLinkedIn: true, outRoot: out }).out, "manifest.json"), "utf8"));
    assert.ok(t.permissions.includes("cookies") && t.host_permissions.includes("https://www.linkedin.com/*") && !t.optional_permissions);
    assert.throws(() => build({ env: "production", grantLinkedIn: true, outRoot: out }), /only for GP_ENV=test/);
    const plainTest = JSON.parse(readFileSync(join(build({ env: "test", outRoot: out }).out, "manifest.json"), "utf8"));
    assert.deepEqual(plainTest.optional_permissions, ["cookies"]);
  });
  it("runs NO content script on LinkedIn: the LinkedIn tools read the tab address only", () => {
    assert.ok(manifest.content_scripts.every((c) => c.matches.every((m) => !/linkedin/.test(m))));
  });
  it("reads the LinkedIn session cookie in one module only, never stores it, never logs", () => {
    const files = walk(r.out).filter((p) => p.endsWith(".js"));
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      if (!/core\/session\.js$/.test(f)) assert.ok(!/cookies\.get\(|cookies\.getAll\(|"li_at"|"li_a"/.test(text), `${f} reads LinkedIn cookies`);
      assert.ok(!/console\.(log|info|debug)\(/.test(text) || /offscreen\.js$|auto-controller\.js$|content\//.test(f), `${f} logs`);
      // the session values go to connectLinkedIn and nowhere else: never into storage
      assert.ok(!/storage\.(local|session|sync)\.set\([^)]*(accessToken|premiumToken|li_at)/.test(text), `${f} stores the session`);
    }
    const session = readFileSync(join(r.out, "core/session.js"), "utf8");
    assert.ok(!/chrome\.storage|fetch\(|console\./.test(session), "session.js only reads and hands over");
    const sends = files.filter((f) => /connectLinkedIn\(/.test(readFileSync(f, "utf8")) && !/tools-api\.js$/.test(f)).map((f) => f.split("/").pop()).sort();
    assert.deepEqual(sends, ["linkedin-controller.js", "tools-view.js"], "the session is sent from the Connect click and the person's own auto-reconnect only");
  });
  it("the LinkedIn tools never click, type, scroll or script a page", () => {
    for (const f of ["tools-view.js", "linkedin-controller.js", "sidepanel.js", "core/linkedin.js", "core/tools-state.js"]) {
      const text = readFileSync(join(r.out, f), "utf8");
      assert.ok(!/executeScript|chrome\.scripting|tabs\.sendMessage|\.click\(\)|scrollTo|scrollBy|dispatchEvent|debugger/.test(text), `${f} acts on a page`);
    }
  });
  it("runs content scripts on Google Meet and nowhere else, at document start, one in the page's world and one isolated", () => {
    assert.equal(manifest.content_scripts.length, 2);
    for (const c of manifest.content_scripts) {
      assert.deepEqual(c.matches, ["https://meet.google.com/*"]);
      assert.equal(c.run_at, "document_start");
      assert.equal(c.all_frames, false);
      assert.notEqual(c.match_about_blank, true);
    }
    const [bridge, main] = manifest.content_scripts;
    assert.deepEqual(bridge.js, ["content/meet-bridge.js"]);
    assert.equal(bridge.world, undefined, "the bridge and the banner stay in the extension's isolated world");
    assert.deepEqual(main.js, ["content/meet-main.js"]);
    assert.equal(main.world, "MAIN");
    assert.ok(Number(manifest.minimum_chrome_version) >= 111, "world: MAIN needs Chrome 111");
  });
  it("the content scripts are single classic scripts: nothing imported, nothing leaks into the page's global scope", () => {
    for (const f of ["content/meet-bridge.js", "content/meet-main.js"]) {
      const text = readFileSync(join(r.out, f), "utf8");
      assert.ok(!/^\s*(import|export)\s/m.test(text), `${f} still has an import or export`);
      assert.ok(text.startsWith("(() => {") && text.trimEnd().endsWith("})();"), `${f} is not wrapped`);
      new vm.Script(text, { filename: f }); // parses as a classic script
    }
  });
  it("the content scripts do not read the page: no text, chat, captions, names, cookies, storage or network", () => {
    for (const f of ["content/meet-bridge.js", "content/meet-main.js"]) {
      const text = readFileSync(join(r.out, f), "utf8");
      assert.ok(!/innerText|document\.body|document\.title|getElementsBy|document\.querySelector|document\.getElementById|\.cookie|localStorage|sessionStorage|indexedDB|\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|aria-label|\.value\b/.test(text), `${f} reads the page or talks to the network`);
      assert.ok(!/chrome\.scripting|executeScript|chrome\.cookies|chrome\.storage|chrome\.tabs/.test(text), `${f} uses an extension API it does not need`);
    }
    // the page script has no extension API at all (it runs in the page's world)
    assert.ok(!/\bchrome\./.test(readFileSync(join(r.out, "content/meet-main.js"), "utf8")));
  });
  it("states its single purpose in the description", () => {
    assert.equal(manifest.description, "Plutomis in your browser: meeting notes for booked calls, and LinkedIn and task tools when your workspace turns them on.");
    assert.equal(manifest.description, DESCRIPTION);
    assert.ok(manifest.description.length <= 132, "Chrome Web Store limit for the description");
  });
  it("is Manifest V3 with a module service worker, a popup and strict CSP", () => {
    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.background.service_worker, "background.js");
    assert.equal(manifest.action.default_popup, "popup.html");
    assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'self'");
  });
  it("loads no remote code: no external script, eval, new Function, remote import or inline handler", () => {
    for (const f of walk(r.out).filter((p) => /\.(js|html)$/.test(p))) {
      const text = readFileSync(f, "utf8");
      assert.ok(!/<script[^>]+src=["']https?:/i.test(text), `${f} loads a remote script`);
      assert.ok(!/\beval\s*\(|new Function\s*\(|import\s*\(\s*["']https?:|importScripts\s*\(\s*["']https?:/.test(text), `${f} runs dynamic code`);
      assert.ok(!/\son(click|load|error)=/i.test(text), `${f} has an inline handler`);
      assert.ok(!/<script(?![^>]*src=)[^>]*>\s*\S/i.test(text), `${f} has an inline script`);
    }
  });
  it("injects nothing into other pages: no scripting API, and only the auto controller messages a tab (the Meet page it was told about)", () => {
    for (const f of walk(r.out).filter((p) => p.endsWith(".js"))) {
      const text = readFileSync(f, "utf8");
      assert.ok(!/chrome\.scripting|executeScript|document\.cookie|localStorage|webRequest/.test(text), `${f} touches pages or cookies`);
      if (!/auto-controller\.js$/.test(f)) assert.ok(!/chrome\.tabs\.sendMessage/.test(text), `${f} messages a tab`);
    }
  });
  it("automatic recording starts in one place, behind the decision table, with the banner required", () => {
    const ctl = readFileSync(join(r.out, "auto-controller.js"), "utf8");
    assert.equal((ctl.match(/engine\.start\(/g) ?? []).length, 1);
    assert.match(ctl, /decideAutoStart\(/);
    assert.match(ctl, /recordMode: "auto"/);
    assert.match(ctl, /banner_failed/);
    const bg = readFileSync(join(r.out, "background.js"), "utf8");
    assert.ok(!/engine\.start\(|tabs\.onUpdated|tabs\.onActivated|webNavigation/.test(bg));
  });
  it("only background.js starts the recorder, and only because the popup asked: no tab or navigation listener starts a capture", () => {
    const bg = readFileSync(join(r.out, "background.js"), "utf8");
    assert.ok(!/tabs\.on(Updated|Activated|Created)|webNavigation|tabCapture\.capture\(|getMediaStreamId/.test(bg));
    const popup = readFileSync(join(r.out, "popup.js"), "utf8");
    assert.equal((popup.match(/getMediaStreamId/g) ?? []).length, 1, "the stream id is requested in exactly one place, behind the Record click");
    assert.match(popup, /getElementById\("record"\)\.addEventListener\("click", startRecording\)/);
  });
  it("bakes the API address in at build time and nowhere else", () => {
    const cfg = readFileSync(join(r.out, "config.js"), "utf8");
    assert.match(cfg, /API_ORIGIN = "https:\/\/backend\.plutomis\.com"/);
    for (const f of walk(r.out).filter((p) => p.endsWith(".js") && !p.endsWith("config.js"))) assert.ok(!/https?:\/\/[a-z0-9.-]+\.(com|io|net)/i.test(readFileSync(f, "utf8").replace(/https:\/\/\$\{|https:\/\/\$\{host/g, "").replace(/https:\/\/(www\.)?linkedin\.com/g, "")) || /format\.js$/.test(f), `${f} hard-codes an address`);
  });
  it("review and dev builds use their own address and are labelled", () => {
    for (const env of ["review", "dev"]) {
      const b = build({ env, outRoot: out });
      const m = JSON.parse(readFileSync(join(b.out, "manifest.json"), "utf8"));
      assert.deepEqual(m.host_permissions, [`${PROFILES[env].api}/*`]);
      assert.match(m.name, new RegExp(`\\(${env}\\)`));
    }
  });
  it("refuses an insecure production address and a malformed origin", () => {
    assert.throws(() => build({ env: "production", apiOrigin: "http://api.example.com", outRoot: out }), /https/);
    assert.throws(() => build({ env: "review", apiOrigin: "https://api.example.com/path", outRoot: out }), /bare origin/);
    assert.throws(() => build({ env: "review", apiOrigin: "https://*.example.com", outRoot: out }), /bare origin/);
    assert.throws(() => build({ env: "nope", outRoot: out }), /GP_ENV/);
  });
  it("every file the manifest and the pages name exists", () => {
    const names = new Set(r.files);
    for (const f of [manifest.background.service_worker, manifest.action.default_popup, ...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon), "offscreen.html", "offscreen.js", "mic.html", "mic.js", "popup.js", "popup.css", "auto-controller.js", manifest.side_panel.default_path, "sidepanel.js", "tools.css", "tools-view.js", "linkedin-controller.js", ...manifest.content_scripts.flatMap((c) => c.js)]) assert.ok(names.has(f), f);
  });
  it("the production and review builds contain no test hook at all", () => {
    for (const env of ["production", "review", "dev"]) {
      const b = build({ env, outRoot: out });
      for (const f of walk(b.out).filter((p) => /\.(js|html)$/.test(p))) {
        const text = readFileSync(f, "utf8");
        assert.ok(!/test-tone|@test-only|@prod-only|get\("tabUrl"\)|toneStream/.test(text), `${env}: ${f} has test code`);
      }
      assert.match(readFileSync(join(b.out, "popup.js"), "utf8"), /getMediaStreamId\(\{ targetTabId/);
    }
  });
  it("the test build swaps the tab capture for a tone and allows nothing extra without GP_TEST_HOSTS", () => {
    const b = build({ env: "test", outRoot: out });
    assert.match(readFileSync(join(b.out, "offscreen.js"), "utf8"), /toneStream/);
    assert.ok(!/getMediaStreamId|chromeMediaSource/.test(readFileSync(join(b.out, "popup.js"), "utf8") + readFileSync(join(b.out, "offscreen.js"), "utf8")));
    assert.deepEqual(JSON.parse(readFileSync(join(b.out, "manifest.json"), "utf8")).host_permissions, ["http://127.0.0.1:4180/*"]);
    assert.deepEqual(JSON.parse(readFileSync(join(b.out, "manifest.json"), "utf8")).content_scripts[0].matches, ["https://meet.google.com/*"]);
    const withHost = build({ env: "test", testHosts: "http://127.0.0.1:4190/*", outRoot: out });
    const m2 = JSON.parse(readFileSync(join(withHost.out, "manifest.json"), "utf8"));
    assert.deepEqual(m2.content_scripts.map((c) => c.matches), [["https://meet.google.com/*", "http://127.0.0.1:4190/*"], ["https://meet.google.com/*", "http://127.0.0.1:4190/*"]]);
    assert.throws(() => build({ env: "production", testHosts: "https://meet.google.com/*", outRoot: out }), /only for GP_ENV=test/);
  });
  it("stripBlocks keeps the right side of each marker pair", () => {
    const src = "a\n// @test-only-start\nT\n// @test-only-end\n// @prod-only-start\nP\n// @prod-only-end\nb\n";
    assert.equal(stripBlocks(src, "production"), "a\nP\nb\n");
    assert.equal(stripBlocks(src, "test"), "a\nT\nb\n");
  });
  it("the version is 0.3.0 and the production build has no test-only banner or poll shortcut", () => {
    assert.equal(manifest.version, "0.3.0");
    assert.ok(!/POLL_MINUTES = 0\.5/.test(readFileSync(join(r.out, "auto-controller.js"), "utf8")));
  });
  it("makes a valid zip with manifest.json at the top level", () => {
    const listing = execFileSync("python3", ["-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print('\\n'.join(sorted(i.filename for i in z.infolist())))", r.zipPath]).toString().trim().split("\n");
    assert.deepEqual(listing, [...r.files].sort());
    assert.ok(listing.includes("manifest.json"));
  });
  it("the same inputs always give the same zip", () => {
    const again = build({ env: "production", outRoot: out });
    assert.deepEqual(readFileSync(again.zipPath), readFileSync(r.zipPath));
  });
  it("manifestFor puts the version of package.json into the manifest", () => {
    assert.equal(manifestFor("production", "9.9.9", "https://x.example.com").version, "9.9.9");
  });
});
