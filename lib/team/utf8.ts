export function truncateUtf8(text: string, maxBytes: number, suffix = "…"): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  const tail = Buffer.byteLength(suffix) <= maxBytes ? suffix : "";
  let end = Math.max(0, maxBytes - Buffer.byteLength(tail));
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8") + tail;
}
