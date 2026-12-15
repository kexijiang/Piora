import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";

const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

test("Pi runtime packages stay on one exact version", () => {
  const packageNames = [
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-tui",
    "@earendil-works/pi-mcp",
  ];
  const versions = packageNames.map((name) => packageJson.dependencies[name]);
  assert.ok(versions.every((version) => /^\d+\.\d+\.\d+$/.test(version)), "Pi versions must be exact semver pins");
  assert.equal(new Set(versions).size, 1, `Pi runtime versions differ: ${versions.join(", ")}`);
});

test("all eight locked and installed Pi packages match the reviewed source certificate", async () => {
  const root = new URL("..", import.meta.url);
  const lock = JSON.parse(await readFile(new URL("package-lock.json", root), "utf8"));
  const certificate = JSON.parse(await readFile(new URL("scripts/pi-source-profile-1.10.0.json", root), "utf8"));
  const names = ["pi-agent-core", "pi-ai", "pi-coding-agent", "pi-codemode", "pi-mcp", "pi-schema", "pi-telemetry", "pi-tui"];
  const scope = "@earendil-works/";
  const piPaths = Object.keys(lock.packages).filter(path => /node_modules\/@earendil-works\/pi-[^/]+$/.test(path));
  const installedByName = new Map();
  assert.deepEqual([...new Set(piPaths.map(path => path.split("/").at(-1)))].sort(), [...names].sort());
  for (const path of piPaths) {
    const name = path.split("/").at(-1);
    const manifest = new URL(`${path}/package.json`, root);
    const installed = JSON.parse(await readFile(manifest, "utf8"));
    const current = lock.packages[path];
    assert.equal(current.version, certificate.version, `${path}: lock`);
    assert.equal(installed.version, certificate.version, `${path}: installed`);
    assert.equal(installed.name, scope + name);
    assert.equal(current.resolved, `https://registry.npmjs.org/${scope}${name}/-/${name}-${certificate.version}.tgz`);
    assert.match(current.integrity, /^sha512-/);
    if (name === "pi-coding-agent") assert.equal(current.integrity, certificate.integrity);
    const currentPackages = installedByName.get(name) ?? [];
    currentPackages.push({ current, installed, manifest });
    installedByName.set(name, currentPackages);
  }
  const schemas = installedByName.get("pi-schema");
  const schemaFiles = await Promise.all(schemas.map(({ manifest }) => realpath(manifest)));
  assert.equal(new Set(schemas.map(({ current }) => current.integrity)).size, 1, "Pi schema copies must be the same artifact");
  for (const name of ["pi-agent-core", "pi-ai"]) {
    const consumers = installedByName.get(name);
    for (const { installed, manifest } of consumers) {
      assert.equal(installed.dependencies[scope + "pi-schema"], certificate.version);
      const resolved = findPackageJSON(scope + "pi-schema", manifest);
      assert.ok(resolved, `${name} must resolve a Pi schema package`);
      assert.ok(schemaFiles.includes(await realpath(resolved)), `${name} resolved an unverified Pi schema copy`);
    }
  }
});

test("Dependabot groups Pi runtime updates so compatibility is reviewed together", async () => {
  const dependabot = await readFile(new URL("../.github/dependabot.yml", import.meta.url), "utf8");
  assert.match(dependabot, /package-ecosystem: npm[\s\S]*?interval: daily/);
  assert.match(dependabot, /pi-runtime:[\s\S]*?"@earendil-works\/pi-\*"/);
});

test("the headless UI adapter constructs against the installed Pi runtime", () => {
  const projectRoot = fileURLToPath(new URL("..", import.meta.url));
  const result = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    "const m = await import('./lib/rpc-ui-adapter.ts'); const t = m.PLAIN_TEXT_THEME; if (t.fg('text', 'plain') !== 'plain' || t.bg('selectedBg', 'plain') !== 'plain' || t.getThinkingBorderColor('max')('plain') !== 'plain') process.exit(2); process.exit(0);",
  ], { cwd: projectRoot, encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
