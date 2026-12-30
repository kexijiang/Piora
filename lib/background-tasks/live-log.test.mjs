import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EditorState } from "@codemirror/state";
import { createJiti } from "jiti";
import { logWindowChange } from "../../components/command-log/text-change.ts";
import { MAX_INLINE_BASH_OUTPUT_BYTES } from "../shell/output-limits.ts";
import { createTaskLogBuffer, LIVE_LOG_READ_BYTES } from "./live-log.ts";

function write(buffer, content, offset = buffer.nextOffset ?? 0) {
  const size = offset + Buffer.byteLength(content);
  return buffer.append({ content, offset, nextOffset: size, size, truncated: false });
}

test("a file tail stays at EOF through bursts, split UTF-8 writes and truncation", async t => {
  const { readTaskLogSlice } = await createJiti(import.meta.url).import("./store.ts");
  const cwd = await mkdtemp(join(tmpdir(), "piora-bg-live-log-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const logPath = join(cwd, "build.log");
  const record = { cwd, logMode: "redirected", logPath, status: "running", id: "bg_build" };
  const buffer = createTaskLogBuffer(false);
  const read = async () => {
    const slice = await readTaskLogSlice(record, { offset: buffer.nextOffset, maxBytes: LIVE_LOG_READ_BYTES });
    return buffer.append(slice);
  };
  await writeFile(logPath, "ready\n");
  assert.equal((await read()).content, "ready\n");
  const burst = "进度 🛠\n".repeat(21_000);
  await appendFile(logPath, burst);
  assert.equal((await read()).content, "ready\n" + burst);
  const last = Buffer.from("完");
  await appendFile(logPath, last.subarray(0, 2));
  const pending = await read();
  assert.equal(buffer.nextOffset, pending.size - 2);
  assert.ok(!pending.content.includes("�"));
  await appendFile(logPath, last.subarray(2));
  assert.ok((await read()).content.endsWith("完"));
  await appendFile(logPath, "新".repeat(LIVE_LOG_READ_BYTES) + "\nDONE");
  const latest = await read();
  assert.equal(buffer.nextOffset, latest.size);
  assert.ok(latest.truncated);
  assert.match(latest.content, /^新+\nDONE$/);
  await writeFile(logPath, "rotated\n");
  const rotated = await read();
  assert.equal(rotated.content, "rotated\n");
  assert.equal(rotated.truncated, false);

  const full = await readTaskLogSlice(record, { full: true });
  await appendFile(logPath, "delta\n");
  const delta = await readTaskLogSlice(record, { full: true, offset: full.nextOffset });
  assert.equal(delta.content, "delta\n");
  await appendFile(logPath, "x".repeat(MAX_INLINE_BASH_OUTPUT_BYTES) + "\nLAST");
  const fallback = await readTaskLogSlice(record, { full: true, offset: delta.nextOffset, maxBytes: LIVE_LOG_READ_BYTES });
  assert.ok(fallback.truncated && fallback.tooLarge);
  assert.equal(fallback.content.length, LIVE_LOG_READ_BYTES);
  assert.ok(fallback.content.endsWith("\nLAST"));
  assert.equal(fallback.nextOffset, fallback.size);
});

test("log formatting spans split escapes and CRLF without changing the byte cursor", () => {
  const buffer = createTaskLogBuffer(false);
  const first = write(buffer, "开始\r");
  assert.equal(first.content, "开始\n");
  assert.equal(buffer.nextOffset, 7);
  const second = write(buffer, "\n\x1b[2;3");
  assert.equal(second.content, first.content);
  const third = write(buffer, "2m通过 🎯\x1b[39m note\x1b[0m done\x1b[K\r\n");
  assert.equal(third.content, "开始\n通过 🎯 note done\n");
  assert.deepEqual(third.layout.spans.map(({ from, to, style }) => [third.content.slice(from, to), style]), [
    ["通过 🎯", { opacity: 0.65, color: "#16a34a" }], [" note", { opacity: 0.65 }],
  ]);
  assert.equal(write(buffer, "").layout, third.layout);
  assert.equal(write(buffer, "\x1b]0;title\x07next").content, third.content + "next");
});

test("a skipped burst or a shorter file resets both text and pending style", () => {
  const buffer = createTaskLogBuffer(false);
  const first = write(buffer, "\x1b[31mOLD\x1b[");
  const jump = write(buffer, "latest", 40 * 1024 * 1024);
  assert.equal(jump.content, "latest");
  assert.deepEqual(jump.layout.spans, []);
  assert.notEqual(jump.layout.generation, first.layout.generation);
  assert.equal(jump.truncated, true);
  assert.equal(write(buffer, " more").content, "latest more");
  const rotated = write(buffer, "new file", 0);
  assert.equal(rotated.truncated, false);
  assert.equal(rotated.content, "new file");
});

test("a rolling log drops old reads and updates only the suffix, even for repeating text", () => {
  const buffer = createTaskLogBuffer(false);
  const block = "same task line\r\n".repeat(LIVE_LOG_READ_BYTES / 16 - 2);
  let previous = write(buffer, "\x1b[31mfirst\x1b[0m" + block);
  previous = write(buffer, "\x1b[32mkeep\x1b[0m" + block);
  const state = EditorState.create({ doc: previous.content,
    selection: { anchor: previous.content.indexOf("keep"), head: previous.content.indexOf("keep") + 4 } });
  const current = write(buffer, "next\n".repeat(100));
  const cut = current.layout.start - previous.layout.start;
  assert.equal(cut, previous.content.indexOf("keep"));
  assert.ok(current.truncated);
  assert.equal(current.layout.spans.length, 1);
  const changes = logWindowChange(state, current.content, cut);
  assert.equal(changes[0].to, cut);
  assert.equal(changes[1].insert.length, 500);
  const next = state.update({ changes }).state;
  assert.equal(next.sliceDoc(), current.content);
  assert.equal(next.sliceDoc(next.selection.main.from, next.selection.main.to), "keep");
  for (let i = 0; i < 80; i++) {
    const log = write(buffer, block + i);
    assert.ok(log.content.length <= 2 * LIVE_LOG_READ_BYTES);
    assert.ok(log.content.endsWith(String(i)));
  }
});

test("full mode falls back to the live tail when the growing file exceeds the inline limit", () => {
  const buffer = createTaskLogBuffer(true);
  const full = write(buffer, "x".repeat(MAX_INLINE_BASH_OUTPUT_BYTES));
  assert.equal(full.tooLarge, false);
  assert.equal(full.truncated, false);
  const extra = write(buffer, "last\n");
  assert.equal(extra.tooLarge, true);
  assert.equal(extra.truncated, true);
  assert.equal(extra.content, "last\n");
});
