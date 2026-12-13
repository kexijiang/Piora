import { fromBufferPromise } from "yauzl";
import { requireThat } from "./validation.ts";

export async function parts(file: Buffer, select: RegExp) {
  const archive = await fromBufferPromise(file, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  try {
    const content = new Map<string, string>();
    let size = 0;
    requireThat(archive.entryCount <= 2000, "Too many document parts");
    for await (const entry of archive.eachEntry()) {
      if (!select.test(entry.fileName)) continue;
      requireThat(!content.has(entry.fileName) && content.size <= 130 &&
        entry.uncompressedSize + size <= 24 * 1024 * 1024 && !entry.isEncrypted(), "Invalid or oversized office document");
      const stream = await archive.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        size += chunk.length;
        requireThat(size <= 24 * 1024 * 1024, "Document exceeds the decompression limit");
        chunks.push(chunk);
      }
      const xml = Buffer.concat(chunks).toString("utf8");
      requireThat(!/<!\s*(?:DOCTYPE|ENTITY)/iu.test(xml), "Document type declarations are not accepted");
      content.set(entry.fileName, xml);
    }
    return content;
  } finally { archive.close(); }
}
