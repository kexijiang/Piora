const RUNNER = "(?:npx(?:\\.cmd)?[ \\t]+|(?:\\.?[\\\\/])?node_modules[\\\\/]\\.bin[\\\\/])?";
const FILE = "(?:[A-Za-z0-9_.][A-Za-z0-9_./\\\\:\\[\\]-]*)";
const FILES = "(?:[ \\t]+" + FILE + ")*";
const checks = [
  [/^(?:npm|pnpm|yarn|bun)(?:\.cmd)?[ \t]+(?:run[ \t]+)?test$/i, "test suite"],
  [new RegExp("^node(?:\\.exe)?[ \\t]+--test" + FILES + "$", "i"), "Node.js test suite"],
  [new RegExp("^" + RUNNER + "(?:vitest|jest)(?:\\.cmd)?(?:[ \\t]+run)?" + FILES + "$", "i"), "JavaScript test suite"],
  [new RegExp("^pytest(?:\\.exe)?" + FILES + "$", "i"), "Python test suite"],
  [/^(?:cargo(?:\.exe)?[ \t]+test|go(?:\.exe)?[ \t]+test(?:[ \t]+\.\/\.\.\.)?|dotnet(?:\.exe)?[ \t]+test)$/i, "test suite"],
  [/^(?:npm|pnpm|yarn|bun)(?:\.cmd)?[ \t]+run[ \t]+typecheck$/i, "typecheck"],
  [/^(?:npm|pnpm|yarn|bun)(?:\.cmd)?[ \t]+run[ \t]+lint$/i, "lint check"],
  [new RegExp("^" + RUNNER + "tsc(?:\\.cmd)?[ \\t]+--noEmit$", "i"), "TypeScript typecheck"],
  [new RegExp("^" + RUNNER + "eslint(?:\\.cmd)?[ \\t]+" + FILE + FILES + "$", "i"), "ESLint check"],
  [/^git(?:\.exe)?[ \t]+diff[ \t]+--check$/i, "Git diff integrity check"],
] as const;

export function runtimeVerificationLabel(command: string): string | undefined {
  // Only certify a single, literal invocation. Validate the full input before
  // trimming spaces so that line breaks or other shell syntax cannot disappear.
  if (command.length > 2_000 || /[^a-z0-9 ._:/\\[\]\t-]/i.test(command)) return undefined;
  const trimmed = command.trim();
  return checks.find(([pattern]) => pattern.test(trimmed))?.[1];
}

export function verifiedRuntimeCheck(args: unknown, result: unknown, isError: boolean): string | undefined {
  if (isError || !args || typeof args !== "object" || !result || typeof result !== "object") return undefined;
  const command = (args as { command?: unknown }).command;
  const output = (result as { structuredContent?: { exit_code?: unknown } }).structuredContent;
  return typeof command === "string" && output?.exit_code === 0 ? runtimeVerificationLabel(command) : undefined;
}
