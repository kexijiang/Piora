import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": new URL("../../..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") },
});
const {
  CustomThreeFolderError,
  parseCustomThreeScriptMetadata,
  readCustomThreeScriptFromDirectory,
  scanCustomThreeScriptDirectory,
} = await jiti.import("./folder-library.ts");

test("parseCustomThreeScriptMetadata extracts @title/@description or leading comments", () => {
  const tagged = parseCustomThreeScriptMetadata(
    "bagua.js",
    "// @title 太极八卦\n// @description 象数演变 3D 阵法\nexport default function createEffect() {}",
  );
  assert.deepEqual(tagged, { title: "太极八卦", description: "象数演变 3D 阵法" });

  const plain = parseCustomThreeScriptMetadata(
    "starfield-demo.mjs",
    "// 星河万象\n// 深空动态背景\nexport default function createEffect() {}",
  );
  assert.deepEqual(plain, { title: "星河万象", description: "深空动态背景" });

  const fallback = parseCustomThreeScriptMetadata("cyber_orbit.js", "export default function createEffect() {}");
  assert.deepEqual(fallback, { title: "cyber orbit", description: "" });
});

test("scanCustomThreeScriptDirectory lists valid .js/.mjs scripts, skips invalid/oversized, and blocks traversal", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-three-folder-"));
  const outside = await mkdtemp(join(tmpdir(), "piora-three-outside-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  await writeFile(join(root, "alpha.js"), "// Alpha Theme\n// First scene\nexport default () => ({ update() {} });");
  await writeFile(join(root, "beta.mjs"), "// @title Beta Prism\nexport default () => ({ update() {} });");
  await writeFile(join(root, "empty.js"), "   ");
  await writeFile(join(root, "notes.txt"), "not a script");
  await writeFile(join(root, "huge.js"), "x".repeat(520 * 1024));
  await writeFile(join(outside, "secret.js"), "// secret\nexport default () => ({ update() {} });");

  try {
    await symlink(join(outside, "secret.js"), join(root, "escape-link.js"));
  } catch {
    // Symlink creation may require elevated permissions on Windows; traversal check still runs below.
  }

  const scan = await scanCustomThreeScriptDirectory(root);
  assert.deepEqual(
    scan.entries.map((entry) => ({ fileName: entry.fileName, title: entry.title })),
    [
      { fileName: "alpha.js", title: "Alpha Theme" },
      { fileName: "beta.mjs", title: "Beta Prism" },
    ],
  );
  assert.ok(scan.skippedCount >= 2, `expected empty and oversized scripts to be skipped, got ${scan.skippedCount}`);

  const loaded = await readCustomThreeScriptFromDirectory(root, "alpha.js");
  assert.equal(loaded.fileName, "alpha.js");
  assert.equal(loaded.title, "Alpha Theme");
  assert.match(loaded.source, /export default/);

  await assert.rejects(
    () => readCustomThreeScriptFromDirectory(root, "../outside/secret.js"),
    (error) => error instanceof CustomThreeFolderError && error.code === "invalid-file",
  );
  await assert.rejects(
    () => readCustomThreeScriptFromDirectory(root, "huge.js"),
    (error) => error instanceof CustomThreeFolderError && error.code === "file-too-large",
  );
  await assert.rejects(
    () => readCustomThreeScriptFromDirectory(root, "missing.js"),
    (error) => error instanceof CustomThreeFolderError && error.code === "not-found",
  );
});
