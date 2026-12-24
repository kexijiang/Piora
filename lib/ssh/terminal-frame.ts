import { randomBytes } from "node:crypto";
import { stripVTControlCharacters } from "node:util";

/** Observe directory announcements from interactive shells. Never inject pwd
 * into an arbitrary foreground program, or infer paths from visible prompts. */
export class SSHDirectoryTracker {
  private pending = "";

  receive(data: string): string | undefined {
    if (!this.pending && !data.includes("\x1b")) return;
    const buffer = this.pending + data;
    const start = buffer.lastIndexOf("\x1b");
    const lastStart = buffer.lastIndexOf("\x1b]7;");
    const tail = lastStart >= 0 && /^[^\x07\x1b]*\x1b?$/.test(buffer.slice(lastStart + 4))
      ? buffer.slice(lastStart) : start >= 0 && "\x1b]7;".startsWith(buffer.slice(start)) ? buffer.slice(start) : "";
    this.pending = tail.length <= 8192 ? tail : "";
    let current: string | undefined;
    for (const match of buffer.matchAll(/\x1b\]7;file:\/\/[^/\x07\x1b]*(\/[^\x07\x1b]{0,8192})(?:\x07|\x1b\\)/g)) {
      try {
        const path = decodeURIComponent(match[1]);
        if (!/[\0\r\n]/.test(path)) current = path;
      } catch { /* Ignore malformed percent escapes. */ }
    }
    return current;
  }
}

interface CommandChunk {
  before?: string;
  output?: string;
  completed?: { code: number; cwd: string };
  after?: string;
}

/** Delimit one command on the persistent POSIX shell. No regex is applied to
 * actual command output: "eval", "printf", prompts and OSCs are valid data. */
export class SSHCommandFrame {
  private readonly token = randomBytes(16).toString("hex");
  private readonly prefix = "\x1b]633;Piora;" + this.token + ";";
  private readonly start = this.prefix + "start\x07";
  private readonly escaped = this.prefix.replace("\x1b", "\\033");
  private readonly echo = "printf '" + this.escaped + "start\\007'";
  private pending = "";
  private started = false;
  readonly input: string;

  constructor(command: string) {
    const quoted = "'" + command.replace(/'/g, "'\"'\"'") + "'";
    this.input = this.echo + "; eval " + quoted + "; printf '" + this.escaped + "%s;%s\\007' \"$?\" \"$PWD\"\n";
  }

  private prelude(data: string): string {
    const start = data.indexOf(this.echo);
    if (start >= 0) return data.slice(0, start);
    // Readline can scroll horizontally, echoing only "\r<" plus the visible
    // tail, even truncating the nonce. Match that tail against this exact
    // command, and include continuation prompts for multiline input.
    const visible = stripVTControlCharacters(data).trimEnd().replace(/[\b\s]+$/, "");
    const scroll = visible.lastIndexOf("\r<");
    const tail = scroll >= 0 ? visible.slice(scroll + 2) : "";
    const redrawn = tail.length >= 8 && this.input.trimEnd().endsWith(tail);
    if (!redrawn && !visible.includes(this.token)) return data;
    let first = data.trimEnd().length;
    const lines = this.input.split("\n").length - 1;
    for (let i = 0; i < lines; i++) {
      first = data.lastIndexOf("\n", first - 1);
      if (first < 0) break;
    }
    const redraw = data.indexOf("\r<", first + 1);
    return data.slice(0, redraw >= 0 ? redraw : first + 1);
  }

  receive(data: string): CommandChunk {
    this.pending += data;
    const chunk: CommandChunk = {};
    if (!this.started) {
      const index = this.pending.indexOf(this.start);
      if (index < 0) {
        this.pending = this.pending.slice(-500_000);
        return chunk;
      }
      chunk.before = this.prelude(this.pending.slice(0, index));
      this.pending = this.pending.slice(index + this.start.length);
      this.started = true;
    }
    const end = this.pending.indexOf(this.prefix);
    if (end < 0) {
      let keep = Math.min(this.pending.length, this.prefix.length - 1);
      while (keep && !this.prefix.startsWith(this.pending.slice(-keep))) keep--;
      chunk.output = this.pending.slice(0, this.pending.length - keep);
      this.pending = keep ? this.pending.slice(-keep) : "";
      return chunk;
    }
    chunk.output = this.pending.slice(0, end);
    this.pending = this.pending.slice(end);
    const terminator = this.pending.indexOf("\x07");
    if (terminator < 0 && this.pending.length <= 64 * 1024) return chunk;
    const match = /^(\d+);([\s\S]*)$/.exec(this.pending.slice(this.prefix.length, terminator));
    if (terminator < 0 || !match) {
      chunk.output += this.pending;
    } else {
      chunk.completed = { code: Number(match[1]), cwd: match[2] };
      chunk.after = this.pending.slice(terminator + 1);
    }
    this.pending = "";
    return chunk;
  }
}
