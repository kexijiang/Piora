export const MIN_OUTPUT_OVERLAP = 512;

/** Return the number of UTF-16 code units shared by the old tail and new head. */
export function outputOverlap(previous: string, text: string): number {
  if (previous.length < MIN_OUTPUT_OVERLAP || text.length < MIN_OUTPUT_OVERLAP) return 0;
  if (text.startsWith(previous)) return previous.length;
  // Once the SDK rolls its tail window, an arbitrary number of leading lines can disappear.
  // Bound searches in repetitive logs and verify the entire match before reusing any text.
  const prefix = text.slice(0, 96);
  let offset = Math.max(1, previous.length - text.length);
  for (let i = 0; i < 4; i++) {
    offset = previous.indexOf(prefix, offset);
    if (offset < 0 || previous.length - offset < MIN_OUTPUT_OVERLAP) break;
    if (text.startsWith(previous.slice(offset))) return previous.length - offset;
    offset++;
  }
  return 0;
}
