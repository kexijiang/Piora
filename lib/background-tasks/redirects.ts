import { isAbsolute, relative, resolve, sep } from "node:path";
import type { BackgroundTaskShell, TaskLogTarget } from "./types";

interface Word { value: string; quoted: boolean }
type Token = Word | string;

// Only recognize a small, unambiguous subset of shell syntax. In particular,
// never evaluate substitutions, expand variables or infer a path from a script.
function tokenize(source: string, shell: BackgroundTaskShell): Token[] | undefined {
  const tokens: Token[] = [];
  const command = source.replace(shell === "bash" ? /\\\r?\n/g : /\x60\r?\n/g, "");
  let i = 0;
  while (i < command.length) {
    const ch = command[i]!;
    if (ch === "\n") { tokens.push(";"); i++; continue; }
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "#") {
      const end = command.indexOf("\n", i);
      if (end < 0) break;
      i = end;
      continue;
    }
    const op = /^(?:[12]>&[12]|[12&]?>>?|&&|\|\||[;|&])/.exec(command.slice(i))?.[0];
    if (op) {
      i += op.length;
      if (op.includes(">&") && !/[\s;&|]/.test(command[i] ?? " ")) return;
      if (op.includes(">") && /[>=|]/.test(command[i] ?? "")) return;
      if (op === "&" && shell === "powershell" && !tokens.length) continue;
      tokens.push(op);
      continue;
    }
    let value = "";
    let quoted = false;
    let quote = "";
    while (i < command.length) {
      const c = command[i]!;
      if (!quote && /[\s;&|]/.test(c)) break;
      i++;
      if (!quote && /[<>(){}\x60]/.test(c)) return;
      if (!quote && (c === '"' || c === "'")) { quote = c; quoted = true; continue; }
      if (c === quote) { quote = ""; continue; }
      if (shell === "bash" && c === "\\" && quote !== "'") {
        if (!quote || /["\\$~\x60]/.test(command[i] ?? "")) return;
      }
      if (shell === "powershell" && c === "\x60" && quote !== "'") return;
      value += c;
    }
    if (quote) return;
    tokens.push({ value, quoted });
  }
  return tokens;
}

function literalPath(raw: string, base: string): string | undefined {
  if (!raw || raw.trim() !== raw || /^[~=+-]|^&|^\d+$/.test(raw)
    || /[\x00-\x1f\x60$%*?[\]{}<>|]/.test(raw) || /^(?:null|\/dev\/null)$/i.test(raw)
    || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)
    || /^(?:[\\/]{2}|[a-z]:(?![\\/]))/i.test(raw)
    || raw.replace(/^[a-z]:[\\/]/i, "").includes(":")
    || /(?:^|[\\/])(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(raw)) return;
  if (process.platform !== "win32" && /^(?:[a-z]:|\\)/i.test(raw)) return;
  if (process.platform === "win32" && raw.startsWith("/")) {
    const msys = /^\/([a-z])\/(.*)$/i.exec(raw);
    if (!msys) return;
    return resolve(msys[1] + ":/" + msys[2]);
  }
  return resolve(base, raw);
}

function inside(path: string, cwd: string) {
  const rel = relative(cwd, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

export function taskLogTargets(command: string, cwd: string, shell: BackgroundTaskShell): TaskLogTarget[] {
  const tokens = tokenize(command, shell);
  if (!tokens) return [];
  let base = cwd;
  const targets: TaskLogTarget[] = [];
  let piped = false;
  let otherCommands = false;
  let words: Word[] = [];
  let stdout: string | undefined;
  let stderr: string | undefined;
  for (let i = 0; i <= tokens.length; i++) {
    const token = tokens[i];
    if (typeof token === "object") { words.push(token); continue; }
    if (token === "2>&1") { stderr = stdout; continue; }
    if (token === "1>&2") { stdout = stderr; continue; }
    if (token?.includes(">")) {
      const file = tokens[++i];
      if (!file || typeof file !== "object" || !words.length) return [];
      const path = literalPath(file.value, base);
      if (!path) return [];
      if (!token.startsWith("2")) stdout = path;
      if (token.startsWith("2") || token.startsWith("&")) stderr = path;
      continue;
    }
    if (!words.length) continue;
    const name = words[0]!.value;
    const args = words.slice(1);
    if (/^[\d.+-]+$/.test(name) || name.startsWith("$")) return [];
    if (/^(?:cd|set-location|chdir)$/i.test(name)) {
      if (token !== "&&" || args.length !== 1) return [];
      const directory = literalPath(args[0]!.value, base);
      if (!directory) return [];
      base = directory;
    } else if (/^(?:pushd|popd|if|while|until|for|case|test|\[|\[\[)$/i.test(name)) {
      return [];
    } else {
      if (!words[0]!.quoted && /^(?:start-process|saps)$/i.test(name)) {
        for (const [index, arg] of args.entries()) {
          if (arg.quoted) continue;
          if (/^-WorkingDirectory$/i.test(arg.value)) return [];
          if (/^-RedirectStandardOutput$/i.test(arg.value)) stdout = literalPath(args[index + 1]?.value ?? "", base);
          if (/^-RedirectStandardError$/i.test(arg.value)) stderr = literalPath(args[index + 1]?.value ?? "", base);
        }
      }
      const tee = piped && !words[0]!.quoted && /^(?:tee|tee-object)$/i.test(name);
      if (tee) {
        const files = args.filter(arg => arg.quoted || !/^(?:-a|--append|--|-filepath|-append)$/i.test(arg.value));
        const path = files.length === 1 ? literalPath(files[0]!.value, base) : undefined;
        if (path) targets.push({ stream: "tee", path });
      }
      if (stdout) targets.push({ stream: stdout === stderr ? "both" : "stdout", path: stdout });
      if (stderr && stderr !== stdout) targets.push({ stream: "stderr", path: stderr });
      if (!stdout && !stderr && !tee && token !== "|" && !/^(?:export|set)$/i.test(name)) otherCommands = true;
    }
    piped = token === "|";
    words = [];
    stdout = stderr = undefined;
  }
  // A repeated stream is ambiguous. Never assign one file to every job in a chain.
  if (targets.length > 2 || (targets.length === 2 && !(targets[0]?.stream === "stdout" && targets[1]?.stream === "stderr"))) return [];
  return targets.filter(target => inside(target.path, cwd))
    .map(target => otherCommands ? { ...target, partial: true } : target);
}
