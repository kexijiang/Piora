/* eslint-disable @typescript-eslint/no-require-imports -- electron-builder loads afterPack hooks as CommonJS. */
const { lstat, mkdir, readFile, rename, rm, writeFile } = require("node:fs/promises");
const { join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");

async function verifyStagedRuntimePackage(sourceWebRoot, packageName) {
  const packageSegments = packageName.startsWith("@") ? packageName.split("/") : [packageName];
  const source = join(sourceWebRoot, "node_modules", ...packageSegments);
  const sourceEntry = await lstat(source);
  if (!sourceEntry.isDirectory() || sourceEntry.isSymbolicLink()) {
    throw new Error(`Staged runtime package must be a regular directory: ${source}`);
  }
  const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
  if (manifest.name !== packageName || typeof manifest.version !== "string" || !manifest.version) {
    throw new Error(`Staged runtime package has an invalid manifest: ${source}`);
  }
}

module.exports = async function generatePackagedLicenses(context) {
  const scriptUrl = pathToFileURL(resolve(__dirname, "package-license-bundle.mjs")).href;
  const { generatePackageLicenseBundle } = await import(scriptUrl);
  const resourcesRoot = join(context.appOutDir, "resources");
  const webRoot = join(resourcesRoot, "web");
  const stagedWebRoot = resolve(__dirname, "..", ".next", "standalone");

  if (context.electronPlatformName === "win32") {
    const { verifyStagedPortableExtractor } = await import("./stage-portable-extractor.mjs");
    const { verifyStagedPowerShell } = await import("./stage-powershell.mjs");
    require("./electron-portable-payload.cjs").registerPayloadContext(context);
    await Promise.all([
      verifyStagedPortableExtractor(join(resourcesRoot, "portable-extractor")),
      verifyStagedPowerShell(join(resourcesRoot, "powershell")),
    ]);
  }

  // Verify the staged standalone tree directly (including Hypium's root
  // manifest) and archive it straight into resources/web/runtime.asar so
  // electron-builder never has to copy, scan, or delete tens of thousands
  // of loose runtime files on Windows NTFS.
  await verifyStagedRuntimePackage(stagedWebRoot, "hypium-driver");

  const originalServerSource = await readFile(join(stagedWebRoot, "server.js"), "utf8");
  const launcherSource = originalServerSource.replace(
    "const dir = path.join(__dirname)",
    "const dir = path.join(__dirname, 'runtime.asar');process.env.PIORA_WEB_RUNTIME_ROOT=process.env.PIORA_WEB_RUNTIME_ROOT||dir;if(process.platform==='win32'){require('../powershell/bootstrap.cjs')}",
  );
  if (launcherSource === originalServerSource) {
    throw new Error("Unable to create the packaged ASAR server launcher");
  }

  const runtimeArchive = join(webRoot, "runtime.asar");
  const temporaryArchive = join(resourcesRoot, `.web-runtime-${process.pid}.asar`);
  const { createWebRuntimeArchive } = await import(pathToFileURL(join(__dirname, "archive-web-runtime.mjs")).href);
  await rm(temporaryArchive, { force: true });
  await rm(`${temporaryArchive}.unpacked`, { recursive: true, force: true });

  // License inspection and ASAR archiving both read the immutable stagedWebRoot
  // and write to disjoint destinations, so run them in parallel.
  const [result] = await Promise.all([
    generatePackageLicenseBundle({
      webRoot: stagedWebRoot,
      outputRoot: join(resourcesRoot, "licenses"),
    }),
    createWebRuntimeArchive(stagedWebRoot, temporaryArchive),
  ]);

  console.log(
    `Generated packaged license bundle for ${result.packageCount} package copies ` +
    `(${result.uniqueLicenseTextCount} unique license texts).`,
  );

  const archiveEntry = await lstat(temporaryArchive);
  if (!archiveEntry.isFile() || archiveEntry.size < 1_000_000) {
    throw new Error(`Packaged web runtime archive is missing or unexpectedly small: ${temporaryArchive}`);
  }
  await rm(webRoot, { recursive: true, force: true });
  await mkdir(webRoot, { recursive: true });
  await rename(temporaryArchive, runtimeArchive);
  await rename(`${temporaryArchive}.unpacked`, `${runtimeArchive}.unpacked`);
  await writeFile(join(webRoot, "server.js"), launcherSource, "utf8");
  console.log(`Archived the packaged web runtime into runtime.asar (${archiveEntry.size} bytes).`);
};
