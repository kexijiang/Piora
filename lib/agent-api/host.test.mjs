import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

test("a local bridge creates durable Piora sessions and can switch only inside its pinned workspace", { timeout: 90_000 }, async () => {
  const tmp = await mkdtemp(join(tmpdir(), "piora-v1-host-"));
  const previous = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PIORA_HOME: process.env.PIORA_HOME };
  let shutdown;
  try {
    process.env.PIORA_HOME = tmp;
    const agent = process.env.PI_CODING_AGENT_DIR = join(tmp, "agent");
    const cwd = join(tmp, "project"), other = join(tmp, "other");
    for (const path of [agent, cwd, other]) await mkdir(path);
    await writeFile(join(agent, "settings.json"), JSON.stringify({ quietStartup: true, enableTelemetry: false }));
    const jiti = createJiti(import.meta.url, { alias: { "@": new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") } });
    const { createBridgeHost } = await jiti.import("./host.ts");
    const { pinWorkspaceRoot } = await jiti.import("../file-changes/workspace-file.ts");
    const { destroyAllRpcSessions } = await jiti.import("../rpc/registry.ts");
    const { closeReadWorkers } = await jiti.import("../read-worker.ts");
    const { resetTeamRunStoreForTests } = await jiti.import("../team-run-store.ts");
    const { getSessionMessageRouter } = await jiti.import("../session-message-router.ts");
    shutdown = async () => { await destroyAllRpcSessions(); await closeReadWorkers(); resetTeamRunStoreForTests(); };
    const root = await pinWorkspaceRoot(await realpath(cwd));
    assert.ok(root);
    const host = createBridgeHost(root);
    const first = await host.create("First");
    const second = await host.create("Second");
    assert.notEqual(first, second);
    assert.deepEqual((await host.list()).map(s => s.id).sort(), [first, second].sort());
    const active = await host.select(first);
    assert.equal(active.sessionId, first);
    assert.equal((await host.select(second)).sessionId, second);
    const foreign = createBridgeHost(await pinWorkspaceRoot(other));
    assert.deepEqual(await foreign.list(), []);
    await assert.rejects(foreign.select(first), { status: 404 });
    await assert.rejects(foreign.dispatch(active, { message: "ignored", idempotencyKey: "x" }), { status: 409 });
    await assert.rejects(createBridgeHost({ ...root, identity: "changed" }).list(), { status: 503 });
    const receipt = await host.dispatch(active, { message: "/session", inputMode: "auto", idempotencyKey: "agent-v1:stats" });
    assert.ok(receipt.commandId);
    const duplicate = await host.dispatch(active, { message: "/session", inputMode: "auto", idempotencyKey: "agent-v1:stats" });
    assert.equal(duplicate.commandId, receipt.commandId);
    const router = getSessionMessageRouter();
    let command = await router.getCommand(receipt.commandId, first);
    const deadline = Date.now() + 15_000;
    while (!["completed", "failed", "cancelled"].includes(command.status) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 30));
      command = await router.getCommand(receipt.commandId, first);
    }
    assert.equal(command.status, "completed");
    assert.equal(command.operation.result.title, "chatCommands.statsReady");
  } finally {
    await shutdown?.();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
});
