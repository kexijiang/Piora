import { randomUUID } from "node:crypto";

interface Host {
  port: number;
  pids: readonly number[];
}

const stop = /(?:^|[|;&{}\n(]|\bxargs\s+|\b(?:sudo|command|exec|powershell|pwsh|cmd)(?:\.exe)?\s+(?:(?:-command|-c|\/c)\s+)?["']?)\s*(?:[\w.:/\\-]+[/\\])?(stop-process|spps|kill|taskkill|pkill|killall|fuser|(?:npx\s+(?:-y\s+)?)?kill-port)(?:\.exe)?(?=\s|$)/gi;
const networkLookup = /\b(?:get-nettcpconnection|get-netudpendpoint|netstat|lsof|ss)\b/i;

// Keep pipelines (including multiline ForEach-Object bodies) together, and
// separate independent statements so a diagnostic lookup doesn't taint the
// next cleanup command. Quoted search terms and comments are not commands.
function* statements(command: string) {
  const source = command.replace(/(?:\\|\x60)\r?\n/g, " ")
    .replace(/\$\{([\w:]+)\}/g, "$$$1")
    .replace(/\b(?:powershell|pwsh|cmd)(?:\.exe)?\s+(?:-command|-c|\/c)\s+(?:"([^"]*)"|'([^']*)')/gi,
      (_, double, single) => double ?? single);
  let text = "";
  let grouped = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === "#" && (i === 0 || /\s/.test(source[i - 1]))) {
      while (i < source.length && source[i] !== "\n") i++;
      i--;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = source.indexOf(ch, i + 1);
      if (end > i) {
        const value = source.slice(i + 1, end);
        // Preserve literal targets, including quoted variables in double quotes.
        text += /^(?::?\d+(?:\/(?:tcp|udp))?|piora(?:\.exe)?)$/i.test(value) || (ch === '"' && /^\$/.test(value))
          ? value : '""';
        i = end;
        continue;
      }
    }
    if (ch === "{" && (grouped || text.includes("|") || /\bforeach\s*\(/i.test(text))) grouped++;
    if (ch === "}" && grouped) grouped--;
    if (!grouped && (ch === ";" || ch === "\n" || (ch === "&" && source[i - 1] !== ">") || (ch === "|" && source[i + 1] === "|"))) {
      if (ch === "\n" && (/[|=(]\s*$/.test(text) || /^[ \t]*\|(?!\|)/.test(source.slice(i + 1)))) continue;
      if (ch === "|") i++;
      if (text.trim()) yield text.trim();
      text = "";
    } else {
      text += ch;
    }
  }
  if (text.trim()) yield text.trim();
}

const desktopPid = /\$(?:env:)?PIORA_DESKTOP_PID\b/i;
const processLookup = /\b(?:get-process|gps)\s+(?:-name\s+)?piora(?:\.exe)?(?=\s|$|[|),])/i;

// A guard against accidental host shutdown, not a shell interpreter. Track
// direct, sequential assignments and pipelines in one tool call. Dynamic code,
// external scripts and process trees created later require OS-level isolation.
export function targetsHost(command: string, host: Host): boolean {
  const port = Number.isInteger(host.port) && host.port > 0 && host.port <= 65535
    ? new RegExp("(?:^|[^0-9])" + host.port + "(?![0-9])")
    : undefined;
  const pids = new Set(host.pids.filter(pid => Number.isSafeInteger(pid) && pid > 0));
  const aliases = new Map<string, string>();
  const fromHost = (value: string) => desktopPid.test(value) || processLookup.test(value)
    || (networkLookup.test(value) && port?.test(value))
    || [...value.matchAll(/\b(?:get-process|gps)\s+-id\s+(\d+)/gi)].some(match => pids.has(Number(match[1])));

  for (const statement of statements(command)) {
    const assignment = /^\$?([a-z_][\w:]*)\s*=(?!=)\s*([\s\S]*)$/i.exec(statement);
    const source = (assignment?.[2] ?? statement).replace(/\$([\w:]+)\b/g, (token, name: string) => {
      const known = aliases.get(name.toLowerCase());
      if (known !== undefined) return known;
      // PowerShell's ordinary $port is a local, not $env:PORT.
      if (port && (/^env:(?:PI_WEB_PORT|PORT)$/i.test(name) || name === "PI_WEB_PORT" || name === "PORT")) return String(host.port);
      return token;
    });
    if (assignment) {
      const value = source.trim();
      const isHostProcess = fromHost(value) || /^piora(?:\.exe)?$/i.test(value) || pids.has(Number(value));
      aliases.set(assignment[1].toLowerCase(), isHostProcess ? "$PIORA_DESKTOP_PID" : value === String(host.port) ? value : "$unknown");
    }
    for (const match of source.matchAll(stop)) {
      const action = match[1].toLowerCase();
      const args = source.slice(match.index! + match[0].length).split(/[|;&}\n]/, 1)[0];
      if (action.endsWith("kill-port") || action === "fuser") {
        if (port?.test(args) && (action !== "fuser" || /(?:^|\s)-(?:[a-z]*k|-kill)/i.test(args))) return true;
        continue;
      }
      if (action === "kill" && /^\s+-0(?:\s|$)/.test(args)) continue;
      if (/^(?:stop-process|spps|kill)$/.test(action) && /(?:^|\s)-whatif(?::\$true)?(?=\s|$)/i.test(args)) continue;
      if (/(?:^|\s)piora(?:\.exe)?(?=\s|$|[",)])/i.test(args)) return true;
      // A port number inside an inline lookup isn't a process ID.
      const inputs = action === "taskkill" ? [...args.matchAll(/\/pid\s+(\d+)/gi)].map(m => m[1])
        : networkLookup.test(args) ? [] : args.match(/\b\d+\b/g) ?? [];
      if (inputs.some(pid => pids.has(Number(pid)))) return true;
      // Ignore incidental pipeline context when the command explicitly
      // selects a different literal PID and reads no input from the pipeline.
      if (/^\s*(?:-force\s+)?(?:-id|\/pid)\s+\d+(?:\s*,\s*\d+)*(?:\s+(?:-force|\/f|\/t))*\s*$/i.test(args)) continue;
      if (fromHost(source)) return true;
    }
  }
  return false;
}

let querying: Promise<number[]> | undefined;
function desktopPids(): Promise<number[]> {
  if (querying) return querying;
  querying = new Promise<number[]>(resolve => {
    const requestId = randomUUID();
    function finish(pids: number[]) {
      clearTimeout(timer);
      process.off("message", receive);
      resolve(pids);
    }
    function receive(value: unknown) {
      const reply = value as { type?: string; requestId?: string; pids?: number[] } | null;
      if (reply?.type === "pi-desktop:host-pids-response" && reply.requestId === requestId) {
        finish(Array.isArray(reply.pids) ? reply.pids : []);
      }
    }
    const timer = setTimeout(() => finish([]), 800);
    process.on("message", receive);
    try {
      process.send?.({ type: "pi-desktop:host-pids-request", requestId }, (error: Error | null) => {
        if (error) finish([]);
      });
    } catch { finish([]); }
  }).finally(() => { querying = undefined; });
  return querying;
}

export function preventHostStop(input: unknown) {
  if (typeof input !== "string" || !/\b(?:stop-process|spps|kill|killall|pkill|taskkill|fuser)\b/i.test(input)) return;
  const desktop = process.env.PIORA_DESKTOP_NETWORK_IPC === "1";
  const host = {
    port: Number(process.env.PI_WEB_PORT || process.env.PORT),
    pids: [process.pid, ...(desktop ? [process.ppid, Number(process.env.PIORA_DESKTOP_PID)] : [])],
  };
  const blocked = {
    block: true as const,
    reason: "Piora 已阻止停止宿主进程的操作。请保留 Piora 本地服务，核对目标程序的 PID，并使用其他端口运行项目。",
  };
  if (targetsHost(input, host)) return blocked;
  if (desktop && process.connected && process.send) {
    return desktopPids().then(pids => targetsHost(input, { ...host, pids }) ? blocked : undefined);
  }
}
