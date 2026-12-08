import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { WINDOWS_SHARD_ONE_OVERHEAD_MS, WINDOWS_TEST_SHARD_COUNT, checkTrackedTestOwnership, classifyTestFiles, discoverTestFiles, isBrowserTestFile, partitionTests, readTestTimings, verifyTestOwnership } from "../scripts/test-suite-files.mjs";

const runner = fileURLToPath(new URL("../scripts/run-tests.mjs", import.meta.url));

test("forwarded shard flags partition the entire suite exactly once and preserve test failures", t => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.test, "node scripts/run-tests.mjs");
  const root = mkdtempSync(join(tmpdir(), "piora-test-shards-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // This is a standalone CLI probe, not a recursive invocation of this test.
  const testEnvironment = { ...process.env };
  delete testEnvironment.NODE_TEST_CONTEXT;
  const names = [];
  const testFiles = [];
  for (const directory of ["components", "components/workspace", "hooks", "lib", "lib/i18n", "lib/harmony/log-library/tests", "app/api/sessions"]) {
    mkdirSync(join(root, directory), { recursive: true });
    for (let index = 0; index < 2; index += 1) {
      const name = `fixture-${directory.replaceAll("/", "-")}-${index}`;
      names.push(name);
      testFiles.push(`${directory}/${index}.test.mjs`);
      writeFileSync(join(root, directory, `${index}.test.mjs`), `import test from 'node:test';test(${JSON.stringify(name)},()=>{});`);
    }
  }
  for (const directory of ["website/tests", "lib/fixtures", "lib/node_modules", "desktop/dist", "desktop/release"]) {
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, directory, "excluded.test.mjs"), "throw new Error('wrong suite');");
  }
  const run = (...args) => spawnSync(process.execPath, [runner, "--test-reporter=tap", ...args], {
    cwd: root, env: testEnvironment, encoding: "utf8", windowsHide: true, timeout: 30_000,
  });
  const seen = [];
  for (let shard = 1; shard <= 3; shard += 1) {
    const result = run(`--test-shard=${shard}/3`);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const selected = [...result.stdout.matchAll(/^# Subtest: (fixture-.*)$/gm)].map(match => match[1].trim());
    assert.ok(selected.length > 0 && selected.length < names.length, `shard ${shard} must execute a proper subset: ${result.stdout}\n${result.stderr}`);
    seen.push(...selected);
  }
  assert.deepEqual(seen.sort(), names.sort(), "each application file runs once, including nested tests");
  const timingFile = join(root, "test-file-timings.json");
  const withTimings = () => spawnSync(process.execPath, [runner], {
    cwd: root, env: { ...testEnvironment, PIORA_TEST_TIMINGS_FILE: timingFile },
    encoding: "utf8", windowsHide: true, timeout: 30_000,
  });
  const full = withTimings();
  assert.equal(full.status, 0, full.stderr || full.stdout);
  assert.equal([...full.stdout.matchAll(/^# Subtest: fixture-/gm)].length, names.length);
  const { files: recordedTimings } = JSON.parse(readFileSync(timingFile, "utf8"));
  assert.deepEqual(Object.keys(recordedTimings).sort(), testFiles.sort());
  assert.ok(Object.values(recordedTimings).every(ms => Number.isInteger(ms) && ms > 0));
  writeFileSync(join(root, "lib", "failure.test.mjs"), "import test from 'node:test';test('fixture-failure',()=>{throw new Error('expected failure')});");
  const failed = withTimings();
  assert.equal(failed.status, 1, "the launcher must propagate failures to CI");
  assert.match(failed.stdout, /expected failure/);
});

test("every tracked test has a suite; neither missing nor duplicate ownership passes", () => {
  checkTrackedTestOwnership();
  const route = "app/api/example/route.test.mjs";
  const website = "website/tests/content.test.mjs";
  assert.doesNotThrow(() => verifyTestOwnership([route, website], [route], [website]));
  assert.throws(() => verifyTestOwnership([route, website], [], [website]), { message: /app\/api\/example/ });
  assert.throws(() => verifyTestOwnership([route, website], [route, website], [website]), { message: /website\/tests/ });
  assert.throws(() => verifyTestOwnership(["lib/new.test.ts"], [], []), { message: /lib\/new\.test\.ts/ });
});

test("balanced shards retain every real test file exactly once and reserve Shell resource time", async () => {
  const files = discoverTestFiles();
  const timings = await readTestTimings();
  const bins = partitionTests(files, WINDOWS_TEST_SHARD_COUNT, timings);
  assert.deepEqual(bins.flatMap(bin => bin.files).sort(), files);
  assert.equal(new Set(bins.flatMap(bin => bin.files)).size, files.length);
  assert.ok(files.includes("scripts/harmony-native-encoder-lifecycle.test.mjs"));
  assert.ok(files.includes("scripts/verify-harmony-mirror-device.test.mjs"));
  assert.deepEqual(partitionTests(files, WINDOWS_TEST_SHARD_COUNT, timings), bins, "partial tag fallback must use identical partitions");
  const totals = bins.map(bin => bin.ms);
  assert.ok(Math.max(...totals) - Math.min(...totals) <= 1000, JSON.stringify(totals));
  const withoutOverhead = partitionTests(bins[0].files, 1, timings, 0)[0].ms;
  assert.equal(bins[0].ms - withoutOverhead, WINDOWS_SHARD_ONE_OVERHEAD_MS);
  const unmeasured = partitionTests(["lib/new.test.mjs", "lib/new-browser.test.mjs"], 2, {}, 0);
  assert.deepEqual(unmeasured[0].files, ["lib/new-browser.test.mjs"]);
  assert.ok(unmeasured[0].ms > unmeasured[1].ms);

  const classified = classifyTestFiles(files);
  const allClassified = [...classified.parallel, ...classified.browser, ...classified.serial].sort();
  assert.deepEqual(allClassified, files, "classification must partition every tracked test exactly once");
  assert.ok(classified.parallel.length > 0 && classified.browser.length > 0 && classified.serial.length > 0);
  assert.ok(classified.browser.every(isBrowserTestFile));
  assert.ok(classified.serial.includes("lib/character-wallpaper-browser.test.mjs"));
  assert.ok(classified.serial.includes("lib/shell-runtime.test.mjs"));
  assert.ok(classified.serial.includes("lib/harmony-log-download-browser.test.mjs"));
  assert.ok(classified.serial.includes("lib/session-history-browser.test.mjs"));
});
