declare module "pdf-parse" {
  type PdfParseResult = { text?: string; numpages?: number; info?: unknown };
  type PdfParseFn = (buffer: Buffer) => Promise<PdfParseResult>;
  const pdfParse: PdfParseFn;
  export default pdfParse;
}
