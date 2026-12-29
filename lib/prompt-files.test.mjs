import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, readdir, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { savePromptFiles } = await jiti.import("./prompt-files.ts");
const { buildLocalFilePrompt } = await jiti.import("./file-attachments.ts");
const { getCloneableBody } = createRequire(import.meta.url)("next/dist/server/body-streams.js");

test("binary attachments keep exact bytes and extensions, and only paths enter the model prompt", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piora-file-attachments-"));
  try {
    const bytes = new Uint8Array([0x50, 0x4b, 0, 255, 128, 10, 13]);
    const files = await savePromptFiles([new File([bytes], "报告.xlsx"), new File([bytes], "../../CON.pdf"), new File(["中文原文"], "说明.txt")], root);
    for (const file of files) {
      assert.ok(path.resolve(file.path).startsWith(path.resolve(root) + path.sep));
      assert.equal(path.extname(file.path), path.extname(file.name));
      assert.equal(file.text, null);
    }
    assert.deepEqual(new Uint8Array(await readFile(files[0].path)), bytes);
    assert.deepEqual(new Uint8Array(await readFile(files[1].path)), bytes);
    assert.equal(await readFile(files[2].path, "utf8"), "中文原文");
    const prompt = buildLocalFilePrompt("请读取附件", files);
    for (const file of files) assert.ok(prompt.includes(JSON.stringify(file.path)));
    assert.ok(prompt.startsWith("请读取附件"));
    assert.ok(!prompt.includes("中文原文"));
    assert.match(buildLocalFilePrompt("", files), /local files/);
    assert.equal(buildLocalFilePrompt("ordinary message", []), "ordinary message");
    const interrupted = new File([bytes], "broken.pdf");
    interrupted.arrayBuffer = async () => { throw new Error("read failed"); };
    const before = await readdir(root);
    await assert.rejects(savePromptFiles([new File([bytes], "first.pdf"), interrupted], root), /read failed/);
    assert.deepEqual(await readdir(root), before, "failed batch leaves no partial stored files");
    await assert.rejects(savePromptFiles([], root), /between/);
    await assert.rejects(savePromptFiles(Array.from({ length: 33 }, () => new File([bytes], "file.pdf")), root), /between/);
  } finally {
    assert.ok(root.startsWith(path.resolve(tmpdir()) + path.sep));
    await rm(root, { recursive: true, force: true });
  }
});

test("supported multipart attachments survive the actual Next proxy above its default 10 MiB limit", async () => {
  const config = await jiti.import("../next.config.ts", { default: true });
  const bytes = new Uint8Array(11 * 1024 * 1024).fill(128);
  const form = new FormData();
  form.append("files", new File([bytes], "larger-than-proxy-default.pdf"));
  const request = new Request("http://localhost/api/prompt-files", { method: "POST", body: form });
  const body = getCloneableBody(Readable.from([Buffer.from(await request.arrayBuffer())]), config.experimental.proxyClientMaxBodySize);
  const chunks = [];
  for await (const chunk of body.cloneBodyStream()) chunks.push(chunk);
  const restored = await new Request(request.url, { method: "POST", headers: request.headers, body: Buffer.concat(chunks) }).formData();
  assert.deepEqual(new Uint8Array(await restored.get("files").arrayBuffer()), bytes);
});

const MiB = 1024 * 1024;
const endpoint = "http://127.0.0.1:30141/api/prompt-files";
const host = { host: "127.0.0.1:30141" };

test("multipart route guards the stream before checking limits and keeps malformed data distinct", async t => {
  const testing = createRequire(import.meta.url)("next/experimental/testing/server");
  const matches = testing.unstable_doesProxyMatch ?? testing.unstable_doesMiddlewareMatch;
  const { config } = await jiti.import("../proxy.ts");
  assert.equal(matches({ config, url: "/api/prompt-files" }), false);
  for (const url of ["/api/prompt-files/other", "/api/prompt-files-other", "/api/prompt-materials"]) {
    assert.equal(matches({ config, url }), true);
  }
  const root = await mkdtemp(path.join(tmpdir(), "piora-upload-routing-"));
  const before = { ...process.env };
  const keys = ["PI_CODING_AGENT_DIR", "PIORA_DESKTOP_DATA_DIR", "PI_DESKTOP_TOKEN", "PI_WEB_PASSWORD"];
  t.after(async () => {
    for (const key of keys) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    await rm(root, { recursive: true, force: true });
  });
  process.env.PI_CODING_AGENT_DIR = path.join(root, "agent");
  process.env.PIORA_DESKTOP_DATA_DIR = root;
  process.env.PI_DESKTOP_TOKEN = "test-desktop";
  process.env.PI_WEB_PASSWORD = "test-password";
  const desktop = { ...host, "x-pi-desktop-token": "test-desktop" };
  const auth = { ...desktop, authorization: "Basic " + Buffer.from("pi:test-password").toString("base64") };
  const { POST } = await jiti.import("../app/api/prompt-files/route.ts");
  const send = (body, headers = auth) => POST(new Request(endpoint, {
    method: "POST", headers, body, duplex: "half",
  }));
  const oversized = { "content-length": String(102 * MiB) };
  assert.equal((await send("x", { ...host, ...oversized })).status, 403);
  assert.equal((await send("x", { ...desktop, ...oversized })).status, 401);
  assert.equal((await send("x", { ...auth, origin: "https://invalid.example" })).status, 403);
  assert.equal((await send("x", { ...auth, ...oversized })).status, 413);
  const headers = { ...auth, "content-type": "multipart/form-data; boundary=upload" };
  const bad = await send("--upload\r\nbroken", headers);
  assert.equal(bad.status, 400);
  assert.doesNotMatch((await bad.json()).error, /Failed to parse body/);
  const part = Buffer.from('--upload\r\nContent-Disposition: form-data; name="files"; filename="test.bin"\r\n\r\n');
  const end = Buffer.from("\r\n--upload--\r\n");
  function upload(bytes, complete = true) {
    const chunk = Buffer.alloc(MiB, 97);
    return Readable.toWeb(Readable.from((function* () {
      yield part;
      while (bytes > 0) { yield chunk.subarray(0, Math.min(bytes, MiB)); bytes -= MiB; }
      if (complete) yield end;
    })()));
  }
  for (const body of [upload(101 * MiB, false), upload(100 * MiB + 1)]) {
    const response = await send(body, headers);
    assert.equal(response.status, 413);
    assert.match((await response.json()).error, /32 files.*100 MiB/);
  }
  const accepted = await send(upload(100 * MiB), headers);
  assert.equal(accepted.status, 200);
  const [saved] = (await accepted.json()).files;
  assert.equal((await stat(saved.path)).size, 100 * MiB);
  for (const count of [8, 9, 32, 33]) {
    const form = new FormData();
    for (let i = 0; i < count; i++) form.append("files", new File(["x"], i + ".txt"));
    assert.equal((await send(form)).status, count <= 32 ? 200 : 413);
  }

  const { checkPromptAttachments } = await jiti.import("./http/prompt-attachments.ts");
  const { savePromptMaterials } = await jiti.import("./prompt-materials.ts");
  const [material] = savePromptMaterials([{ name: "paste", content: "x" }]);
  const forged = { ...saved, size: 0, pathReference: true };
  assert.equal((await checkPromptAttachments([forged]))[0].size, 100 * MiB);
  await assert.rejects(checkPromptAttachments([forged], [material]), /100 MiB/);
  await assert.rejects(checkPromptAttachments(Array(33).fill(forged)), /32 files/);
  await truncate(saved.path, 100 * MiB + 1);
  await assert.rejects(checkPromptAttachments([forged]), /100 MiB/);
  const outside = path.join(root, "outside.txt");
  await writeFile(outside, "private");
  await assert.rejects(checkPromptAttachments([{ ...saved, path: outside }]), /allowed folders/);

  const { allowFileRoot } = await jiti.import("./file-access.ts");
  const workspace = await mkdtemp(path.join(root, "project-"));
  allowFileRoot(workspace);
  const reference = { name: "big.bin", path: path.join(workspace, "big.bin"), size: 1 };
  await writeFile(reference.path, "");
  await truncate(reference.path, 1024 * MiB);
  await truncate(saved.path, 100 * MiB - 1);
  const mixed = await checkPromptAttachments([reference, forged], [material]);
  assert.deepEqual(mixed.map(item => item.size), [1024 * MiB, 100 * MiB - 1]);
  assert.equal((await checkPromptAttachments(Array(32).fill(reference))).length, 32);
  await assert.rejects(checkPromptAttachments(Array(32).fill(reference), [material]), /32 files/);
  await truncate(reference.path, 1024 * MiB + 1);
  await assert.rejects(checkPromptAttachments([reference]), /1 GiB/);
  globalThis.__piAdditionalAllowedRoots?.delete(workspace.replaceAll("\\", "/"));
  globalThis.__piAllowedRootsCache = undefined;
});

test("native Windows references use directory boundaries and never consume the upload budget", async t => {
  const { planSelectedFiles, prepareSelectedFiles } = await jiti.import("./file-attachments.ts");
  const { attachmentsFit } = await jiti.import("./prompt-input-policy.ts");
  const original = globalThis.window;
  t.after(() => { if (original === undefined) delete globalThis.window; else globalThis.window = original; });
  globalThis.window = { piDesktop: { files: { getPathForFile: file => file.name } } };
  const names = ["C:\\Project\\a", "C:/project-other/b", "C:/project/../c", "C:/project/d"];
  const files = names.map(name => new File(["x"], name));
  const plan = planSelectedFiles(files, file => file.name, "c:/project/");
  assert.deepEqual(plan.map(item => item.pathReference), [true, false, false, true]);
  t.mock.method(globalThis, "fetch", async (_, { body }) => {
    assert.deepEqual(body.getAll("files").map(file => file.name), names.slice(1, 3));
    return Response.json({ files: [{ path: "/stored/b" }, { path: "/stored/c" }] });
  });
  const result = await prepareSelectedFiles(plan);
  assert.deepEqual(result.map(item => item.path), [names[0], "/stored/b", "/stored/c", names[3]]);
  assert.equal(attachmentsFit([{ ...result[0], size: 101 * MiB }, { ...result[1], size: 100 * MiB }]), true);
  assert.equal(attachmentsFit([{ ...result[0], size: 1024 * MiB + 1 }]), false);
  assert.equal(attachmentsFit([{ ...result[1], size: 100 * MiB }, { size: 1 }]), false);
  assert.equal(attachmentsFit([{ ...result[0], size: -1 }]), false);
});

test("browser file uploads translate a non-JSON 413 before attempting to parse the response", async t => {
  const { storeBrowserFiles } = await jiti.import("./file-attachments.ts");
  t.mock.method(globalThis, "fetch", async () => new Response("Request too large", { status: 413 }));
  await assert.rejects(storeBrowserFiles([new File(["x"], "one")], ["one"]), /32 files.*100 MiB/);
});
