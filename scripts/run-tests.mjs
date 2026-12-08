import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import {
  WINDOWS_SHARD_ONE_OVERHEAD_MS,
  checkTrackedTestOwnership,
  classifyTestFiles,
  discoverTestFiles,
  isBrowserTestFile,
  partitionTests,
  readTestTimings,
} from "./test-suite-files.mjs";

const options = process.argv.slice(2);
if (options.length === 1 && options[0] === "--check-ownership") {
  checkTrackedTestOwnership();
  console.log("All tracked tests belong to exactly one CI suite.");
  process.exit(0);
}
const shardOptions = options.filter(option => option.startsWith("--test-shard="));
if (shardOptions.length > 1) throw new Error("Specify exactly one test shard");
let files = discoverTestFiles();
if (shardOptions.length) {
  const match = /^--test-shard=([1-9]\d*)\/([1-9]\d*)$/.exec(shardOptions[0]);
  if (!match || Number(match[1]) > Number(match[2])) throw new Error("Invalid test shard");
  const shard = Number(match[1]), count = Number(match[2]);
  const resourceOverhead = process.platform === "win32" && files.includes("lib/shell-runtime.test.mjs") ? WINDOWS_SHARD_ONE_OVERHEAD_MS : 0;
  const bins = partitionTests(files, count, await readTestTimings(), resourceOverhead);
  files = bins[shard - 1].files;
  console.log(`Balanced shard ${shard}/${count}: ${files.length} files, estimated ${Math.round(bins[shard - 1].ms / 1000)}s including shard-specific checks`);
}
// An empty partition must not cause Node to discover and rerun the whole suite.
if (!files.length) process.exit(0);

const forwardedOptions = options.filter(option => !option.startsWith("--test-shard="));
const explicitConcurrency = forwardedOptions.some(option => option === "--test-concurrency" || option.startsWith("--test-concurrency="));
const { PIORA_TEST_TIMINGS_FILE: timingFile, ...baseTestEnvironment } = process.env;
const reporterUrl = new URL("./test-file-timing-reporter.mjs", import.meta.url).href;
const preloadUrl = new URL("./test-fast-preload.mjs", import.meta.url).href;

async function startSharedBrowserServer(selectedFiles) {
  if (process.env.PIORA_DISABLE_SHARED_BROWSER === "1") return null;
  if (!selectedFiles.some(isBrowserTestFile)) return null;
  try {
    const { chromium } = await import("playwright-core");
    const channel = process.platform === "win32" ? "msedge" : "chromium";
    const server = await chromium.launchServer({ channel, headless: true });
    return { server, wsEndpoint: server.wsEndpoint(), channel };
  } catch {
    return null;
  }
}

function runBatch(batchFiles, concurrency, env, batchTimingFile, extraNodeArgs) {
  return new Promise((resolveRun, rejectRun) => {
    const reporterOptions = batchTimingFile ? [
      "--test-reporter=tap",
      "--test-reporter-destination=stdout",
      `--test-reporter=${reporterUrl}`,
      `--test-reporter-destination=${batchTimingFile}`,
    ] : [];
    // Node only interprets test-runner options before the first file pattern.
    // npm appends forwarded flags, so keep them ahead of the complete suite here.
    const args = [
      ...extraNodeArgs,
      "--test",
      ...(concurrency ? [`--test-concurrency=${concurrency}`] : []),
      ...reporterOptions,
      ...forwardedOptions,
      ...batchFiles,
    ];
    const child = spawn(process.execPath, args, { stdio: "inherit", windowsHide: true, env });
    child.once("error", rejectRun);
    child.once("exit", (code) => resolveRun(code ?? 1));
  });
}

const cpuCount = typeof availableParallelism === "function" ? availableParallelism() : 4;
const parallelConcurrency = Math.min(4, Math.max(2, cpuCount));
// Keep browser files at concurrency=1 against the warm shared Chromium server so
// layout, scroll-timer, and SwiftShader WebGL tests never contend on 4-vCPU runners.
const browserConcurrency = 1;

const batches = explicitConcurrency
  ? [{ name: "all", files, concurrency: null, useSharedBrowser: false }]
  : (() => {
    const { parallel, browser, serial } = classifyTestFiles(files);
    return [
      ...(parallel.length ? [{ name: "parallel", files: parallel, concurrency: parallelConcurrency, useSharedBrowser: false }] : []),
      ...(browser.length ? [{ name: "browser", files: browser, concurrency: browserConcurrency, useSharedBrowser: true }] : []),
      ...(serial.length ? [{ name: "serial", files: serial, concurrency: 1, useSharedBrowser: false }] : []),
    ];
  })();

// Ensure Electron's lazy binary installer completes once before parallel test
// workers spawn, preventing concurrent extractions into node_modules/electron/dist.
if (batches.some((batch) => (batch.concurrency ?? 1) > 1)) {
  try {
    createRequire(import.meta.url)("electron");
  } catch {
    // Allow non-Electron environments or minimal fixtures to proceed normally.
  }
}

const sharedBrowser = batches.some((batch) => batch.useSharedBrowser)
  ? await startSharedBrowserServer(files)
  : null;
const timingTempDir = timingFile && batches.length > 1 ? mkdtempSync(join(tmpdir(), "piora-timings-")) : null;
const mergedTimings = {};
let exitCode = 0;

try {
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index];
    const batchTimingFile = timingFile
      ? (timingTempDir ? join(timingTempDir, `batch-${index}.json`) : timingFile)
      : null;
    const usePool = Boolean(sharedBrowser && batch.useSharedBrowser);
    const batchEnv = usePool
      ? {
        ...baseTestEnvironment,
        PIORA_SHARED_BROWSER_WS_ENDPOINT: sharedBrowser.wsEndpoint,
        PIORA_SHARED_BROWSER_CHANNEL: sharedBrowser.channel,
      }
      : baseTestEnvironment;
    const extraNodeArgs = usePool ? [`--import=${preloadUrl}`] : [];
    const code = await runBatch(batch.files, batch.concurrency, batchEnv, batchTimingFile, extraNodeArgs);
    if (code !== 0 && exitCode === 0) exitCode = code;
    if (timingTempDir && batchTimingFile) {
      try {
        const parsed = JSON.parse(readFileSync(batchTimingFile, "utf8"));
        Object.assign(mergedTimings, parsed.files ?? {});
      } catch {
        // Preserve partial timing data even if a batch aborted early.
      }
    }
  }
  if (timingFile && timingTempDir) {
    const sorted = Object.fromEntries(Object.entries(mergedTimings).sort(([a], [b]) => a.localeCompare(b, "en")));
    writeFileSync(timingFile, JSON.stringify({ files: sorted }, null, 2) + "\n");
  }
} finally {
  if (timingTempDir) rmSync(timingTempDir, { recursive: true, force: true });
  if (sharedBrowser) await sharedBrowser.server.close().catch(() => {});
}

process.exitCode = exitCode;
