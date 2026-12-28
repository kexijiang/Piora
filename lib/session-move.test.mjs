import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import test from "node:test";

const moveSource = await readFile(new URL("./session-move.ts", import.meta.url), "utf8");
const routeSource = await readFile(new URL("../app/api/sessions/[id]/move/route.ts", import.meta.url), "utf8");

test("moves a complete fork subtree and rewrites its project ownership atomically", () => {
  assert.match(moveSource, /descendants = new Set<string>\(\[sessionId\]\)/);
  assert.match(moveSource, /session\.parentSessionId && descendants\.has\(session\.parentSessionId\)/);
  assert.match(moveSource, /header\.cwd = targetCwd/);
  assert.match(moveSource, /movedPathBySource\.get\(sessionPathKey\(header\.parentSession\)\)/);
  assert.match(moveSource, /rename\(entry\.sourcePath, entry\.backupPath\)/);
  assert.match(moveSource, /rename\(entry\.temporaryPath, entry\.destinationPath\)/);
});

test("refuses to move live sessions and exposes the operation through a POST route", () => {
  assert.match(moveSource, /getRpcSession\(session\.id\)\?\.isRunning\(\)/);
  assert.match(moveSource, /SessionMoveError\("A session in this conversation tree is still running", 409\)/);
  assert.match(routeSource, /export async function POST/);
  assert.match(routeSource, /moveSessionTreeToCwd\(id, cwd\)/);
});

test("moving a chat keeps its original images beside the relocated session file", async t => {
  const root = await mkdtemp(join(tmpdir(), "piora-move-image-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  const jiti = createJiti(import.meta.url);
  const { closeReadWorkers } = await jiti.import("./read-worker.ts");
  t.after(async () => {
    await closeReadWorkers();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const { persistSessionImages, resolveSessionImagePath } = await jiti.import("./attachments/session-images.ts");
  const { persistLazySessionManager } = await jiti.import("./session-persistence.ts");
  const { moveSessionTreeToCwd } = await jiti.import("./session-move.ts");
  const { resolveSessionPath } = await jiti.import("./session-reader.ts");
  const cwd = join(root, "source"), destination = join(root, "target");
  await mkdir(cwd);
  await mkdir(destination);
  const manager = SessionManager.create(cwd);
  const source = manager.getSessionFile();
  const [{ storedName }] = persistSessionImages(source, [{ mimeType: "image/png", data: "cG9zdGVy" }]);
  manager.appendMessage({ role: "user", content: "a poster", timestamp: Date.now(), pioraImageFiles: [{ storedName }] });
  persistLazySessionManager(manager);
  const id = manager.getSessionId();
  await moveSessionTreeToCwd(id, destination);
  const moved = await resolveSessionPath(id);
  assert.notEqual(moved, source);
  assert.equal(SessionManager.open(moved).getCwd(), destination);
  assert.equal(resolveSessionImagePath(source, storedName), undefined);
  assert.equal(await readFile(resolveSessionImagePath(moved, storedName), "utf8"), "poster");
});
