export const MAX_CLIPBOARD_PNG_PIXELS = 20_000_000;
const MAX_CLIPBOARD_PNG_BYTES = MAX_CLIPBOARD_PNG_PIXELS * 4 + 1024 * 1024;
const PNG_HEADER = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

export function validateClipboardPng(bytes: Uint8Array): void {
  if (bytes.length < 33 || bytes.length > MAX_CLIPBOARD_PNG_BYTES) throw new Error("Invalid clipboard PNG size");
  const header = Buffer.from(bytes.buffer, bytes.byteOffset, 33);
  if (!header.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)) throw new Error("Invalid clipboard PNG header");
  const width = header.readUInt32BE(16);
  const height = header.readUInt32BE(20);
  if (!width || !height || width * height > MAX_CLIPBOARD_PNG_PIXELS || header[24] !== 8) {
    throw new Error("Invalid clipboard PNG dimensions or bit depth");
  }
}
