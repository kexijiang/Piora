import test from "node:test";
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { verifyStagedPortableExtractor } from "../scripts/stage-portable-extractor.mjs";
import { verifyPortableRuntime } from "../scripts/verify-portable-runtime.mjs";
const require = createRequire(import.meta.url);
const { createPayloadManifest, verifyPayload, preparePublication } = require("../scripts/portable-payload.cjs");
const run = promisify(execFile);
const version = "0.0.0-test.1";
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "piora-payload-test-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(root, "source");
  await mkdir(join(source, "resources"), { recursive: true });
  await writeFile(join(source, "Piora.exe"), "executable before final resource editing");
  await writeFile(join(source, "resources", "media.mp4"), "startup video bytes");
  return { root, source };
}
test("NSIS artifact hook hashes the finalized executable and signed elevation helper once", async t => {
  const { root, source } = await fixture(t);
  const hook = require("../scripts/electron-portable-payload.cjs");
  const { CopyElevateHelper } = require("app-builder-lib/out/targets/nsis/nsisUtil.js");
  await mkdir(join(root, "build"));
  const helperSource = join(root, "upstream-elevate.exe");
  await writeFile(helperSource, "upstream helper");
  let signatures = 0;
  const packager = { projectDir: root, appInfo: { version, productFilename: "Piora" },
    signIf: async file => { signatures++; await writeFile(file, "signed helper"); } };
  const helper = new CopyElevateHelper();
  helper.resolve = async () => helperSource;
  const packageHelper = { elevateHelper: helper };
  const cacheKey = differentialAware => JSON.stringify({ format: "7z", differentialAware, storeAsar: false, excluded: [], elevate: true, blockmap: false });
  const targets = ["nsis", "portable"].map(name => ({ name, packager, options: {}, packageHelper,
    appPackageCacheKey: cacheKey(name === "nsis"), buildAppPackage: async () => {} }));
  hook.registerPayloadContext({ electronPlatformName: "win32", arch: 1, appOutDir: source,
    packager, targets,
  });
  await writeFile(join(source, "Piora.exe"), "FINAL resource editing and signing bytes");
  await Promise.all([hook({ targetPresentableName: "nsis" }), hook({ targetPresentableName: "portable" })]);
  assert.equal(signatures, 1);
  assert.equal(await readFile(join(source, "resources/elevate.exe"), "utf8"), "signed helper");
  for (const target of targets) await helper.addToArchive("unused", target, "7z", {}, source);
  const manifest = join(root, "build/portable-payload-x64.json");
  assert.equal((await verifyPayload(source, manifest, version)).files.length, 3);
  await writeFile(join(source, "Piora.exe"), "changed after manifest");
  await hook.afterAllArtifactBuild();
  await assert.rejects(verifyPayload(source, manifest, version), /missing, altered/);
});

test("installer and portable share one differential-aware archive even when portable requests it first", async t => {
  const { root, source } = await fixture(t);
  const { AppPackageHelper } = require("app-builder-lib/out/targets/nsis/nsisUtil.js");
  const { reuseInstallerArchive } = require("../scripts/electron-portable-payload.cjs");
  const helper = new AppPackageHelper(null);
  let builds = 0;
  const base = { format: "7z", storeAsar: false, elevate: true, blockmap: false };
  const installer = { name: "nsis", packageHelper: helper, archs: new Map([[1, source]]),
    appPackageCacheKey: JSON.stringify({ ...base, differentialAware: true, excluded: [] }),
    buildAppPackage: async () => { builds++; return { fileInfo: { path: join(root, "payload.7z") }, storedMemberFiles: [] }; } };
  const portable = { name: "portable", packageHelper: helper, archs: new Map([[1, source]]),
    appPackageCacheKey: JSON.stringify({ ...base, differentialAware: false, excluded: null }),
    buildAppPackage: async () => { throw new Error("portable built a duplicate archive"); } };
  reuseInstallerArchive([installer, portable]);
  const [first, second] = await Promise.all([helper.packArch(1, portable), helper.packArch(1, installer)]);
  assert.equal(builds, 1);
  assert.equal(first.fileInfo.path, second.fileInfo.path);
  const incompatible = { ...portable, appPackageCacheKey: JSON.stringify({ ...base, format: "zip", differentialAware: false, excluded: null }) };
  assert.throws(() => reuseInstallerArchive([installer, incompatible]), /separate payloads/);
});

test("NSIS payload staging respects both Windows signing disable options", async t => {
  const hookPath = require.resolve("../scripts/electron-portable-payload.cjs");
  const { CopyElevateHelper } = require("app-builder-lib/out/targets/nsis/nsisUtil.js");
  for (const option of ["signAndEditExecutable", "signExecutable"]) {
    // The build hook intentionally retains one context per process. Each case
    // models a fresh electron-builder invocation and therefore needs a fresh module.
    delete require.cache[hookPath];
    const hook = require(hookPath);
    const { root, source } = await fixture(t);
    await mkdir(join(root, "build"));
    const helperSource = join(root, "upstream-elevate.exe");
    await writeFile(helperSource, "unsigned helper");
    const packager = { projectDir: root, appInfo: { version, productFilename: "Piora" },
      platformSpecificBuildOptions: { [option]: false }, signIf: async () => { throw new Error("signing was disabled"); } };
    const helper = new CopyElevateHelper();
    helper.resolve = async () => helperSource;
    const target = { name: "nsis", packager, options: {}, packageHelper: { elevateHelper: helper } };
    hook.registerPayloadContext({ electronPlatformName: "win32", arch: 1, appOutDir: source, packager, targets: [target] });
    await hook({ targetPresentableName: "nsis" });
    assert.equal(await readFile(join(source, "resources/elevate.exe"), "utf8"), "unsigned helper");
    await verifyPayload(source, join(root, "build/portable-payload-x64.json"), version);
  }
});

test("directory-only builds generate the final payload manifest through the configured after-all hook", async t => {
  const { root, source } = await fixture(t);
  const hook = require("../scripts/electron-portable-payload.cjs");
  const { resolveFunction } = require("app-builder-lib/out/util/resolve.js");
  const { createTargets } = require("app-builder-lib/out/targets/targetFactory.js");
  const { WinPackager } = require("app-builder-lib");
  // Use the installed builder's Windows target mapper: unlike the common
  // factory, it drops "dir" rather than returning a NoOpTarget.
  const targets = createTargets(new Map(), ["dir"], root, {
    defaultTarget: ["nsis"], createTargets: WinPackager.prototype.createTargets,
  });
  assert.deepEqual(targets, []);
  const config = require("js-yaml").load(await readFile(resolve("desktop/electron-builder.yml"), "utf8"));
  const finalize = await resolveFunction("commonjs", resolve("desktop", config.afterAllArtifactBuild), "afterAllArtifactBuild", resolve("."));
  assert.equal(finalize, hook.afterAllArtifactBuild);
  await mkdir(join(root, "build"));
  hook.registerPayloadContext({ electronPlatformName: "win32", arch: 1, appOutDir: source,
    packager: { projectDir: root, appInfo: { version, productFilename: "Piora" } }, targets,
  });
  const manifest = join(root, "build/portable-payload-x64.json");
  await assert.rejects(readFile(manifest), { code: "ENOENT" });
  await writeFile(join(source, "Piora.exe"), "FINAL unsigned directory executable");
  assert.deepEqual(await finalize(), []);
  assert.equal((await verifyPayload(source, manifest, version)).files.length, 2);
  await assert.rejects(stat(join(source, "resources/elevate.exe")), { code: "ENOENT" });
  await writeFile(join(source, "Piora.exe"), "tampered after directory build");
  await finalize();
  await assert.rejects(verifyPayload(source, manifest, version), /missing, altered/);
});
test("cold verification rejects missing, altered and extra files before publishing ready", async t => {
  const { root, source } = await fixture(t);
  const manifest = join(root, "manifest.json");
  await writeFile(manifest, await createPayloadManifest(source, { version, executable: "Piora.exe" }));
  const destination = join(root, "cache");
  const staging = `${destination}.pending-123`;
  await rename(source, staging);
  await mkdir(destination);
  await writeFile(join(destination, "old.txt"), "not removed before validation");
  const payloadFile = join(staging, "resources/media.mp4");
  for (const mode of ["missing", "altered", "extra"]) {
    if (mode === "missing") await rm(payloadFile);
    if (mode === "altered") await writeFile(payloadFile, "altered");
    if (mode === "extra") { await writeFile(payloadFile, "startup video bytes"); await writeFile(join(staging, "unexpected"), "extra"); }
    await assert.rejects(preparePublication(staging, destination, manifest, version), /missing, altered/);
    await assert.rejects(stat(join(staging, ".piora-runtime-ready")), { code: "ENOENT" });
    assert.equal(await readFile(join(destination, "old.txt"), "utf8"), "not removed before validation");
  }
  await rm(join(staging, "unexpected"));
  await preparePublication(staging, destination, manifest, version);
  await assert.rejects(stat(destination), { code: "ENOENT" });
  await rename(staging, destination);
  assert.equal(await readFile(join(destination, ".piora-runtime-ready"), "utf8"), version);
  await verifyPayload(destination, manifest, version, { allowReady: true });
});
test("publication refuses unrelated destination paths", async t => {
  const { root, source } = await fixture(t);
  await assert.rejects(preparePublication(source, dirname(root), "unused", version), /Unsafe portable/);
});

test("Electron Node mode verifies physical ASAR bytes and still rejects tampering", { timeout: 30000 }, async t => {
  const { root, source } = await fixture(t);
  const { createPackage } = require("@electron/asar");
  const archiveSource = join(root, "archive-source");
  await mkdir(archiveSource);
  await writeFile(join(archiveSource, "example.txt"), "contents inside the archive");
  await createPackage(archiveSource, join(source, "resources", "app.asar"));
  const manifest = join(root, "manifest.json");
  await writeFile(manifest, await createPayloadManifest(source, { version, executable: "Piora.exe" }));
  const probe = join(root, "probe.cjs");
  await writeFile(probe, `const assert=require('node:assert/strict');
    assert.ok(process.versions.electron,'probe must run in Electron');
    assert.equal(require('node:fs').lstatSync(process.argv[3]+'/resources/app.asar').isDirectory(),true,'exercise the virtual ASAR filesystem');
    require(process.argv[2]).verifyPayload(process.argv[3],process.argv[4],process.argv[5]).then(()=>console.log('physical-payload-ok')).catch(error=>{console.error(error.message);process.exitCode=1});`);
  const args = [probe, resolve("scripts/portable-payload.cjs"), source, manifest, version];
  const options = { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true, timeout: 20000 };
  assert.match((await run(require("electron"), args, options)).stdout, /physical-payload-ok/);
  assert.equal((await verifyPortableRuntime(source, version, { executable: require("electron"), timeoutMs: 20000 })).files, 3);
  const archive = join(source, "resources", "app.asar");
  await writeFile(archive, Buffer.concat([await readFile(archive), Buffer.from("tampered")]));
  await assert.rejects(run(require("electron"), args, options), error => /missing, altered/.test(error.stderr));
});

test("Windows package gates exercise the real Electron portable manifest verifier", async () => {
  const { load } = require("js-yaml");
  for (const [file, jobName] of [["ci.yml", "windows-package-validation"]]) {
    const workflow = load(await readFile(resolve(".github", "workflows", file), "utf8"));
    const gate = workflow.jobs[jobName].steps.find(step => step.run?.includes("verify-portable-runtime.mjs"));
    assert.ok(gate, `${file} must verify with packaged Electron`);
    assert.match(gate.run, /desktop\/release\/win-unpacked/);
    assert.equal(gate.if, undefined);
    assert.notEqual(gate["continue-on-error"], true);
  }
  const stable = load(await readFile(resolve(".github/workflows/release.yml"), "utf8"));
  const stableGate = stable.jobs["windows-build"].steps.find(step => /^node scripts\/verify-preview-artifacts\.mjs$/m.test(step.run ?? ""));
  assert.ok(stableGate, "stable must run the complete shared Electron payload acceptance");
  assert.equal(stableGate.if, undefined);
  assert.notEqual(stableGate["continue-on-error"], true);
  const preview = load(await readFile(resolve(".github/workflows/harmony-preview.yml"), "utf8"));
  assert.ok(preview.jobs["windows-preview"].steps.some(step => step.run === "node scripts/verify-preview-artifacts.mjs"));
  const parallelVerifier = await readFile(resolve("scripts/verify-preview-artifacts.mjs"), "utf8");
  assert.match(parallelVerifier, /scripts\/verify-portable-runtime\.mjs/);
  assert.match(parallelVerifier, /join\(releaseRoot, "win-unpacked"\)/);
});
test("real pinned 7za preserves Unicode, spaces and paths longer than MAX_PATH", { skip: !process.env.PIORA_TEST_7ZA }, async t => {
  const executable = resolve(process.env.PIORA_TEST_7ZA);
  await verifyStagedPortableExtractor(dirname(executable));
  const { root, source } = await fixture(t);
  const relative = join("resources", "中文 空格 " + "a".repeat(55), "b".repeat(70), "c".repeat(70), "数据库.sqlite");
  const longFile = join(source, relative);
  assert.ok(longFile.length > 260);
  await mkdir(dirname(longFile), { recursive: true });
  await writeFile(longFile, Buffer.from("SQLite format 3\0long path bytes"));
  const manifest = join(root, "manifest.json");
  await writeFile(manifest, await createPayloadManifest(source, { version, executable: "Piora.exe" }));
  const archive = join(root, "fixture.7z");
  await run(executable, ["a", archive, ".", "-mx=1"], { cwd: source, windowsHide: true });
  const destination = join(root, "中文 cache with spaces");
  const staging = `${destination}.pending-789`;
  await run(executable, ["x", archive, `-o${staging}`, "-y", "-aoa"], { windowsHide: true });
  assert.deepEqual(await readFile(join(staging, relative)), await readFile(longFile));
  await verifyPayload(staging, manifest, version);
  await writeFile(join(staging, relative), "tamper");
  await assert.rejects(preparePublication(staging, destination, manifest, version), /missing, altered/);
  await rm(join(staging, relative));
  await assert.rejects(preparePublication(staging, destination, manifest, version), /missing, altered/);
  await copyFile(longFile, join(staging, relative));
  await run(process.execPath, [resolve("scripts/portable-payload.cjs"), "prepare", staging, destination, manifest, version], { windowsHide: true });
  await rename(staging, destination);
  assert.equal(await readFile(join(destination, ".piora-runtime-ready"), "utf8"), version);
});
