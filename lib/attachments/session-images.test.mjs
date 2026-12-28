import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { persistSessionImages, resolveSessionImagePath, sessionImageDirectory } = await jiti.import("./session-images.ts");
const { prepareImage, storePreparedImages } = await jiti.import("./image-store.ts");
const png = {
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  mimeType: "image/png",
};
const bytes = Buffer.from(png.data, "base64");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const storedName = sha256 + ".png";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "piora-session-images-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const session = join(root, "示例 session.jsonl");
  return { root, session, directory: sessionImageDirectory(session) };
}

test("pasted originals stay private, survive repeat sends and remain scoped to their session", t => {
  const { root, session, directory } = fixture(t);
  const path = join(directory, storedName);
  const [image, duplicate] = persistSessionImages(session, [png, { type: "image", ...png, storedName: "../forged" }]);
  assert.deepEqual(image, { storedName, path, byteLength: bytes.length, sha256, mimeType: "image/png" });
  assert.deepEqual(duplicate, image);
  assert.deepEqual(persistSessionImages(session, [png]), [image]);
  assert.deepEqual(readdirSync(directory), [storedName]);
  assert.deepEqual(readFileSync(path), bytes);
  assert.equal(resolveSessionImagePath(session, storedName), path);
  assert.equal(existsSync(session), false, "the SDK can still lazily create its JSONL");
  if (process.platform !== "win32") {
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(directory).mode & 0o777, 0o700);
  }
  const other = join(root, "other.jsonl");
  assert.equal(resolveSessionImagePath(other, storedName), undefined);
  assert.notEqual(persistSessionImages(other, [png])[0].path, path);
});

test("a malformed batch or an untrusted name cannot create or retrieve files", t => {
  const { session, directory } = fixture(t);
  assert.deepEqual(persistSessionImages(session, undefined), []);
  assert.throws(() => persistSessionImages("relative.jsonl", [png]), /绝对/);
  assert.throws(() => persistSessionImages(session, [png, { ...png, data: "!!" }]), /base64/);
  assert.throws(() => persistSessionImages(session, [{ ...png, mimeType: "text/plain" }]), /base64/);
  assert.throws(() => persistSessionImages(session, Array(11).fill(png)), /at most/);
  assert.equal(existsSync(directory), false);
  persistSessionImages(session, [png]);
  for (const name of [join(directory, storedName), "../" + storedName, "..\\" + storedName, sha256 + ".exe", ""]) {
    assert.equal(resolveSessionImagePath(session, name), undefined);
  }
  const [unknown] = persistSessionImages(session, [{ ...png, mimeType: "image/svg+xml" }]);
  assert.equal(unknown.storedName, sha256 + ".bin");
});

test("reject substituted files and linked image directories without writing outside the store", t => {
  const { root, session, directory } = fixture(t);
  const [image] = persistSessionImages(session, [png]);
  const replaced = Buffer.alloc(bytes.length, 7);
  writeFileSync(image.path, replaced);
  assert.throws(() => persistSessionImages(session, [png]), /损坏/);
  assert.deepEqual(readFileSync(image.path), replaced);
  unlinkSync(image.path);
  mkdirSync(image.path);
  assert.equal(resolveSessionImagePath(session, storedName), undefined);
  assert.throws(() => persistSessionImages(session, [png]), /路径无效/);
  const [existing] = persistSessionImages(session, [{ ...png, mimeType: "image/gif" }]);
  const other = join(root, "other.jsonl");
  const link = sessionImageDirectory(other);
  symlinkSync(directory, link, "junction");
  try {
    assert.equal(resolveSessionImagePath(other, existing.storedName), undefined);
    assert.throws(() => persistSessionImages(other, [{ ...png, mimeType: "image/jpeg" }]), /目录无效/);
    assert.deepEqual(readdirSync(directory).sort(), [existing.storedName, storedName].sort());
  } finally {
    unlinkSync(link);
  }
});

test("capacity checks count unique new bytes plus existing images before publishing a batch", t => {
  const { session, directory } = fixture(t);
  persistSessionImages(session, [png]);
  const next = prepareImage({ ...png, mimeType: "image/jpeg" });
  assert.throws(() => storePreparedImages(directory, [prepareImage(png), next, next], total => {
    assert.equal(total, bytes.length * 2);
    throw new Error("quota");
  }), /quota/);
  assert.deepEqual(readdirSync(directory), [storedName]);
});
