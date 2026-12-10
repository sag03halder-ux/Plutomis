/**
 * POST /api/v1/me/voice/transcribe: speech to text for the mobile app's voice input (hold the blobatar to talk, then review the text before it is sent).
 *
 * Multipart, ONE audio file (m4a, mp4, webm, wav or mp3), at most 10 MB, 20 a minute per person, signed in and a member of the workspace (x-workspace-id).
 * Reuses the hosted Whisper transcriber of the meeting notes (services/meeting-notes/transcribe.ts: Groq first, OpenAI as the fallback).
 * The audio lives in memory for the length of the request and is never written anywhere; the text is returned and never logged.
 * 200 { success: true, data: { text, language, duration_s } }. 400 no or unsupported file, 413 too large, 503 { error.code: "transcription_unavailable" } when no key is configured.
 */
import { requestIp } from "../../lib/geo.js";
import { createHash } from "node:crypto";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { createWhisperTranscriber, TranscribeError } from "../../services/meeting-notes/transcribe.js";

export const VOICE_MAX_BYTES = 10 * 1024 * 1024;
const EXT_MIME: Record<string, string> = { m4a: "audio/mp4", mp4: "audio/mp4", webm: "audio/webm", wav: "audio/wav", mp3: "audio/mpeg" };
const MIME_EXT: Record<string, string> = { "audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a", "video/mp4": "mp4", "audio/webm": "webm", "video/webm": "webm", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/mpeg": "mp3", "audio/mp3": "mp3" };

/** The extension to tell Whisper about, from the file name or else the MIME type. null = not one of the five. */
export function audioExtension(filename: string, mimetype: string): string | null {
    const ext = /\.([A-Za-z0-9]{2,5})$/.exec(filename || "")?.[1]?.toLowerCase();
    if (ext && EXT_MIME[ext]) return ext;
    return MIME_EXT[String(mimetype || "").split(";")[0]!.trim().toLowerCase()] ?? null;
}

const hashKey = (v: unknown) => createHash("sha256").update(String(v ?? "")).digest("hex").slice(0, 24);
const err = (reply: any, status: number, code: string, message: string) => reply.code(status).send({ success: false, error: { code, message } });

export default async function meVoiceRoutes(fastify: any) {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.post(
        "/api/v1/me/voice/transcribe",
        { config: { rateLimit: { max: 20, timeWindow: 60 * 1000, keyGenerator: (req: any) => `voice:${hashKey(req.auth?.userId ?? req.headers.authorization ?? req.headers.cookie ?? requestIp(req))}` } } },
        async (request: any, reply: any) => {
            if (!request.isMultipart?.()) return err(reply, 400, "multipart_required", "Send the recording as multipart/form-data with one audio file");
            let part: any;
            try {
                part = await request.file({ limits: { fileSize: VOICE_MAX_BYTES, files: 1, fields: 5 } });
            } catch (e: any) {
                if (e?.code === "FST_REQ_FILE_TOO_LARGE") return err(reply, 413, "file_too_large", "This recording is too large");
                return err(reply, 400, "invalid_upload", "Could not read the upload");
            }
            if (!part) return err(reply, 400, "no_file", "No audio file was sent");
            const ext = audioExtension(part.filename, part.mimetype);
            if (!ext) {
                part.file?.resume?.();
                return err(reply, 400, "unsupported_type", "Send an m4a, mp4, webm, wav or mp3 recording");
            }
            let bytes: Buffer;
            try {
                bytes = await part.toBuffer();
            } catch (e: any) {
                if (e?.code === "FST_REQ_FILE_TOO_LARGE") return err(reply, 413, "file_too_large", "This recording is too large");
                return err(reply, 400, "invalid_upload", "Could not read the upload");
            }
            if (part.file?.truncated || bytes.length > VOICE_MAX_BYTES) return err(reply, 413, "file_too_large", "This recording is too large");
            if (bytes.length === 0) return err(reply, 400, "empty_file", "The recording is empty");
            try {
                const out = await createWhisperTranscriber()({ bytes, filename: `voice.${ext}`, mime: EXT_MIME[ext]! });
                const text = out.segments.map((s) => s.text.trim()).filter(Boolean).join(" ").trim();
                reply.header("Cache-Control", "no-store");
                return reply.send({ success: true, data: { text, language: out.language, duration_s: out.duration_s } });
            } catch (e: any) {
                // the text and the audio are never logged: only the failure code
                request.log?.warn?.({ code: e instanceof TranscribeError ? e.code : "unknown" }, "[VOICE] transcription failed");
                if (e instanceof TranscribeError && e.code === "no_provider") return err(reply, 503, "transcription_unavailable", "Voice input is not set up on this server");
                if (e instanceof TranscribeError && e.code === "too_large") return err(reply, 413, "file_too_large", "This recording is too large");
                return err(reply, 503, "transcription_failed", "Could not transcribe this recording. Try again");
            }
        },
    );
}
