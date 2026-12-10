/** Runtime configuration of meeting notes. Read from the environment on every call so tests can change it. */
import { mkdirSync, chmodSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Where audio waits between upload and transcription: a private directory, never a web root. */
export function tmpRoot(env: NodeJS.ProcessEnv = process.env): string {
    const configured = env.MEETING_NOTES_TMP_DIR?.trim();
    const dir = path.resolve(configured || path.join(os.tmpdir(), "plutomis-meeting-notes"));
    const parts = dir.split(path.sep);
    if (parts.some((p) => ["public", "dist", "static", "www", "html", "wwwroot"].includes(p.toLowerCase()))) {
        throw new Error("MEETING_NOTES_TMP_DIR must not be inside a web root");
    }
    return dir;
}

/** Creates the directory (mode 0700) on first use and makes sure it is not group or world accessible. */
export function ensureTmpRoot(env: NodeJS.ProcessEnv = process.env): string {
    const dir = tmpRoot(env);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
        if ((statSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700);
    } catch {
        /* a read-only mount: nothing to tighten */
    }
    return dir;
}

export const providerKeys = (env: NodeJS.ProcessEnv = process.env) => ({ groq: env.GROQ_API_KEY?.trim() || "", openai: env.OPENAI_API_KEY?.trim() || "" });
export const ffmpegPath = (env: NodeJS.ProcessEnv = process.env) => env.MEETING_NOTES_FFMPEG?.trim() || "";
/** Manual upload size cap: 24 MB without ffmpeg (one provider request), 300 MB with it (the server splits the file). */
export function maxUploadBytes(env: NodeJS.ProcessEnv = process.env): number {
    const fromEnv = Number(env.MEETING_NOTES_MAX_UPLOAD_MB);
    if (Number.isFinite(fromEnv) && fromEnv > 0) return Math.floor(fromEnv * 1024 * 1024);
    return ffmpegPath(env) ? 300 * 1024 * 1024 : 24 * 1024 * 1024;
}

/** The provider's per-request ceiling (25 MB hosted; we stay at 24). Overridable only so tests can exercise the split path with small files. */
export function providerMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
    const v = Number(env.MEETING_NOTES_PROVIDER_MAX_BYTES);
    return Number.isFinite(v) && v >= 1024 ? Math.floor(v) : 24 * 1024 * 1024;
}
export function segmentSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const v = Number(env.MEETING_NOTES_SEGMENT_SECONDS);
    return Number.isFinite(v) && v >= 1 ? Math.floor(v) : 600;
}

/** Minutes before a booking starts and after it ends during which it may be recorded (MEETING_NOTES_WINDOW_BEFORE_MIN / _AFTER_MIN). */
export function recordWindowMinutes(env: NodeJS.ProcessEnv = process.env): { before: number; after: number } {
    const n = (v: string | undefined, d: number) => (Number.isFinite(Number(v)) && v !== undefined && v !== "" && Number(v) >= 0 && Number(v) <= 24 * 60 ? Math.floor(Number(v)) : d);
    return { before: n(env.MEETING_NOTES_WINDOW_BEFORE_MIN, 15), after: n(env.MEETING_NOTES_WINDOW_AFTER_MIN, 60) };
}
