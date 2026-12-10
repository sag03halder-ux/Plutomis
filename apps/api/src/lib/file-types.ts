/**
 * What the Files service accepts. The allow-list is by type, and the type is decided from the bytes and the file
 * extension together, never from the browser's Content-Type alone: a ".pdf" whose bytes are not a PDF is refused, and so
 * is anything outside the list (executables, archives, scripts, HTML and SVG, which could run in a browser).
 */

export type FileKind = "pdf" | "image" | "text" | "office" | "other";

export type AllowedType = {
    mime: string;
    exts: string[];
    kind: FileKind;
    /** How the bytes must start, when the format has a signature. */
    magic?: (b: Buffer) => boolean;
    /** true = plain text, so it must not contain NUL bytes */
    text?: boolean;
};

const startsWith = (b: Buffer, sig: number[] | string) => {
    const bytes = typeof sig === "string" ? [...Buffer.from(sig, "latin1")] : sig;
    return b.length >= bytes.length && bytes.every((v, i) => b[i] === v);
};
const isZip = (b: Buffer) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]);
const isOle = (b: Buffer) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

export const ALLOWED_TYPES: AllowedType[] = [
    { mime: "application/pdf", exts: ["pdf"], kind: "pdf", magic: (b) => startsWith(b.subarray(0, 1024), "%PDF-") || b.subarray(0, 1024).includes("%PDF-") },
    { mime: "text/plain", exts: ["txt", "log"], kind: "text", text: true },
    { mime: "text/markdown", exts: ["md", "markdown"], kind: "text", text: true },
    { mime: "text/csv", exts: ["csv"], kind: "text", text: true },
    { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", exts: ["docx"], kind: "office", magic: isZip },
    { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", exts: ["xlsx"], kind: "office", magic: isZip },
    { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", exts: ["pptx"], kind: "office", magic: isZip },
    { mime: "application/msword", exts: ["doc"], kind: "office", magic: isOle },
    { mime: "application/vnd.ms-excel", exts: ["xls"], kind: "office", magic: isOle },
    { mime: "application/vnd.ms-powerpoint", exts: ["ppt"], kind: "office", magic: isOle },
    { mime: "image/png", exts: ["png"], kind: "image", magic: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
    { mime: "image/jpeg", exts: ["jpg", "jpeg"], kind: "image", magic: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
    { mime: "image/gif", exts: ["gif"], kind: "image", magic: (b) => startsWith(b, "GIF87a") || startsWith(b, "GIF89a") },
    { mime: "image/webp", exts: ["webp"], kind: "image", magic: (b) => startsWith(b, "RIFF") && b.subarray(8, 12).toString("latin1") === "WEBP" },
];

export function extensionOf(name: string): string {
    const m = /\.([A-Za-z0-9]{1,10})$/.exec(name.trim());
    return m ? m[1]!.toLowerCase() : "";
}

export type TypeCheck = { ok: true; mime: string; kind: FileKind } | { ok: false; reason: "unsupported_type" | "content_mismatch" | "empty" };

/** Decides the stored mime type, or why the file is refused. */
export function detectFileType(name: string, bytes: Buffer): TypeCheck {
    if (bytes.length === 0) return { ok: false, reason: "empty" };
    const ext = extensionOf(name);
    const byExt = ALLOWED_TYPES.find((t) => t.exts.includes(ext));
    if (!byExt) return { ok: false, reason: "unsupported_type" };
    if (byExt.magic && !byExt.magic(bytes)) return { ok: false, reason: "content_mismatch" };
    if (byExt.text && bytes.subarray(0, 8192).includes(0)) return { ok: false, reason: "content_mismatch" };
    return { ok: true, mime: byExt.mime, kind: byExt.kind };
}

/** A name that is safe to show and to put in a Content-Disposition header. */
export function cleanFileName(raw: string): string {
    // eslint-disable-next-line no-control-regex
    const base = String(raw ?? "").split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"]/g, "").replace(/\s+/g, " ").trim();
    const name = base.replace(/^\.+/, "");
    return (name || "file").slice(-200);
}

export const ALLOWED_EXTENSIONS = ALLOWED_TYPES.flatMap((t) => t.exts);
