/**
 * Memory must never hold secrets or personal data the person did not write themselves.
 *
 * findSecret(): credentials and payment numbers. Memory is shown to teammates and read into prompts, so a pasted
 * API key or card number is refused at every write path (agent proposal, confirm, Memory page).
 * personalDataIn(): emails, phone numbers and LinkedIn profile URLs. An agent-proposed memory may only contain
 * these when they appear in the person's own words (the quote the proposal must carry).
 */

const SECRET_PATTERNS: { label: string; re: RegExp }[] = [
    { label: "a private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/i },
    { label: "an AWS access key", re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
    { label: "an API key", re: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
    { label: "a GitHub token", re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/ },
    { label: "a Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
    { label: "a Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { label: "a login token", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
    { label: "a bearer token", re: /\bbearer\s+[A-Za-z0-9._~+/-]{20,}/i },
    { label: "a password", re: /\b(password|passwd|passphrase|pwd|secret|api[ _-]?key|access[ _-]?token|auth[ _-]?token|private[ _-]?key)\b\s*(?:is|are|was|=|:)\s*["'`]?[^\s"'`]{6,}/i },
    { label: "a connection string with a password", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@[^\s/]+/i },
];

function luhn(digits: string): boolean {
    let sum = 0;
    let alt = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let n = digits.charCodeAt(i) - 48;
        if (alt) {
            n *= 2;
            if (n > 9) n -= 9;
        }
        sum += n;
        alt = !alt;
    }
    return sum % 10 === 0;
}

/** The kind of secret found in the text, or null. */
export function findSecret(text: string): string | null {
    const t = String(text ?? "");
    for (const p of SECRET_PATTERNS) if (p.re.test(t)) return p.label;
    for (const m of t.matchAll(/(?<![\d-])(?:\d[ -]?){13,19}(?![\d-])/g)) {
        const digits = m[0].replace(/[ -]/g, "");
        if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return "a card number";
    }
    return null;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const PHONE = /(?<![\w])\+?\d[\d ().-]{7,}\d(?![\w])/g;
const LINKEDIN = /linkedin\.com\/(?:in|pub|company)\/[A-Za-z0-9%_.-]+/gi;

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
const digitsOf = (s: string) => s.replace(/\D/g, "");

/** Emails, phone numbers and profile URLs in `text` that do not appear in `own` (the person's own words). */
export function personalDataNotIn(text: string, own: string): string[] {
    const ownNorm = norm(own);
    const ownDigits = digitsOf(own);
    const found: string[] = [];
    for (const m of String(text ?? "").matchAll(EMAIL)) if (!ownNorm.includes(norm(m[0]))) found.push(m[0]);
    for (const m of String(text ?? "").matchAll(LINKEDIN)) if (!ownNorm.includes(norm(m[0]))) found.push(m[0]);
    // dates (2026-11-05, 5.11.2026) have the shape of a phone number but are not one
    const withoutDates = String(text ?? "").replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ").replace(/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/g, " ");
    for (const m of withoutDates.matchAll(PHONE)) {
        const d = digitsOf(m[0]);
        if (d.length >= 8 && !ownDigits.includes(d)) found.push(m[0]);
    }
    return found;
}
