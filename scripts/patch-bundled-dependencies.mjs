#!/usr/bin/env node

import { createHash } from "node:crypto";
import { cp, lstat, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { patchPiSourceProfile } from "./pi-source-profile.mjs";
import { patchSharpElectronLinux } from "./patch-sharp-electron-linux.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function assertInside(parent, child, label) {
  const childRelativePath = relative(parent, child);
  if (
    !childRelativePath
    || childRelativePath === ".."
    || childRelativePath.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)
    || isAbsolute(childRelativePath)
  ) {
    throw new Error(`${label} escapes the expected directory: ${child}`);
  }
}

async function readPackage(path) {
  return JSON.parse(await readFile(join(path, "package.json"), "utf8"));
}

async function patchBundledPackage({
  root,
  sourceRoot,
  packageName,
  patchedVersion,
  acceptedBundledVersions,
}) {
  const modulesRoot = join(root, "node_modules");
  const sourceModulesRoot = join(sourceRoot, "node_modules");
  const source = join(sourceModulesRoot, packageName);
  const targetParent = join(
    modulesRoot,
    "@earendil-works",
    "pi-coding-agent",
    "node_modules",
  );
  const target = join(targetParent, packageName);

  assertInside(sourceModulesRoot, source, "Patch source");
  assertInside(modulesRoot, target, "Patch target");

  const [sourceEntry, targetEntry] = await Promise.all([
    lstat(source),
    lstat(target).catch((error) => error?.code === "ENOENT" ? undefined : Promise.reject(error)),
  ]);
  if (!sourceEntry.isDirectory() || sourceEntry.isSymbolicLink()) {
    throw new Error(`Expected a real directory at ${source}`);
  }
  const sourcePackage = await readPackage(source);
  if (sourcePackage.name !== packageName || sourcePackage.version !== patchedVersion) {
    throw new Error(
      `Expected locked ${packageName} ${patchedVersion}, found ${sourcePackage.name}@${sourcePackage.version}`,
    );
  }
  if (!targetEntry) {
    // Pi >=1.0.1 hoists these packages after removing its shrinkwrap. The
    // absence of a nested copy must not skip validation of the patch source.
    return { patched: false, reason: "bundled-copy-absent" };
  }
  if (!targetEntry.isDirectory() || targetEntry.isSymbolicLink()) {
    throw new Error(`Refusing to replace a non-directory or symlink at ${target}`);
  }

  const targetPackage = await readPackage(target);
  if (
    targetPackage.name !== packageName
    || !acceptedBundledVersions.has(targetPackage.version)
  ) {
    throw new Error(
      `Refusing to replace unexpected bundled package ${targetPackage.name}@${targetPackage.version}`,
    );
  }

  const [sourceModulesRealPath, targetModulesRealPath, sourceRealPath, targetParentRealPath] = await Promise.all([
    realpath(sourceModulesRoot),
    realpath(modulesRoot),
    realpath(source),
    realpath(targetParent),
  ]);
  assertInside(sourceModulesRealPath, sourceRealPath, "Resolved patch source");
  assertInside(targetModulesRealPath, targetParentRealPath, "Resolved patch target parent");

  if (targetPackage.version === patchedVersion) {
    return { patched: false, reason: "already-patched", version: patchedVersion };
  }

  const temporaryDirectory = await mkdtemp(
    join(targetParentRealPath, `.${packageName}-patch-`),
  );
  assertInside(targetParentRealPath, temporaryDirectory, "Patch temporary directory");
  try {
    await cp(source, temporaryDirectory, {
      recursive: true,
      dereference: false,
      // mkdtemp above guarantees a fresh unique destination, so errorOnExist
      // would only reject the directory mkdtemp just created (Node >=22.15
      // honours the option and makes every patch fail with EEXIST).
      force: false,
    });
    await rm(target, { recursive: true, force: false });
    await rename(temporaryDirectory, target);
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    throw error;
  }

  const installedPackage = await readPackage(target);
  if (installedPackage.name !== packageName || installedPackage.version !== patchedVersion) {
    throw new Error(`Bundled dependency patch verification failed at ${target}`);
  }
  return {
    patched: true,
    from: targetPackage.version,
    to: installedPackage.version,
  };
}

export async function patchBundledBraceExpansion(root = projectRoot, sourceRoot = root) {
  return patchBundledPackage({
    root,
    sourceRoot,
    packageName: "brace-expansion",
    // Retain strict guards for legacy/staged copies; Pi >=1.0.1 can hoist it.
    patchedVersion: "5.1.6",
    acceptedBundledVersions: new Set(["5.0.7", "5.0.9", "5.0.12", "5.0.13", "5.1.0", "5.1.2", "5.1.4", "5.1.6"]),
  });
}

export async function patchBundledUndici(root = projectRoot, sourceRoot = root) {
  return patchBundledPackage({
    root,
    sourceRoot,
    packageName: "undici",
    patchedVersion: "8.14.1",
    acceptedBundledVersions: new Set(["8.5.0", "8.9.0", "8.10.2", "8.12.2", "8.12.3", "8.12.4", "8.13.1", "8.14.0", "8.14.1"]),
  });
}

// node-forge 1.4.5 retains the canonical DER DigestInfo verification fix.
// Compared both integrity-locked archives. The public-key verification
// section is byte-identical to 1.4.4. Check the entire updated file below.
// Reviewed: https://github.com/digitalbazaar/forge/blob/v1.4.5/lib/rsa.js
export const NODE_FORGE_RSA_REVIEWED_SHA256 = "8e16bfec1e90ebdf93faeb9c043fcd8667a27e97bd20c897f005f2ae0336b52b";

// Keep the postinstall entry point, but verify rather than modify upstream code.
export async function patchNodeForgeDigestAlgorithm(root = projectRoot) {
  const packageRoot = join(root, "node_modules", "node-forge");
  const manifest = await readPackage(packageRoot);
  if (manifest.name !== "node-forge" || manifest.version !== "1.4.5") {
    throw new Error(`Review the node-forge upstream RSA fix after upgrading from 1.4.5; found ${manifest.name}@${manifest.version}`);
  }
  const source = await readFile(join(packageRoot, "lib", "rsa.js"));
  const digest = createHash("sha256").update(source).digest("hex");
  if (digest !== NODE_FORGE_RSA_REVIEWED_SHA256) {
    throw new Error("Installed node-forge does not contain the reviewed upstream canonical DigestInfo fix");
  }
  return { patched: false, reason: "upstream-fixed", version: manifest.version, sha256: digest };
}

export async function patchElectronBuilderWorkspaceCollector(root = projectRoot) {
  const packageRoot = join(root, "node_modules", "app-builder-lib");
  const packageManifest = await readPackage(packageRoot);
  if (packageManifest.name !== "app-builder-lib" || packageManifest.version !== "26.18.0") {
    throw new Error(
      `Expected locked app-builder-lib 26.18.0, found ${packageManifest.name}@${packageManifest.version}`,
    );
  }

  const collectorPath = join(packageRoot, "out", "util", "appFileCopier.js");
  const source = await readFile(collectorPath, "utf8");
  // 26.18's upstream validation accepts any ONE shared direct dependency, not
  // the complete desktop closure. A workspace-root tree can overlap on koffi
  // while omitting electron-updater, so retain the app-first disk traversal.
  const originalSha256 = "39472cb1e37cf13462ab8d298ad25e1c42bd4d18dff6765cfe3f3e7bdbc28840";
  const patchedSha256 = "f7ec419f1b195d06b4f90a9f6fe6d97988d3e3169315ccf4955223b89d7feabd";
  const digest = createHash("sha256").update(source).digest("hex");
  const packageManagerFirst = "const pmApproaches = [await packager.getPackageManager(), node_module_collector_1.PM.TRAVERSAL];";
  const traversalFirst = "const pmApproaches = [node_module_collector_1.PM.TRAVERSAL, await packager.getPackageManager()];";
  if (digest === patchedSha256 && source.includes(traversalFirst)) {
    return { patched: false, reason: "already-patched", version: packageManifest.version };
  }
  if (digest !== originalSha256) {
    throw new Error("Refusing to patch unexpected electron-builder 26.18.0 collector source.");
  }
  const occurrences = source.split(packageManagerFirst).length - 1;
  if (occurrences !== 1) {
    throw new Error(`Expected one electron-builder workspace collector hook, found ${occurrences}.`);
  }
  await writeFile(collectorPath, source.replace(packageManagerFirst, traversalFirst), "utf8");
  const verified = await readFile(collectorPath, "utf8");
  if (!verified.includes(traversalFirst) || verified.includes(packageManagerFirst)
    || createHash("sha256").update(verified).digest("hex") !== patchedSha256) {
    throw new Error("electron-builder workspace collector patch verification failed.");
  }
  return { patched: true, version: packageManifest.version };
}

// The assisted installer disables shortcut preservation for manual launches.
// Keep the upstream KeepShortcuts / executable checks on in-place upgrades.
export async function patchNsisShortcutRetention(root = projectRoot) {
  const packageRoot = join(root, "node_modules", "app-builder-lib");
  const { name, version } = await readPackage(packageRoot);
  if (name !== "app-builder-lib" || version !== "26.18.0") throw new Error("Review NSIS shortcut retention before upgrading electron-builder");
  const file = join(packageRoot, "templates", "nsis", "include", "installUtil.nsh");
  const original = '      StrCpy $isTryToKeepShortcuts "false"';
  const replacement = [
    '      Push $R0',
    '      ReadRegStr $R0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation',
    '      ${if} $R0 != "$INSTDIR"',
    '        StrCpy $isTryToKeepShortcuts "false"',
    '      ${endIf}',
    '      Pop $R0',
  ].join("\n");
  const source = await readFile(file, "utf8");
  const restored = source.replace(replacement, original);
  if (createHash("sha256").update(restored).digest("hex") !== "97bd546b5cd2aaf16b77bc9e2be8a18962dd74ab5c4d23b35b163ca89bf4dd2a"
      || restored.split(original).length !== 2) throw new Error("Unexpected NSIS shortcut retention template");
  if (source !== restored) return { patched: false, reason: "already-patched", version };
  await writeFile(file, source.replace(original, replacement), "utf8");
  return { patched: true, version };
}

export async function patchNodePtyShutdown(root = projectRoot) {
  const packageRoot = join(root, "node_modules", "node-pty");
  const manifest = await readPackage(packageRoot);
  if (manifest.version !== "1.1.0") throw new Error("Review node-pty shutdown patch when upgrading from 1.1.0");
  const file = join(packageRoot, "lib", "windowsPtyAgent.js");
  const source = await readFile(file, "utf8");
  const marker = "// Piora: drain even when a quiet ConPTY emits no final data (node-pty#887).";
  if (source.includes(marker)) return { patched: false, reason: "already-patched" };
  const before = "this._inSocket.destroy();\n                this._ptyNative.kill(this._pty, this._useConptyDll);";
  const normalized = source.replaceAll("\r\n", "\n");
  if (normalized.split(before).length !== 2) throw new Error("Unexpected node-pty shutdown implementation");
  await writeFile(file, normalized.replace(before, `${before}\n                ${marker}\n                this._conoutSocketWorker.dispose();`));
  return { patched: true, version: manifest.version };
}

async function main() {
  const patches = await Promise.all([
    patchBundledBraceExpansion().then((result) => ({ package: "brace-expansion", ...result })),
    patchBundledUndici().then((result) => ({ package: "undici", ...result })),
    patchNodeForgeDigestAlgorithm().then((result) => ({ package: "node-forge", ...result })),
    patchElectronBuilderWorkspaceCollector().then((result) => ({ package: "app-builder-lib", ...result })),
    patchNsisShortcutRetention().then((result) => ({ package: "app-builder-lib/nsis", ...result })),
    patchNodePtyShutdown().then((result) => ({ package: "node-pty", ...result })),
    patchSharpElectronLinux(projectRoot).then((result) => ({ package: "sharp", ...result })),
  ]);
  patches.push({ package: "pi-source-profile", ...await patchPiSourceProfile(projectRoot) });
  console.log(JSON.stringify({ bundledDependencyPatches: patches }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exitCode = 1;
  });
}
