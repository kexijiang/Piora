import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

test("commit message API uses the selected repository index and the default model without committing", async t => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "piora-git-message-")));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  git("init", "--quiet");
  const stub = path.join(cwd, "fixture.ts");
  await writeFile(stub, `
    export const state = { calls: [], result: "调整列表间距", beforeReturn: null };
    export const getAllowedFileRoots = async () => new Set([${JSON.stringify(cwd)}]);
    export const readDefaultModel = () => ({ provider: "test", modelId: "second" });
    export const createTrustedModelServices = async cwd => ({
      settingsManager: { getEnabledModels: () => [] },
      modelRuntime: { completeSimple: async (model, input, options) => {
        state.calls.push({ cwd, model, input, options });
        await state.beforeReturn?.();
        return { stopReason: "stop", content: [{ type: "text", text: state.result }] };
      } },
    });
    export const resolveVisibleModels = async () => ({ visible: ["first", "second"].map(id => ({ id, provider: "test" })) });
    export const selectInitialModelScope = (scope, {defaultModel}) => ({ model: scope.visible.find(m => m.id === defaultModel?.modelId) });
    export const getComposerAssistanceReasoning = () => undefined;
  `);
  const alias = Object.fromEntries(["file-access", "default-model-store", "model-runtime-context", "model-scope",
    "composer-assistance/reasoning"].map(name => ["@/lib/" + name, stub]));
  const jiti = createJiti(import.meta.url, { alias: { ...alias, "@": path.resolve(import.meta.dirname, "../../..") } });
  const { POST } = await jiti.import("./commit-message/route.ts");
  const { state } = await jiti.import(stub);
  const request = (directory = cwd) => POST(new Request("http://localhost:30141/api/git/commit-message", {
    method: "POST", headers: { host: "localhost:30141", "content-type": "application/json" },
    body: JSON.stringify({ cwd: directory, diff: "client-supplied change" }),
  }));
  assert.equal((await request(path.dirname(cwd))).status, 403);
  assert.equal((await (await request()).json()).code, "no_staged");
  assert.equal(state.calls.length, 0);
  await writeFile(path.join(cwd, ".env.local"), "SKIP_PRIVATE_FILE=1\n");
  await writeFile(path.join(cwd, "list.ts"), "const gap = 8;\nconst token = 'private-example';\n");
  git("add", "--force", "--", ".env.local", "list.ts");
  await writeFile(path.join(cwd, "list.ts"), "unstaged edit\n");
  const status = git("status", "--porcelain");
  const response = await request();
  assert.deepEqual(await response.json(), { message: "调整列表间距", truncated: false });
  assert.equal(git("status", "--porcelain"), status);
  const { model, input, options } = state.calls[0];
  assert.equal(model.id, "second");
  assert.match(input.systemPrompt, /简体中文/);
  assert.match(input.messages[0].content, /gap = 8/);
  assert.doesNotMatch(input.messages[0].content, /private-example|SKIP_PRIVATE_FILE|unstaged edit|client-supplied/);
  assert.equal(options.maxRetries, 0);
  state.result = "Not a Chinese message";
  assert.equal((await (await request()).json()).code, "invalid_message");
  state.result = "重新调整列表";
  state.beforeReturn = () => git("add", "--", "list.ts");
  assert.equal((await (await request()).json()).code, "stale_diff");
  state.beforeReturn = null;
  await writeFile(path.join(cwd, "large.txt"), "a".repeat(32000));
  git("add", "--", "large.txt");
  assert.equal((await (await request()).json()).truncated, true);
  assert.ok(state.calls.at(-1).input.messages[0].content.length < 24100);
});
