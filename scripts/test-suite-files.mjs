import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";
import { readFile } from "node:fs/promises";

const applicationRoots = ["app", "components", "desktop", "extensions", "hooks", "lib", "scripts", "services", "tests"];
const excludedDirectories = new Set(["node_modules", ".next", ".verification", "fixtures", "__fixtures__", "dist", "release"]);

export const WINDOWS_TEST_SHARD_COUNT = 14;
// Native loader diagnostics, read-model budgets and Shell resource tests.
export const WINDOWS_SHARD_ONE_OVERHEAD_MS = 170_000;

const SERIAL_TEST_PATTERNS = [
  /(?:^|\/)character-wallpaper-browser\.test\.mjs$/,
  /(?:^|\/)HarmonyMirror\.resize\.browser\.test\.mjs$/,
  /(?:^|\/)harmony-window\.test\.mjs$/,
  /(?:^|\/)clipboard-/,
  /(?:^|\/)shell-/,
  /(?:^|\/)terminal-/,
  /(?:^|\/)native-terminal-/,
  /(?:^|\/)desktop-startup-electron\.test\.mjs$/,
  /(?:^|\/)browser-login-/,
  /(?:^|\/)browser-cookie-persistence\.test\.mjs$/,
  // Playwright download.path() requires a local browser rather than chromium.connect().
  /(?:^|\/)harmony-log-download-browser\.test\.mjs$/,
  /(?:^|\/)harmony-log-viewer-browser\.test\.mjs$/,
  /(?:^|\/)session-history-browser\.test\.mjs$/,
  /(?:^|\/)pi-source-profile\.test\.mjs$/,
  /(?:^|\/)dsh-pet\.test\.mjs$/,
  /(?:^|\/)worktree\.test\.mjs$/,
  /(?:^|\/)test-runner\.test\.mjs$/,
  /(?:^|\/)native-mcp\.test\.mjs$/,
  /(?:^|\/)portable-payload\.test\.mjs$/,
  /(?:^|\/)electron-builder-workspace\.test\.mjs$/,
  /(?:^|\/)server-supervisor\.test\.mjs$/,
  /(?:^|\/)speech-download\.test\.mjs$/,
  /(?:^|\/)electron-/,
];

export function isBrowserTestFile(file) {
  return /(?:^|\/).*[-.]browser\.test\.mjs$/.test(file);
}

export function classifyTestFiles(files) {
  const parallel = [];
  const browser = [];
  const serial = [];
  for (const file of files) {
    if (SERIAL_TEST_PATTERNS.some((pattern) => pattern.test(file))) {
      serial.push(file);
    } else if (isBrowserTestFile(file)) {
      browser.push(file);
    } else {
      parallel.push(file);
    }
  }
  return { parallel, browser, serial };
}

export function discoverTestFiles(root = process.cwd()) {
  return globSync(applicationRoots.map(directory => directory + "/**/*.test.mjs"), {
    cwd: root,
    exclude: file => file.split(/[\\/]/).some(segment => excludedDirectories.has(segment)),
  })
    .map(file => file.replaceAll("\\", "/")).sort();
}

export function verifyTestOwnership(tracked, application, website) {
  const owners = [new Set(application), new Set(website)];
  const failures = tracked.filter(file => /\.test\.[^/]+$/.test(file))
    .filter(file => owners.filter(suite => suite.has(file)).length !== 1);
  if (failures.length) throw new Error("Tracked tests must belong to exactly one CI suite:\n" + failures.join("\n"));
}

export function checkTrackedTestOwnership(root = process.cwd()) {
  const git = options => execFileSync("git", options, { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).split("\0");
  const removed = new Set(git(["ls-files", "--deleted", "-z"]));
  const tracked = git(["ls-files", "--cached", "--deduplicate", "-z"]).filter(file => !removed.has(file));
  verifyTestOwnership(tracked, discoverTestFiles(root), globSync("website/tests/*.test.mjs", { cwd: root }).map(file => file.replaceAll("\\", "/")));
}

export function partitionTests(files, count, timings = {}, resourceOverheadMs = WINDOWS_SHARD_ONE_OVERHEAD_MS) {
  if (!Number.isInteger(count) || count < 1) throw new Error("Invalid test shard count");
  const bins = Array.from({ length: count }, (_, index) => ({ files: [], ms: index === 0 ? resourceOverheadMs : 0 }));
  const weight = file => {
    if (Number.isFinite(timings[file]) && timings[file] > 0) return timings[file];
    // Approximate 75th-percentile Windows file times for newly added tests.
    return file.endsWith("browser.test.mjs") ? 14_000 : 1_750;
  };
  // Longest first, deterministic tie breaks; include shard 1's existing Shell tests.
  for (const file of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b, "en"))) {
    const target = bins.reduce((best, bin) => bin.ms < best.ms ? bin : best);
    target.files.push(file); target.ms += weight(file);
  }
  return bins.map(bin => ({ ...bin, files: bin.files.sort() }));
}

export async function readTestTimings() {
  return JSON.parse(await readFile(new URL("./test-shard-timings.json", import.meta.url), "utf8")).files;
}
