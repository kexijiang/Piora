const preservableScripts = new Set([
  "test", "test:unit", "test:integration", "test:e2e", "test:watch", "test:desktop:e2e",
  "test:shell-resource", "test:team", "test:team:acceptance", "test:team:soak", "test:companion:packaged",
  "build", "build:web", "build:desktop", "build:app", "build:harmony-worker",
  "dev", "dev:desktop", "dev:lan", "start", "start:lan", "serve", "watch",
  "compile", "check", "typecheck", "lint",
]);

/** Only keep a single recognizable job. Unknown commands, compound scripts,
 * file edits and shell substitutions must keep the SDK's normal cancellation. */
export function canPreserveCommand(command: string, shell: "bash" | "powershell"): boolean {
  const source = (shell === "powershell" ? command.trim().replace(/^&\s+/, "") : command.trim());
  if (!source || /[\r\n`$(){}<>|;]/.test(source)) return false;
  const words: string[] = [];
  for (const match of source.matchAll(/"([^"]*)"|'([^']*)'|([^\s'"&]+)|(\S)/g)) {
    if (match[4] || match[3]?.startsWith("#")) return false;
    const part = match[1] ?? match[2] ?? match[3];
    if (match.index && !/\s/.test(source[match.index - 1])) words[words.length - 1] += part;
    else words.push(part);
  }
  const exe = (words.shift() ?? "").split(/[\\/]/).at(-1)!.replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
  const [first, second] = words;
  if (words.some(word => /^(?:-u|--(?:fix|write|update|(?:test-)?update-?snapshots?|snapshot-update))(?:=|$)/i.test(word))) return false;
  if (["npm", "pnpm", "yarn", "bun"].includes(exe)) {
    const script = first === "run" || first === "run-script" ? second : first;
    return preservableScripts.has(script);
  }
  if (exe === "node") return first === "--test" || first === "--watch";
  if (/^python(?:\d+(?:\.\d+)?)?$/.test(exe)) return first === "-m" && ["pytest", "unittest", "http.server"].includes(second);
  if (["pytest", "jest", "vitest", "tsc", "esbuild", "webpack", "nodemon", "http-server"].includes(exe)) return true;
  if (exe === "vite") return !first || ["dev", "serve", "build", "preview"].includes(first) || first.startsWith("--");
  if (["cargo", "go", "dotnet"].includes(exe)) return ["build", "test", "check"].includes(first);
  if (exe === "cmake") return first === "--build";
  if (exe === "gradle" || exe === "gradlew" || exe === "mvn") return /^(?:assemble\w*|build|test|compile)$/.test(first ?? "");
  if (exe === "invoke-webrequest" || exe === "iwr") {
    if (shell !== "powershell") return false;
    const args = words.filter(word => !/^-UseBasicParsing$/i.test(word));
    const file = args.findIndex(word => /^-OutFile$/i.test(word));
    if (file < 0 || !args[file + 1] || args[file + 1].startsWith("-")) return false;
    args.splice(file, 2);
    if (/^-Uri$/i.test(args[0])) args.shift();
    return args.length === 1 && /^https?:\/\//i.test(args[0]);
  }
  if (exe === "curl" || exe === "wget") {
    // Allow explicit HTTP downloads, never a POST, upload, config file or hook.
    const options = exe === "curl" ? /^(?:-[fLsSO]+|--(?:fail|location|silent|show-error|remote-name))$/ : /^(?:-q|--quiet)$/;
    let url = false, output = false;
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      if (/^https?:\/\//i.test(word)) url = true;
      else if (word === (exe === "curl" ? "-o" : "-O") || word === (exe === "curl" ? "--output" : "--output-document")) {
        if (!words[++i] || words[i].startsWith("-")) return false;
        output = true;
      } else if (!options.test(word)) return false;
      else if (exe === "curl" && (word.includes("O") || word === "--remote-name")) output = true;
    }
    return url && (output || exe === "wget");
  }
  return false;
}
