import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { patchPiSourceProfile, verifyPiSourceProfile } from "../scripts/pi-source-profile.mjs";
import { originalBashSource } from "../scripts/pi-windows-bash-patch.mjs";
import { verifyPiEmbeddedDependencies } from "../scripts/verify-pi-embedded-dependencies.mjs";
import { collectRuntimeDependencyAssets } from "../scripts/stage-standalone.mjs";
import { verifyPackagedNativePiRuntime } from "../scripts/verify-packaged-web.mjs";

test("official unbundled Pi preserves public entries, isolated dependencies and strict integrity", async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-pi-source-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = resolve("node_modules/@earendil-works/pi-coding-agent");
  const assets = await collectRuntimeDependencyAssets([original], process.cwd(), root);
  for (const asset of assets) await cp(asset.source, asset.destination, {
    recursive: true, filter: path => !path.split(/[\\/]/).includes(".bin"),
  });
  const sdk = join(root, "node_modules/@earendil-works/pi-coding-agent");
  assert.deepEqual(await verifyPiSourceProfile(root), { version: "1.10.0", effectiveUndici: "8.14.1", sourceFiles: 1077 });
  assert.equal((await patchPiSourceProfile(root)).reason, "already-patched");
  const bashPath = join(sdk, 'dist/core/tools/bash.js');
  const patchedBash = await readFile(bashPath, 'utf8');
  await writeFile(bashPath, originalBashSource(patchedBash));
  await assert.rejects(verifyPiSourceProfile(root), /Missing reviewed Pi Windows Bash cancellation patch/);
  assert.equal((await patchPiSourceProfile(root)).patched, true);
  assert.equal(await readFile(bashPath, 'utf8'), patchedBash);
  await writeFile(bashPath, patchedBash.replace("'ps.exe'", "'unreviewed.exe'"));
  await assert.rejects(verifyPiSourceProfile(root), /Unexpected Piora Bash cleanup helper/);
  await assert.rejects(patchPiSourceProfile(root), /Unexpected Piora Bash cleanup helper/);
  await writeFile(bashPath, patchedBash);
  assert.deepEqual(await verifyPiEmbeddedDependencies(root), []);
  assert.deepEqual(await verifyPackagedNativePiRuntime(root), {
    nativeFactories: 3, publicExports: ["createMcpExtension", "createCodemodeExtension", "createToolSearchExtension", "createAgentSessionServices", "createAgentSessionFromServices", "SessionManager", "SettingsManager", "ProjectTrustStore"],
    isolatedCodemode: true, localStdioMcp: true, modelGlobals: true, nestedPipeline: true,
  });
  for (const name of ["cli.js", "rpc-entry.js"]) {
    const child = spawnSync(process.execPath, [join(sdk, "dist/bundle", name), "--version"], {
      cwd: root, env: { ...process.env, PI_CODING_AGENT_DIR: join(root, "agent") }, encoding: "utf8", timeout: 30_000,
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), "1.10.0");
  }
  const probe = join(root, "isolated-sdk-probe.mjs");
  await writeFile(probe, `
    import * as publicSdk from './node_modules/@earendil-works/pi-coding-agent/dist/index.js';
    import * as launcherSdk from './node_modules/@earendil-works/pi-coding-agent/dist/bundle/index.js';
    import {createRequire} from 'node:module';
    import {getQuickJSWasmPath,getCodemodeWorkerSpecifier} from './node_modules/@earendil-works/pi-coding-agent/dist/config.js';
    import {existsSync} from 'node:fs';
    import {CodemodeSandbox,loadQuickJSWasm} from '@earendil-works/pi-codemode';
    if (Object.keys(publicSdk).join()!==Object.keys(launcherSdk).join()) throw Error('SDK exports changed');
    if (!existsSync(getQuickJSWasmPath()) || getCodemodeWorkerSpecifier()!==undefined) throw Error('Worker profile changed');
    const require=createRequire(import.meta.url);
    const manifest=require(require.resolve('undici/package.json'));
    if(manifest.version!=='8.14.1') throw Error('Wrong effective Undici');
    const sandbox=new CodemodeSandbox({wasm:loadQuickJSWasm(getQuickJSWasmPath()),workerUrl:getCodemodeWorkerSpecifier()});
    try {
      const result=await sandbox.execute('text("ISOLATED_CODEMODE_OK");');
      if(!result.ok || !JSON.stringify(result).includes('ISOLATED_CODEMODE_OK')) throw Error('Isolated codemode worker failed: '+JSON.stringify(result));
    } finally { await sandbox.close(); }
    console.log('SDK, WASM and dependency resolution verified');
  `);
  const child = spawnSync(process.execPath, [probe], { cwd: root, env: { ...process.env, PI_CODING_AGENT_DIR: join(root, "agent") }, encoding: "utf8", timeout: 30_000 });
  assert.equal(child.status, 0, child.stderr);
  const manifest = join(sdk, "package.json");
  const manifestBytes = await readFile(manifest);
  // Even semantically equivalent JSON must fail the exact-byte certificate.
  await writeFile(manifest, Buffer.concat([manifestBytes, Buffer.from("\n")]));
  await assert.rejects(verifyPiSourceProfile(root), /Unexpected Pi package manifest/);
  await assert.rejects(patchPiSourceProfile(root), /Unexpected Pi package manifest/);
  await writeFile(manifest, manifestBytes);
  const entry = join(sdk, "dist/bundle/cli.js");
  const bytes = await readFile(entry);
  await writeFile(entry, Buffer.concat([bytes, Buffer.from("// unreviewed\n")]));
  await assert.rejects(patchPiSourceProfile(root), /Unexpected Pi source launcher/);
  await writeFile(entry, bytes);
  const source = join(sdk, "dist/core/http-dispatcher.js");
  const official = await readFile(source);
  await writeFile(source, Buffer.concat([official, Buffer.from("// changed\n")]));
  await assert.rejects(verifyPiSourceProfile(root), /differs from the verified official/);
  await writeFile(source, official);
  const extraSource = join(sdk, "dist/unreviewed.js");
  await writeFile(extraSource, "export const injected = true;\n");
  await assert.rejects(verifyPiSourceProfile(root), /differs from the verified official/);
  await assert.rejects(patchPiSourceProfile(root), /differs from the verified official/);
  await rm(extraSource);
  await rm(source);
  await assert.rejects(verifyPiSourceProfile(root), /differs from the verified official/);
  await writeFile(source, official);
  const linkedSource = join(sdk, "dist/linked-source");
  await symlink(join(sdk, "dist/core"), linkedSource, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(verifyPiSourceProfile(root), /refuses a symlink/);
  await assert.rejects(patchPiSourceProfile(root), /refuses a symlink/);
  await rm(linkedSource);
  assert.equal((await verifyPiSourceProfile(root)).sourceFiles, 1077);
  await writeFile(join(sdk, "dist/bundle/unreviewed.js"), 'var embedded={"node_modules/undici/index.js"(exports,module){}};');
  await assert.rejects(verifyPiEmbeddedDependencies(root), /Unverified embedded Undici/);
  await rm(join(sdk, "dist/bundle/unreviewed.js"));
  await rm(entry);
  await symlink(join(sdk, "dist/core"), entry, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(verifyPiSourceProfile(root), /Unexpected Pi source launcher/);
});
