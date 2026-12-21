import { redactReviewText } from "../tool-review-redaction.ts";
import type { Translate } from "../tool-summary";

type Action = "run" | "list" | "read" | "inspect" | "search" | "test" | "check" | "mkdir" | "extract"
  | "listAndCheck" | "mkdirAndExtract";
type Intent = { action: Action; name?: string };
const neutral: Intent = { action: "run" };

// Display text only. Keep the original input intact for command details.
export function commandDescription(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 120 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)) return;
  const label = value.trim().replace(/\s+/g, " ");
  return label && redactReviewText(label) === label ? label : undefined;
}

function fileName(path?: string) {
  const name = path?.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1);
  if (!name || name.length > 48 || /^\.{1,2}$|^-|[$*?{}=:@]/.test(name)) return;
  return commandDescription(name);
}

function pathArgument(args: string[]) {
  const flag = args.findIndex(arg => /^-(?:literal)?path$/i.test(arg));
  if (flag >= 0) return fileName(args[flag + 1]);
  const first = args.findIndex(arg => !arg.startsWith("-"));
  if (first < 0 || args.slice(0, first).some(arg => !/^-(?:[alFhprR]+|force|directory|file|recurse|\d+)$/i.test(arg))) return;
  return fileName(args[first]);
}

function describeSegment([raw, ...args]: string[]): Intent | undefined {
  const exe = raw.toLowerCase();
  if (["cd", "set-location", "echo", "printf", "write-output"].includes(exe)) return;
  if (["ls", "dir", "get-childitem", "tree"].includes(exe)) return { action: "list", name: pathArgument(args) };
  if (exe === "find" && !args.some(arg => /^-(?:delete|exec|ok|fprint|fls)/.test(arg))) return { action: "search" };
  if (["cat", "head", "tail", "wc", "get-content"].includes(exe)) return { action: "read", name: pathArgument(args) };
  if (["rg", "grep", "select-string"].includes(exe)) return { action: "search" };
  if (exe === "git" && ["status", "log", "diff", "show"].includes(args[0])) return { action: "inspect" };
  if (["npm", "pnpm", "yarn", "bun"].includes(exe) && (args[0] === "test" || args[0] === "run" && args[1] === "test")) {
    return { action: "test" };
  }
  if (["which", "where.exe", "get-command"].includes(exe) || exe === "command" && args[0] === "-v") {
    const name = args.findIndex(arg => /^-name$/i.test(arg));
    const target = name < 0 ? args.find(arg => !arg.startsWith("-")) : args[name + 1];
    return { action: "check", name: fileName(target) };
  }
  if (["mkdir", "md"].includes(exe)) return { action: "mkdir", name: pathArgument(args) };
  if (exe === "new-item") {
    const type = args.findIndex(arg => /^-(itemtype|type)$/i.test(arg));
    if (type < 0 || !/^directory$/i.test(args[type + 1])) return neutral;
    return { action: "mkdir", name: pathArgument([...args.slice(0, type), ...args.slice(type + 2)]) };
  }
  if (exe === "expand-archive") return { action: "extract", name: pathArgument(args) };
  if (exe === "unzip" && args.every(arg => !arg.startsWith("-") || /^-[oqnjdu]+$/.test(arg))) {
    const archive = args.findIndex(arg => !arg.startsWith("-"));
    if (archive < 0 || args[archive - 1]?.includes("d")) return neutral;
    return { action: "extract", name: fileName(args[archive]) };
  }
  if (exe === "tar" && /^-?x[zjJv]*f$/.test(args[0])) return { action: "extract", name: fileName(args[1]) };
  return neutral;
}

const PIPELINE_FILTERS = new Set(["head", "tail", "wc", "grep", "rg", "select-string", "select-object", "sort", "uniq", "measure-object", "format-table", "out-string"]);
const IGNORED_PREFIXES = new Set(["cd", "set-location", "sleep", "start-sleep", "echo", "printf", "write-output"]);

/** Only recognize simple, complete commands. Never execute or expand shell syntax to derive a label. */
function inferIntent(command: string): Intent {
  if (command.length > 1024 || /[<>\x60]|\$\(|&&\s*$|\|\|/.test(command)) return neutral;
  const steps: Intent[] = [];
  let args: string[] = [];
  let afterPipe = false;
  const tokens = command.match(/"[^"\r\n]*"|'[^'\r\n]*'|&&|[;\n|]|[^\s;"'&|]+|\S/g) ?? [];
  for (const token of [...tokens, ";"]) {
    if (token === "&" || token === "'" || token === '"') return neutral;
    if (token !== "&&" && token !== ";" && token !== "\n" && token !== "|") {
      args.push(/^['"]/.test(token) ? token.slice(1, -1) : token);
      continue;
    }
    if (args.length) {
      const executable = args[0].toLowerCase();
      if (afterPipe) {
        // Trailing pipeline filters (| head, | grep, | Select-Object ...) keep the first command's purpose.
        if (!PIPELINE_FILTERS.has(executable)) return neutral;
      } else if (!IGNORED_PREFIXES.has(executable)) {
        const step = describeSegment(args);
        if (step?.action === "run") return neutral;
        if (step) steps.push(step);
      }
    }
    args = [];
    afterPipe = token === "|";
  }
  if (!steps.length) return neutral;
  if (steps.length === 1) return steps[0];
  const actions = steps.map(step => step.action);
  if (steps.length === 2 && actions[0] === "mkdir" && actions[1] === "extract") return { action: "mkdirAndExtract", name: steps[1].name };
  if (steps.length === 2 && actions[0] === "list" && actions[1] === "check") return { action: "listAndCheck", name: steps[1].name };
  if (new Set(actions).size === 1) return { action: actions[0] };
  if (actions.every(action => ["list", "read", "search", "inspect"].includes(action))) return { action: "inspect" };
  return neutral;
}

export function commandActionKey(command: string): string {
  return "command.action." + inferIntent(command).action;
}

export function commandTitle(input: { command?: unknown; description?: unknown }, t: Translate): string {
  const description = commandDescription(input.description);
  if (description && description !== input.command && !/^(运行命令|执行命令|run command)$/i.test(description)) return description;
  const { action, name } = typeof input.command === "string" ? inferIntent(input.command) : neutral;
  if ((action === "check" || action === "listAndCheck") && name && /^(unzip|7z|tar|expand-archive)(\.exe)?$/i.test(name)) {
    return t(action === "check" ? "command.action.checkExtractor" : "command.action.listAndCheckExtractor");
  }
  const key = "command.action." + action;
  return name ? t(key + "Named", { name }) : t(key);
}
