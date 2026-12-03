import { TeamError } from "../team-errors";

export function requireText(value: string, label: string, maxBytes: number): string {
  const cleaned = value.trim();
  if (!cleaned) throw new TeamError("TEAM_INVALID_INPUT", `${label} must not be empty.`);
  if (Buffer.byteLength(cleaned, "utf8") > maxBytes) {
    throw new TeamError("TEAM_INPUT_TOO_LARGE", `${label} exceeds its UTF-8 byte limit.`, { maxBytes });
  }
  return cleaned;
}
