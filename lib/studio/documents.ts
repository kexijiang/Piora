import { extname } from "node:path";
import sax from "sax";
import { parts } from "./office.ts";
import { excelText } from "./workbook.ts";
import { MAX_FILE_SIZE } from "./files.ts";
import { MAX_TEXT } from "./library.ts";
import { requireThat, str } from "./validation.ts";

function wordText(xml: string) {
  const reader = sax.parser(true);
  const out: string[] = [];
  let writing = false;
  reader.onopentag = ({ name }) => {
    if (name === "w:t") writing = true;
    if (name === "w:tab") out.push("\t");
    if (name === "w:br") out.push("\n");
  };
  reader.ontext = value => { if (writing) out.push(value); };
  reader.onclosetag = name => {
    if (name === "w:t") writing = false;
    if (name === "w:p") out.push("\n");
  };
  reader.write(xml).close();
  return out.join("").trim();
}
async function pdfText(file: Buffer) {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(file));
  try {
    requireThat(pdf.numPages <= 300, "PDF has more than 300 pages");
    const out = [];
    let length = 0;
    for (let start = 1; start <= pdf.numPages; start += 10) {
      const pages = Array.from({ length: Math.min(10, pdf.numPages - start + 1) }, (_, i) => start + i);
      const { text } = await extractText(pdf, { pages, mergePages: false });
      for (const [i, page] of text.entries()) {
        if (!page.trim()) continue;
        length += page.length;
        requireThat(length <= MAX_TEXT, "PDF exceeds the text limit");
        out.push("[" + (start + i) + "]\n" + page);
      }
    }
    requireThat(out.length, "PDF has no selectable text");
    return out.join("\n\n");
  } finally { await pdf.loadingTask.destroy(); }
}
export async function extractDocument(name: string, bytes: Buffer) {
  requireThat(bytes.length > 0 && bytes.length <= MAX_FILE_SIZE, "Select a file up to 8 MiB");
  const ext = extname(name).toLowerCase();
  let text: string;
  if (ext === ".docx") {
    const files = await parts(bytes, /^word\/document\.xml$/);
    text = wordText(files.get("word/document.xml") ?? "");
  } else if (ext === ".xlsx") {
    text = await excelText(bytes);
  } else if (ext === ".pdf") {
    text = await pdfText(bytes);
  } else {
    requireThat(/^\.(?:txt|md|mdx|csv|tsv|json|jsonl|rtf|log|html?|css|tsx?|jsx?|mjs|py|rs|go|kt|ets|java|[chy]|cpp|sql|toml|ya?ml|xml)$/i.test(ext),
      "Unsupported document type");
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  return str(text.trim(), MAX_TEXT);
}
