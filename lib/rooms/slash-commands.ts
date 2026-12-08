/**
 * Explicit slash commands for group chat discussions & quick control.
 * Supported: /debate, /council, /summary, /stop
 */

export type RoomSlashCommandName = "debate" | "council" | "summary" | "remember" | "stop";

export interface ParsedRoomSlashCommand {
  command: RoomSlashCommandName;
  args: string;
  raw: string;
}

export interface RoomSlashCommandMeta {
  command: RoomSlashCommandName;
  usage: string;
  labelKey: string;
  hintKey: string;
}

export const ROOM_SLASH_COMMANDS: readonly RoomSlashCommandMeta[] = [
  { command: "debate", usage: "/debate ", labelKey: "roomUx.cmdDebate", hintKey: "roomUx.cmdDebateHint" },
  { command: "council", usage: "/council ", labelKey: "roomUx.cmdCouncil", hintKey: "roomUx.cmdCouncilHint" },
  { command: "summary", usage: "/summary ", labelKey: "roomUx.cmdSummary", hintKey: "roomUx.cmdSummaryHint" },
  { command: "remember", usage: "/remember ", labelKey: "roomUx.cmdRemember", hintKey: "roomUx.cmdRememberHint" },
  { command: "stop", usage: "/stop", labelKey: "roomUx.cmdStop", hintKey: "roomUx.cmdStopHint" },
] as const;

const SLASH_COMMAND_PATTERN = /^\/(debate|council|summary|remember|stop)(?:\s+([\s\S]*))?$/iu;

export function parseRoomSlashCommand(content: string): ParsedRoomSlashCommand | null {
  const trimmed = content.trim();
  const match = SLASH_COMMAND_PATTERN.exec(trimmed);
  if (!match) return null;
  const command = match[1]!.toLowerCase() as RoomSlashCommandName;
  const args = (match[2] ?? "").trim();
  return { command, args, raw: trimmed };
}
