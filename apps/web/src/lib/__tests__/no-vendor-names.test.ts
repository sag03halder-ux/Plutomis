import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The everyday app (campaigns, inbox, CRM, lead lists, posts, meeting notes, booking, toasts, errors, empty states) talks about
 * "LinkedIn", "your email" and "file storage", not about the companies behind them. Naming the provider is right only where an
 * installer sets it up or checks it, or where a data disclosure has to name who receives the data. Those files are listed below.
 */
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Provider and vendor names that must not appear in text people read. Case-sensitive proper names, as they would be written in a sentence. */
const PROVIDERS = [
  "Unipile", "Groq", "OpenAI", "Deepgram", "AssemblyAI", "Whisper", "Apify", "TwitterAPI", "Zernio", "DataForSEO", "Blitz",
  "NVIDIA", "MiniMax", "Anthropic", "Cloudflare", "Vectorize", "Mailgun", "Resend", "Twilio", "Stripe", "Razorpay", "PostHog",
  "Sentry", "Appwrite", "Loki", "Grafana", "Publora", "Vexa",
];

/** Files and folders (relative to src) where a provider may be named: setup, configuration and data disclosures. */
const ALLOWED = [
  "components/settings/MeetingNotesSettings.tsx", // the notice that says where meeting audio goes
  "components/setup-kit/", // installer-facing setup steps
];

const IDENT = "A-Za-z0-9_$";
const RX = new RegExp(`(?<![${IDENT}])(${PROVIDERS.join("|")})(?![${IDENT}])`);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === "__tests__" || name === "__fixtures__" || name === "node_modules") continue;
      walk(full, out);
    } else if (/\.(tsx?|jsx?)$/.test(name) && !/\.(test|spec)\./.test(name) && !name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

/** The lines that carry code or text, with comments and import lines removed (a comment is not shown to anyone). */
export function visibleLines(source: string): { n: number; text: string }[] {
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ""));
  return noBlock
    .split("\n")
    .map((line, i) => ({ n: i + 1, text: line.replace(/(^|\s)\/\/.*$/, "") }))
    .filter((l) => !/^\s*import\s/.test(l.text) && !/^\s*}?\s*from\s+["']/.test(l.text));
}

describe("the everyday app does not name providers", () => {
  it("the scanner finds a provider name in text, and ignores identifiers and comments", () => {
    expect(RX.test("<p>Sent through Unipile</p>")).toBe(true);
    expect(RX.test("toast.error(`Groq failed`)")).toBe(true);
    expect(RX.test("const unipileAccountId = a.unipileAccountId")).toBe(false);
    expect(RX.test("<UnipileCallbackPage />")).toBe(false);
    expect(visibleLines("// Unipile\n/* Groq */\nconst a = 1;").some((l) => RX.test(l.text))).toBe(false);
  });

  it("no screen text, label, toast or error outside the setup and disclosure files names a provider", () => {
    const hits: string[] = [];
    for (const file of walk(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join("/");
      if (ALLOWED.some((a) => (a.endsWith("/") ? rel.startsWith(a) : rel === a))) continue;
      for (const l of visibleLines(readFileSync(file, "utf8"))) {
        const m = RX.exec(l.text);
        if (m) hits.push(`${rel}:${l.n} names ${m[1]}: ${l.text.trim().slice(0, 100)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("the meeting-notes notice takes the transcription service from the server, so it names what the installation uses", () => {
    const src = readFileSync(path.join(SRC, "components/settings/MeetingNotesSettings.tsx"), "utf8");
    expect(src).toContain("data.audio_service");
  });
});
