import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { loadBranding, runtimeBranding } from "../scripts/branding-config.mjs";

test("committed startup media has a valid container, exact manifest hashes and a bounded installer payload", async () => {
  const root = new URL("../desktop/build/startup/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("manifest.json", root), "utf8"));
  assert.match(manifest.renderer, /^Blender .+ \/ CYCLES$/);
  assert.equal(manifest.width, 1920);
  assert.equal(manifest.height, 1080);
  assert.equal(manifest.fps, 30);
  assert.equal(manifest.frames, 240);
  assert.equal(manifest.posterFrame, 116);
  assert.equal(manifest.durationSeconds, 8);
  assert.equal(manifest.frames / manifest.fps, 8);
  assert.equal(manifest.audio, false);
  assert.deepEqual(Object.keys(manifest.files).sort(), ["polaris-rover.blend", "polaris-rover.jpg", "polaris-rover.mp4"]);
  let shipped = 0;
  for (const [name, entry] of Object.entries(manifest.files)) {
    assert.match(name, /^polaris-rover\.(mp4|jpg|blend)$/);
    const bytes = await readFile(new URL(name, root));
    assert.equal(bytes.length, entry.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.sha256);
    if (name.endsWith("mp4")) {
      assert.equal(bytes.toString("ascii", 4, 8), "ftyp");
      assert.ok(bytes.indexOf(Buffer.from("moov")) < bytes.indexOf(Buffer.from("mdat")), "fast-start metadata must precede the video frames");
      assert.ok(bytes.length > 100_000 && bytes.length <= 12_000_000);
      shipped += bytes.length;
    } else if (name.endsWith("jpg")) {
      assert.equal(bytes.readUInt16BE(0), 0xffd8);
      assert.ok(bytes.length <= 1_000_000);
      const { width, height } = await sharp(bytes).metadata();
      assert.deepEqual([width, height], [manifest.width, manifest.height]);
      const { channels } = await sharp(bytes).stats();
      assert.ok(channels.every(c => c.mean > 200 && c.min < 65), "Lucent needs a light background with a contrasting wordmark");
      shipped += bytes.length;
    } else {
      assert.ok(bytes.length > 0 && bytes.length <= 10_000_000, "the editable scene must fit the asset budget");
    }
  }
  assert.ok(shipped <= 13_000_000);
  const builder = await readFile(new URL("../desktop/electron-builder.yml", import.meta.url), "utf8");
  assert.match(builder, /from: build\/startup\s+to: startup\s+filter:\s+- "\*\.mp4"\s+- "\*\.jpg"/);
  const brand = await loadBranding(resolve(import.meta.dirname, ".."), "piora");
  assert.deepEqual(runtimeBranding(brand).startup, { video: "polaris-rover.mp4", poster: "polaris-rover.jpg" });
});
