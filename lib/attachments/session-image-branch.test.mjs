import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { SessionManager } from "@earendil-works/pi-coding-agent";

test("forks and API duplicates own copies of only the selected user images", async t => {
  const root = mkdtempSync(join(tmpdir(), "piora-image-branch-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
  const { persistSessionImages, sessionImageDirectory } = await jiti.import("./session-images.ts");
  const { createConversationFork } = await jiti.import("../session-fork.ts");
  const { persistLazySessionManager } = await jiti.import("../session-persistence.ts");
  const { cacheSessionPath, resolveSessionPath } = await jiti.import("../session-reader.ts");
  const { POST } = await jiti.import("../../app/api/sessions/[id]/duplicate/route.ts");

  const directory = join(root, "saved");
  const manager = SessionManager.create(root, directory);
  const id = manager.getSessionId();
  const source = manager.getSessionFile();
  const [first, second, ignored, corrupt] = persistSessionImages(source, ["poster", "next", "assistant", "bad"].map(value =>
    ({ mimeType: "image/png", data: Buffer.from(value).toString("base64") })));
  writeFileSync(corrupt.path, "changed");
  const ref = image => ({ storedName: image.storedName });
  const content = [{ type: "text", text: "saved" }];
  manager.appendMessage({ role: "user", content, timestamp: 1,
    pioraImageFiles: [ref(first), ref(first), ref(corrupt), { storedName: "../unsafe" }] });
  const anchor = manager.appendMessage({ role: "assistant", content, timestamp: 2, pioraImageFiles: [ref(ignored)] });
  manager.appendMessage({ role: "user", content, timestamp: 3, pioraImageFiles: [ref(second)] });
  persistLazySessionManager(manager);
  cacheSessionPath(id, source);

  const fork = createConversationFork(source, directory, anchor, true);
  const response = await POST(new Request("http://localhost/api/sessions/" + id + "/duplicate", { method: "POST" }),
    { params: Promise.resolve({ id }) });
  const result = await response.json();
  assert.equal(response.status, 200, result.error);
  const duplicate = await resolveSessionPath(result.sessionId);
  assert.deepEqual(readdirSync(sessionImageDirectory(fork)), [first.storedName]);
  assert.deepEqual(readdirSync(sessionImageDirectory(duplicate)).sort(), [first.storedName, second.storedName].sort());
  writeFileSync(first.path, "edit original");
  assert.equal(readFileSync(join(sessionImageDirectory(fork), first.storedName), "utf8"), "poster");
  assert.equal(readFileSync(join(sessionImageDirectory(duplicate), first.storedName), "utf8"), "poster");
});
