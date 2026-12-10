/**
 * IMAP side of the email inbox: turns a mailparser result into a NormalizedEmail (shared with the existing reply poller), and reads the
 * inbox and the sent folder of an account on demand (manual sync). The network code here could not be run against a real mailbox in
 * this environment; everything above it is tested through the `imapFetch` provider fake.
 */
import Imap from "imap";
import { simpleParser } from "mailparser";
import { revealSecret, smtpPassContext } from "../../../../lib/secret-box.js";
import { parseAddressList } from "../../../../lib/email-inbox.js";
import type { FetchOptions, NormalizedEmail } from "../types.js";

const addrs = (v: any) => parseAddressList((Array.isArray(v) ? v : [v]).flatMap((o) => o?.value ?? []).map((a: any) => ({ address: a?.address, name: a?.name })));

export function normalizeParsedMail(parsed: any, folder: "inbox" | "sent" | "other" = "inbox"): NormalizedEmail {
    const date = parsed?.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : new Date();
    const from = addrs(parsed?.from)[0] ?? null;
    return {
        source: "imap",
        messageId: parsed?.messageId ?? null,
        inReplyTo: Array.isArray(parsed?.inReplyTo) ? parsed.inReplyTo[0] : parsed?.inReplyTo ?? null,
        references: parsed?.references ?? null,
        from,
        to: addrs(parsed?.to),
        cc: addrs(parsed?.cc),
        bcc: addrs(parsed?.bcc),
        subject: parsed?.subject ?? null,
        text: typeof parsed?.text === "string" ? parsed.text : null,
        html: typeof parsed?.html === "string" ? parsed.html : null,
        date,
        folder,
        attachments: (Array.isArray(parsed?.attachments) ? parsed.attachments : []).map((a: any) => ({
            name: String(a?.filename ?? "attachment").slice(0, 255),
            mime: a?.contentType ?? null,
            size: Number(a?.size ?? a?.content?.length ?? 0) || 0,
            contentId: a?.cid ?? null,
            inline: a?.contentDisposition === "inline" || !!a?.related,
            content: Buffer.isBuffer(a?.content) ? a.content : null,
        })),
    };
}

function imapConfig(account: any) {
    return {
        user: account.smtp_user || "",
        password: revealSecret(account.smtp_pass_encrypted, { context: smtpPassContext(account.id) }) || "",
        host: account.imap_host,
        port: account.imap_port || 993,
        tls: account.imap_secure ?? true,
        tlsOptions: { rejectUnauthorized: false },
        connTimeout: 30000,
        authTimeout: 30000,
    };
}

function findSentBox(boxes: any, prefix = ""): string | null {
    for (const [name, box] of Object.entries<any>(boxes ?? {})) {
        const full = `${prefix}${name}`;
        const attribs: string[] = (box?.attribs ?? []).map((a: string) => String(a).toLowerCase());
        if (attribs.includes("\\sent")) return full;
        if (/^(inbox\.)?sent( items| mail| messages)?$/i.test(full) || /^\[gmail\]\/sent mail$/i.test(full)) return full;
        const child = box?.children ? findSentBox(box.children, `${full}${box.delimiter ?? "/"}`) : null;
        if (child) return child;
    }
    return null;
}

function readBox(imap: any, boxName: string, since: Date, limit: number): Promise<any[]> {
    return new Promise((resolve, reject) => {
        imap.openBox(boxName, true, (err: any) => {
            if (err) return reject(err);
            imap.search(["ALL", ["SINCE", since]], (serr: any, uids: number[]) => {
                if (serr) return reject(serr);
                const pick = (uids ?? []).slice(-limit);
                if (pick.length === 0) return resolve([]);
                const pending: Promise<any>[] = [];
                const f = imap.fetch(pick, { bodies: "", struct: false });
                f.on("message", (msg: any) => {
                    pending.push(new Promise((res) => {
                        msg.on("body", (stream: any) => {
                            const chunks: Buffer[] = [];
                            stream.on("data", (c: Buffer) => chunks.push(c));
                            stream.on("end", () => simpleParser(Buffer.concat(chunks)).then(res, () => res(null)));
                        });
                    }));
                });
                f.once("error", reject);
                f.once("end", () => Promise.all(pending).then((all) => resolve(all.filter(Boolean)), reject));
            });
        });
    });
}

export async function imapFetch(account: any, opts: FetchOptions): Promise<NormalizedEmail[]> {
    if (!account?.imap_host) return [];
    const imap: any = new Imap(imapConfig(account));
    await new Promise<void>((resolve, reject) => {
        imap.once("ready", () => resolve());
        imap.once("error", reject);
        imap.connect();
    });
    try {
        const out: NormalizedEmail[] = [];
        for (const m of await readBox(imap, "INBOX", opts.since, opts.limit)) out.push(normalizeParsedMail(m, "inbox"));
        const boxes: any = await new Promise((resolve, reject) => imap.getBoxes((e: any, b: any) => (e ? reject(e) : resolve(b))));
        const sent = findSentBox(boxes);
        if (sent) for (const m of await readBox(imap, sent, opts.since, opts.limit)) out.push(normalizeParsedMail(m, "sent"));
        return out;
    } finally {
        try {
            imap.end();
        } catch {
            /* closing is best effort */
        }
    }
}
