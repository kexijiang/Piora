import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "piora-room-images-"));
process.env.PIORA_ROOMS_ROOT = root;
process.env.PI_CODING_AGENT_DIR = join(root, "agent");

const jiti = createJiti(import.meta.url, { alias: { "@": join(import.meta.dirname, "../..") } });
const rooms = await jiti.import("../room-store.ts");
const { ensureRoomSessionIsolation } = await jiti.import("../room-session-isolation.ts");
const { submitRoomMessage } = await jiti.import("../room-submissions.ts");
const { persistRoomImages } = await jiti.import("./images.ts");
const { GET: getImage } = await jiti.import("../../app/api/rooms/[id]/messages/[messageId]/images/[index]/route.ts");

const PNG_1X1_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const dispatched = [];

globalThis.__pioraSessionMessageRouter = {
  async dispatchSessionMessage(input) {
    const command = { ...input, commandId: randomUUID(), status: "queued" };
    dispatched.push(command);
    return command;
  },
  async getCommand(id) { return dispatched.find((cmd) => cmd.commandId === id); },
  subscribeEvents() { return () => {}; },
};

test.after(() => {
  delete globalThis.__pioraSessionMessageRouter;
  delete globalThis.__pioraRoomSubmissionFlights;
  delete process.env.PIORA_ROOMS_ROOT;
  delete process.env.PI_CODING_AGENT_DIR;
  rmSync(root, { recursive: true, force: true });
});

test("image attachments persist content-addressed, forward vision blocks to agents, and serve securely to room members", async () => {
  let r = rooms.createRoom({ name: "识图群", creator: { sessionId: randomUUID(), name: "视觉助手", cwd: root } });
  r = ensureRoomSessionIsolation(r.id);

  // Deduplication check
  const first = persistRoomImages(r.id, [{ type: "image", data: PNG_1X1_BASE64, mimeType: "image/png" }]);
  const second = persistRoomImages(r.id, [{ type: "image", data: PNG_1X1_BASE64, mimeType: "image/png" }]);
  assert.equal(first[0].sha256, second[0].sha256);
  assert.equal(first[0].storedName, second[0].storedName);

  // Image-only submission (empty text)
  const sent = await submitRoomMessage(r.id, {
    sessionId: r.members[0].binding.sessionId,
    clientPromptId: randomUUID(),
    content: "",
    images: [{ type: "image", data: PNG_1X1_BASE64, mimeType: "image/png" }],
  });
  assert.equal(sent.submission.status, "delivered");
  assert.equal(sent.message.content, "请查看图片。");
  assert.equal(sent.message.images?.length, 1);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].images?.length, 1);
  assert.equal(dispatched[0].images[0].mimeType, "image/png");
  assert.equal(dispatched[0].images[0].data, PNG_1X1_BASE64);

  // Authorized member can fetch image with proper Content-Type
  const params = Promise.resolve({ id: r.id, messageId: sent.message.id, index: "0" });
  const okRes = await getImage(new Request(`http://localhost/api?sessionId=${r.members[0].binding.sessionId}`), { params });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("content-type"), "image/png");
  const bytes = Buffer.from(await okRes.arrayBuffer());
  assert.equal(bytes.toString("base64"), PNG_1X1_BASE64);

  // Outsider is rejected
  const denied = await getImage(new Request("http://localhost/api?sessionId=outsider"), { params });
  assert.equal(denied.status, 403);
});
