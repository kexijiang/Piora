import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

import {
  patchBundledBraceExpansion,
  patchBundledUndici,
  patchElectronBuilderWorkspaceCollector,
  patchNsisShortcutRetention,
  patchNodeForgeDigestAlgorithm,
} from "../scripts/patch-bundled-dependencies.mjs";

async function writePackage(path, name, version, marker) {
  await mkdir(path, { recursive: true });
  await writeFile(
    join(path, "package.json"),
    `${JSON.stringify({ name, version }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(join(path, marker), `${version}\n`, "utf8");
}

async function withFixture(targetVersion, callback) {
  const root = await mkdtemp(join(tmpdir(), "piora-bundled-patch-"));
  try {
    await writePackage(join(root, "node_modules", "brace-expansion"), "brace-expansion", "5.1.6", "patched.js");
    await writePackage(
      join(
        root,
        "node_modules",
        "@earendil-works",
        "pi-coding-agent",
        "node_modules",
        "brace-expansion",
      ),
      "brace-expansion",
      targetVersion,
      "bundled.js",
    );
    await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("replaces the known bundled vulnerable copy and is idempotent", async () => {
  await withFixture("5.0.7", async (root) => {
    const result = await patchBundledBraceExpansion(root);
    assert.deepEqual(result, { patched: true, from: "5.0.7", to: "5.1.6" });

    const target = join(
      root,
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "node_modules",
      "brace-expansion",
    );
    const manifest = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
    assert.equal(manifest.version, "5.1.6");
    assert.equal(await readFile(join(target, "patched.js"), "utf8"), "5.1.6\n");
    await assert.rejects(readFile(join(target, "bundled.js"), "utf8"), { code: "ENOENT" });

    assert.deepEqual(await patchBundledBraceExpansion(root), {
      patched: false,
      reason: "already-patched",
      version: "5.1.6",
    });
  });
});

for (const from of ["5.1.2", "5.1.4"]) {
  test(`updates a staged copy from reviewed brace-expansion ${from}`, async () => {
    await withFixture(from, async (root) => {
      assert.deepEqual(await patchBundledBraceExpansion(root), { patched: true, from, to: "5.1.6" });
    });
  });
}

test("fails closed for an unexpected bundled version", async () => {
  await withFixture("6.0.0", async (root) => {
    await assert.rejects(
      patchBundledBraceExpansion(root),
      /Refusing to replace unexpected bundled package brace-expansion@6\.0\.0/,
    );
  });
});

for (const bundledVersion of ["8.5.0", "8.12.2", "8.12.3", "8.14.0"]) test(`replaces Pi's bundled undici ${bundledVersion} with the reviewed secure version`, async () => {
  const root = await mkdtemp(join(tmpdir(), "piora-bundled-undici-patch-"));
  try {
    await writePackage(join(root, "node_modules", "undici"), "undici", "8.14.1", "secure.js");
    const target = join(
      root,
      "node_modules",
      "@earendil-works",
      "pi-coding-agent",
      "node_modules",
      "undici",
    );
    await writePackage(target, "undici", bundledVersion, "bundled.js");

    assert.deepEqual(await patchBundledUndici(root), {
      patched: true,
      from: bundledVersion,
      to: "8.14.1",
    });
    const manifest = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
    assert.equal(manifest.version, "8.14.1");
    assert.equal(await readFile(join(target, "secure.js"), "utf8"), "8.14.1\n");
    await assert.rejects(readFile(join(target, "bundled.js"), "utf8"), { code: "ENOENT" });
    assert.deepEqual(await patchBundledUndici(root), {
      patched: false, reason: "already-patched", version: "8.14.1",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("verifies native node-forge RSA fix without changing upstream bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "piora-node-forge-patch-"));
  try {
    const packageRoot = join(root, "node_modules", "node-forge");
    await mkdir(join(packageRoot, "lib"), { recursive: true });
    const manifestPath = join(packageRoot, "package.json");
    const sourcePath = join(packageRoot, "lib", "rsa.js");
    await writeFile(manifestPath, JSON.stringify({ name: "node-forge", version: "1.4.5" }));
    const reviewed = await readFile(new URL("../node_modules/node-forge/lib/rsa.js", import.meta.url));
    await writeFile(sourcePath, reviewed);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await patchNodeForgeDigestAlgorithm(root), {
        patched: false, reason: "upstream-fixed", version: "1.4.5",
        sha256: "8e16bfec1e90ebdf93faeb9c043fcd8667a27e97bd20c897f005f2ae0336b52b",
      });
      assert.deepEqual(await readFile(sourcePath), reviewed);
    }
    await writeFile(sourcePath, Buffer.concat([reviewed, Buffer.from("// modified")]));
    await assert.rejects(patchNodeForgeDigestAlgorithm(root), /reviewed upstream canonical DigestInfo fix/);
    await writeFile(sourcePath, reviewed);
    for (const manifest of [{ name: "node-forge", version: "1.4.4" }, { name: "node-forge", version: "1.4.6" }, { name: "unexpected", version: "1.4.5" }]) {
      await writeFile(manifestPath, JSON.stringify(manifest));
      await assert.rejects(patchNodeForgeDigestAlgorithm(root), /Review the node-forge upstream RSA fix/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native RSA verification accepts canonical signatures and rejects malformed DigestInfo", () => {
  const forge = createRequire(import.meta.url)("node-forge");
  const { asn1, pki, md } = forge;
  const keys = pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 });
  const digest = md.sha256.create().update("Piora native RSA regression");
  assert.equal(keys.publicKey.verify(digest.digest().bytes(), keys.privateKey.sign(digest)), true);
  const universal = asn1.Class.UNIVERSAL;
  const oid = () => asn1.create(universal, asn1.Type.OID, false, asn1.oidToDer(forge.oids.sha256).getBytes());
  const nil = (value = "") => asn1.create(universal, asn1.Type.NULL, false, value);
  const encode = (algorithm) => asn1.toDer(asn1.create(universal, asn1.Type.SEQUENCE, true, [
    asn1.create(universal, asn1.Type.SEQUENCE, true, algorithm),
    asn1.create(universal, asn1.Type.OCTETSTRING, false, digest.digest().bytes()),
  ])).getBytes();
  // NONE signs these raw DigestInfo bytes with PKCS#1 padding; verify still
  // uses its default strict RSA scheme, so malformed inputs exercise production.
  for (const algorithm of [[oid()], [oid(), nil()]]) {
    assert.equal(keys.publicKey.verify(digest.digest().bytes(), keys.privateKey.sign(encode(algorithm), "NONE")), true);
  }
  const canonical = encode([oid(), nil()]);
  const malformed = [
    encode([oid(), nil(), nil()]),
    encode([oid(), nil("garbage")]),
    canonical[0] + "\x81" + canonical.slice(1), // non-minimal outer DER length
    canonical + "\x00", // trailing bytes
  ];
  for (const bytes of malformed) {
    const signature = keys.privateKey.sign(bytes, "NONE");
    assert.throws(() => keys.publicKey.verify(digest.digest().bytes(), signature));
  }
  assert.equal(forge.pem.decode(Buffer.from(pki.publicKeyToPem(keys.publicKey)))[0].type, "PUBLIC KEY");
});

for (const { name, version, previous, patch } of [
  { name: "brace-expansion", version: "5.1.6", previous: "5.0.9", patch: patchBundledBraceExpansion },
  { name: "undici", version: "8.14.1", previous: "8.10.2", patch: patchBundledUndici },
]) {
  test(`${name} still validates the source when Pi hoists its dependency`, async () => {
    const root = await mkdtemp(join(tmpdir(), "piora-hoisted-patch-"));
    try {
      const source = join(root, "node_modules", name);
      await writePackage(source, name, version, "secure.js");
      assert.deepEqual(await patch(root), { patched: false, reason: "bundled-copy-absent" });
      await writePackage(source, name, previous, "secure.js");
      await assert.rejects(patch(root), /Expected locked/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test(`${name} rejects an unreviewed replacement without changing the bundled copy`, async () => {
    const root = await mkdtemp(join(tmpdir(), "piora-patch-rejection-"));
    try {
      const source = join(root, "node_modules", name);
      const target = join(root, "node_modules", "@earendil-works", "pi-coding-agent", "node_modules", name);
      await writePackage(source, name, "99.0.0", "unreviewed.js");
      await writePackage(target, name, previous, "bundled.js");
      await assert.rejects(patch(root), /Expected locked/);
      assert.equal(JSON.parse(await readFile(join(target, "package.json"), "utf8")).version, previous);
      assert.equal(await readFile(join(target, "bundled.js"), "utf8"), `${previous}\n`);
      await assert.rejects(readFile(join(target, "unreviewed.js"), "utf8"), { code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test(`${name} replaces the previous patch in a staged runtime using a separate source root`, async () => {
    const fixture = await mkdtemp(join(tmpdir(), "piora-staged-patch-"));
    try {
      const sourceRoot = join(fixture, "source");
      const stageRoot = join(fixture, "stage");
      const target = join(stageRoot, "node_modules", "@earendil-works", "pi-coding-agent", "node_modules", name);
      await writePackage(join(sourceRoot, "node_modules", name), name, version, "secure.js");
      await writePackage(target, name, previous, "bundled.js");
      assert.deepEqual(await patch(stageRoot, sourceRoot), { patched: true, from: previous, to: version });
      assert.equal(await readFile(join(target, "secure.js"), "utf8"), `${version}\n`);
      await assert.rejects(readFile(join(target, "bundled.js"), "utf8"), { code: "ENOENT" });
      assert.deepEqual(await patch(stageRoot, sourceRoot), { patched: false, reason: "already-patched", version });
      await writePackage(target, "unexpected-package", version, "bundled.js");
      await assert.rejects(patch(stageRoot, sourceRoot), /Refusing to replace unexpected bundled package/);
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });
}

test("NSIS keeps shortcuts only for same-directory upgrades with upstream support", async () => {
  const root = await mkdtemp(join(tmpdir(), "piora-nsis-shortcuts-"));
  try {
    const dir = join(root, "node_modules", "app-builder-lib");
    const template = "templates/nsis/include/installUtil.nsh";
    await mkdir(join(dir, "templates/nsis/include"), { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app-builder-lib", version: "26.18.0" }));
    const installed = await readFile(new URL("../node_modules/app-builder-lib/" + template, import.meta.url), "utf8");
    const original = installed.replace(/      Push \$R0\n      ReadRegStr \$R0 SHELL_CONTEXT .* InstallLocation\n[^]*?      Pop \$R0/, '      StrCpy $isTryToKeepShortcuts "false"');
    const path = join(dir, template);
    await writeFile(path, original);
    assert.equal((await patchNsisShortcutRetention(root)).patched, true);
    const patched = await readFile(path, "utf8");
    assert.ok(patched.includes('${ifNot} ${isUpdated}\n      Push $R0'));
    assert.ok(patched.includes('${if} $R0 != "$INSTDIR"\n        StrCpy $isTryToKeepShortcuts "false"'));
    assert.match(patched, /KeepShortcuts\s+[^]*?\$R5 == "true"[^]*?FileExists.*\$appExe[^]*?--keep-shortcuts/);
    assert.equal((await patchNsisShortcutRetention(root)).patched, false);
    await writeFile(path, patched + "; unexpected change");
    await assert.rejects(patchNsisShortcutRetention(root), /Unexpected NSIS/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("electron-builder patches only the reviewed real collector and is idempotent", async () => {
  const root = await mkdtemp(join(tmpdir(), "piora-electron-builder-patch-"));
  try {
    const packageRoot = join(root, "node_modules", "app-builder-lib");
    await mkdir(join(packageRoot, "out", "util"), { recursive: true });
    await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "app-builder-lib", version: "26.18.0" }));
    const collectorPath = join(packageRoot, "out", "util", "appFileCopier.js");
    const reviewed = await readFile(new URL("../node_modules/app-builder-lib/out/util/appFileCopier.js", import.meta.url), "utf8");
    const traversalFirst = "const pmApproaches = [node_module_collector_1.PM.TRAVERSAL, await packager.getPackageManager()];";
    const packageManagerFirst = "const pmApproaches = [await packager.getPackageManager(), node_module_collector_1.PM.TRAVERSAL];";
    assert.equal(reviewed.split(traversalFirst).length, 2);
    await writeFile(collectorPath, reviewed.replace(traversalFirst, packageManagerFirst));
    assert.deepEqual(await patchElectronBuilderWorkspaceCollector(root), { patched: true, version: "26.18.0" });
    assert.equal(await readFile(collectorPath, "utf8"), reviewed);
    assert.deepEqual(await patchElectronBuilderWorkspaceCollector(root), { patched: false, reason: "already-patched", version: "26.18.0" });
    await writeFile(collectorPath, `${reviewed}\n// unexpected source change\n`);
    await assert.rejects(patchElectronBuilderWorkspaceCollector(root), /unexpected electron-builder/);
    await writeFile(join(packageRoot, "package.json"), JSON.stringify({ name: "app-builder-lib", version: "26.19.0" }));
    await assert.rejects(patchElectronBuilderWorkspaceCollector(root), /Expected locked app-builder-lib 26\.18\.0/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
