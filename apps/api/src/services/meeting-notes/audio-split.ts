/** Splits an audio or video file into small opus parts with ffmpeg (optional: only when MEETING_NOTES_FFMPEG names the binary). */
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { ffmpegPath, segmentSeconds } from "./config.js";

const run = promisify(execFile);

export const canSplit = () => !!ffmpegPath();

/** Writes `part-000.ogg`, `part-001.ogg` ... into `outDir` (16 kHz mono opus, about 24 kbps: ten minutes is roughly 1.8 MB; the part length is MEETING_NOTES_SEGMENT_SECONDS, default 600). Returns the files in order. */
export async function splitAudio(input: string, outDir: string): Promise<string[]> {
    const bin = ffmpegPath();
    if (!bin) throw new Error("ffmpeg is not configured");
    await fs.mkdir(outDir, { recursive: true, mode: 0o700 });
    await run(bin, ["-v", "error", "-nostdin", "-i", input, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "24k", "-f", "segment", "-segment_time", String(segmentSeconds()), "-reset_timestamps", "1", path.join(outDir, "part-%03d.ogg")], { timeout: 10 * 60_000, maxBuffer: 1024 * 1024 });
    return (await fs.readdir(outDir)).filter((f) => f.startsWith("part-") && f.endsWith(".ogg")).sort().map((f) => path.join(outDir, f));
}
