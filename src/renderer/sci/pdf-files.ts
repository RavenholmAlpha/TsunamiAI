/**
 * What the pages of some papers need beside the paper itself: decoders for
 * scanned pages, character tables, and fonts such as Symbol.
 */
const files = import.meta.glob<string>(
  [
    "../../../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm",
    "../../../node_modules/pdfjs-dist/cmaps/*.bcmap",
    "../../../node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}",
  ],
  { query: "?url&no-inline", import: "default", eager: true },
);

const urls = new Map(
  Object.entries(files).map(([file, url]) => [file.split("/").pop(), url]),
);

/** pdf.js asks for these files by their names. */
export class PdfFiles {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = urls.get(filename);
    if (!url) throw new Error(`There is no file ${filename} for PDF pages.`);
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  }
}
