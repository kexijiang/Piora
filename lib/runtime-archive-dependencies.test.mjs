import assert from "node:assert/strict";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import test from "node:test";
import * as tar from "tar";
import yauzl from "yauzl";

const require = createRequire(import.meta.url);

test("the Harmony archive dependencies select and archive ordinary files", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-hypium-archive-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  await mkdir(join(source, "nested"), { recursive: true });
  await writeFile(join(source, "report.txt"), "report content");
  await writeFile(join(source, "nested", "metrics.txt"), "metrics content");
  await writeFile(join(source, "nested", "omit.txt"), "not selected");

  const fromHypium = createRequire(require.resolve("hypium-driver/package.json"));
  const fromArchiver = createRequire(fromHypium.resolve("archiver"));
  const fromUtils = createRequire(fromArchiver.resolve("archiver-utils/file"));
  const utils = fromArchiver("archiver-utils/file");
  const selected = utils.expand({ cwd: source, nodir: true }, [
    "**/*.txt", "!**/omit.txt",
  ]).map(name => name.replaceAll("\\", "/")).sort();
  assert.deepEqual(selected, ["nested/metrics.txt", "report.txt"]);
  assert.equal(fromUtils("glob/package.json").version, "14.0.6");

  const target = join(root, "result.zip");
  const archive = fromHypium("archiver")("zip", { zlib: { level: 9 } });
  const output = pipeline(archive, createWriteStream(target));
  for (const name of selected) archive.file(join(source, name), { name });
  await Promise.all([archive.finalize(), output]);
  const zip = await yauzl.openPromise(target, { lazyEntries: true });
  const files = {};
  try {
    for await (const entry of zip.eachEntry()) {
      const chunks = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      files[entry.fileName] = Buffer.concat(chunks).toString("utf8");
    }
  } finally { zip.close(); }
  assert.deepEqual(files, {
    "nested/metrics.txt": "metrics content",
    "report.txt": "report content",
  });
});

test("Pi resolves the reviewed minimatch update from its own runtime location", () => {
  const fromPi = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
  assert.equal(fromPi("minimatch/package.json").version, "11.0.9");
  assert.equal(fromPi("minimatch").minimatch("reports/morning.txt", "reports/*.txt"), true);
  assert.equal(fromPi("minimatch").minimatch("reports/morning.json", "reports/*.txt"), false);
});

test("desktop and speech tar extraction can read a regular packaged file", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "piora-runtime-tar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "package"));
  await mkdir(join(root, "unpacked"));
  await writeFile(join(root, "package", "entry.txt"), "package content");
  const file = join(root, "archive.tgz");
  await tar.c({ file, cwd: root, gzip: true }, ["package"]);
  await tar.x({
    file, cwd: join(root, "unpacked"), strip: 1, preservePaths: false,
    filter: (_name, entry) => ["File", "Directory"].includes(entry.type),
  });
  assert.equal(await readFile(join(root, "unpacked", "entry.txt"), "utf8"), "package content");
});
