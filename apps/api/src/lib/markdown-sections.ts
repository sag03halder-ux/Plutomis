/** Pure markdown passage splitter shared by bot retrieval and the doc chunk table (migration 66). */

/** Splits markdown into passages of at most `max` characters, each with its heading path ("Pricing > Plans"). */
export function splitMarkdownSections(markdown: string, max = 1200): { path: string; text: string }[] {
    const out: { path: string; text: string }[] = [];
    const stack: string[] = [];
    let buf: string[] = [];
    const flush = () => {
        const body = buf.join("\n").trim();
        buf = [];
        if (!body) return;
        const path = stack.filter(Boolean).join(" > ");
        if (body.length <= max) return void out.push({ path, text: body });
        let piece = "";
        for (const para of body.split(/\n{2,}/)) {
            if (piece && piece.length + para.length + 2 > max) {
                out.push({ path, text: piece.trim() });
                piece = "";
            }
            piece += (piece ? "\n\n" : "") + para;
            while (piece.length > max) {
                out.push({ path, text: piece.slice(0, max).trim() });
                piece = piece.slice(max);
            }
        }
        if (piece.trim()) out.push({ path, text: piece.trim() });
    };
    for (const line of String(markdown ?? "").split("\n")) {
        const h = /^(#{1,6})\s+(.*)$/.exec(line);
        if (h) {
            flush();
            const level = h[1]!.length;
            stack.length = level - 1;
            stack[level - 1] = h[2]!.trim();
        } else buf.push(line);
    }
    flush();
    return out;
}
