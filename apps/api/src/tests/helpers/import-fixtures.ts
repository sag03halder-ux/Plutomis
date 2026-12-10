/**
 * Generated import fixtures: a PDF and a DOCX built from scratch (no binary files in the repo, no dependency).
 * The PDF uses Helvetica with real sizes and positions so heading, bullet and column detection can be tested.
 */
import zlib from "node:zlib";

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

export type PdfFixtureLine = { text: string; size?: number; x?: number; y: number };
export type PdfFixturePage = { lines: PdfFixtureLine[] };

const pdfEscape = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

/** A cell separated by "\t" is placed in its own column (x + 170 pt per column). */
export function makePdf(pages: PdfFixturePage[]): Buffer {
    const objs: string[] = [];
    const add = (body: string) => { objs.push(body); return objs.length; };
    const catalog = add("");
    const pagesObj = add("");
    const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    const pageIds: number[] = [];
    for (const page of pages) {
        let stream = "";
        for (const l of page.lines) {
            const size = l.size ?? 11;
            const cells = l.text.split("\t");
            cells.forEach((cell, i) => {
                stream += `BT /F1 ${size} Tf ${(l.x ?? 56) + i * 170} ${l.y} Td (${pdfEscape(cell)}) Tj ET\n`;
            });
        }
        const content = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
        pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Contents ${content} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    objs.forEach((body, i) => { offsets.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
    const xref = Buffer.byteLength(out);
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
}

/** An SOP shaped fixture: a title, two sections, bullets, a numbered list and a three column table, over two pages. */
export function sopPdf(): Buffer {
    return makePdf([
        {
            lines: [
                { text: "Sales Playbook", size: 24, y: 720 },
                { text: "How our team talks to new leads.", y: 690 },
                { text: "Qualifying a lead", size: 16, y: 650 },
                { text: "Ask three questions before you offer a meeting:", y: 626 },
                { text: "- What problem are you trying to solve?", y: 608 },
                { text: "- Who else is involved in the decision?", y: 592 },
                { text: "- When do you want it solved?", y: 576 },
                { text: "Pricing", size: 16, y: 530 },
                { text: "Plan\tSeats\tMonthly price", y: 506 },
                { text: "Starter\t5\t49 EUR", y: 490 },
                { text: "Team\t20\t149 EUR", y: 474 },
                { text: "Page 1", size: 9, y: 30 },
            ],
        },
        {
            lines: [
                { text: "Closing steps", size: 16, y: 720 },
                { text: "1. Send the recap within one hour.", y: 696 },
                { text: "2. Share the booking link for the next call.", y: 680 },
                { text: "Never promise a discount without approval.", y: 640 },
                { text: "Page 2", size: 9, y: 30 },
            ],
        },
    ]);
}

/** A PDF with pages but no text: what a scan looks like to a text extractor. */
export function scanPdf(): Buffer {
    return makePdf([{ lines: [] }, { lines: [] }]);
}

// ---------------------------------------------------------------------------
// ZIP / DOCX
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
})();
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** Writes a ZIP (deflate). Used for DOCX fixtures and a zip bomb fixture. */
export function makeZip(files: Record<string, string | Buffer>, opts: { store?: boolean } = {}): Buffer {
    const chunks: Buffer[] = [];
    const central: Buffer[] = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
        const comp = opts.store ? data : zlib.deflateRawSync(data);
        const nameBuf = Buffer.from(name, "utf8");
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(opts.store ? 0 : 8, 8);
        local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
        chunks.push(local, nameBuf, comp);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(opts.store ? 0 : 8, 10);
        cd.writeUInt32LE(crc32(data), 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(offset, 42);
        central.push(cd, nameBuf);
        offset += 30 + nameBuf.length + comp.length;
    }
    const cdBuf = Buffer.concat(central);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(offset, 16);
    return Buffer.concat([...chunks, cdBuf, eocd]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const para = (text: string, style?: string, num?: boolean, bold = false) =>
    `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${num ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : ""}</w:pPr><w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
const cell = (t: string) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${para(t)}</w:tc>`;
const table = (rows: string[][]) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>${rows.map((r) => `<w:tr>${r.map(cell).join("")}</w:tr>`).join("")}</w:tbl>`;

export function docxFrom(bodyXml: string, extra: { rels?: string; files?: Record<string, string | Buffer> } = {}): Buffer {
    return makeZip({
        ...(extra.files ?? {}),
        "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`,
        "_rels/.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
        "word/_rels/document.xml.rels": `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>${extra.rels ?? ""}</Relationships>`,
        "word/styles.xml": `<?xml version="1.0" encoding="UTF-8"?><w:styles ${W}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>`,
        "word/numbering.xml": `<?xml version="1.0" encoding="UTF-8"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="-"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
        "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${bodyXml}</w:body></w:document>`,
    });
}

export function sopDocx(): Buffer {
    return docxFrom([
        para("Onboarding SOP", "Heading1"),
        para("What happens after a meeting is booked."),
        para("Before the call", "Heading2"),
        para("Read the lead profile", undefined, true),
        para("Check the last message", undefined, true),
        para("Pricing", "Heading2"),
        table([["Plan", "Price"], ["Starter", "49 EUR"], ["Team", "149 EUR"]]),
        para("Never share internal margins.", undefined, false, true),
    ].join(""));
}
