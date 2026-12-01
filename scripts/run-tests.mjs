import { spawn } from "node:child_process";
import { WINDOWS_SHARD_ONE_OVERHEAD_MS, checkTrackedTestOwnership, discoverTestFiles, partitionTests, readTestTimings } from "./test-suite-files.mjs";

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

const { PIORA_TEST_TIMINGS_FILE: timingFile, ...testEnvironment } = process.env;
const reporterOptions = timingFile ? [
  "--test-reporter=tap",
  "--test-reporter-destination=stdout",
  `--test-reporter=${new URL("./test-file-timing-reporter.mjs", import.meta.url).href}`,
  `--test-reporter-destination=${timingFile}`,
] : [];

// Node only interprets test-runner options before the first file pattern.
// npm appends forwarded flags, so keep them ahead of the complete suite here.
const child = spawn(process.execPath, [
  "--test",
  "--test-concurrency=1",
  ...reporterOptions,
  ...options.filter(option => !option.startsWith("--test-shard=")),
  ...files,
], { stdio: "inherit", windowsHide: true, env: testEnvironment });

child.once("error", error => {
  console.error(error);
  process.exitCode = 1;
});
child.once("exit", (code) => { process.exitCode = code ?? 1; });
