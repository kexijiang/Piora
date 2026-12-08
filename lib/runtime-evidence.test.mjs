import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const runtime = await jiti.import("./runtime-evidence.ts");

test("runtime verification accepts direct successful checks and rejects masked or compound shell commands", () => {
  assert.equal(runtime.runtimeVerificationLabel("npm test"), "test suite");
  assert.equal(runtime.runtimeVerificationLabel("npm.cmd test"), "test suite");
  assert.equal(runtime.runtimeVerificationLabel("npm run typecheck"), "typecheck");
  assert.equal(runtime.runtimeVerificationLabel("node_modules\\.bin\\tsc --noEmit"), "TypeScript typecheck");
  assert.equal(runtime.runtimeVerificationLabel("node_modules/.bin/tsc --noEmit"), "TypeScript typecheck");
  assert.equal(runtime.runtimeVerificationLabel("npx eslint components/RoomWorkspace.tsx"), "ESLint check");
  assert.equal(runtime.runtimeVerificationLabel("npx vitest run"), "JavaScript test suite");
  assert.equal(runtime.runtimeVerificationLabel("node.exe --test lib/rooms/usage.test.mjs"), "Node.js test suite");
  for (const command of ["npm test && git diff --check", "npm test || true", "npm test; exit 0", "npm test\necho ok", "npm test | tee out.log", "npm test &", "npm test\n", "npm test" + " ".repeat(2000), "npx eslint --help"]) {
    assert.equal(runtime.runtimeVerificationLabel(command), undefined, command);
  }
});

test("runtime verification requires a successful structured process exit", () => {
  const args = { command: "node --test lib/rooms/usage.test.mjs" };
  assert.equal(runtime.verifiedRuntimeCheck(args, { structuredContent: { exit_code: 0 } }, false), "Node.js test suite");
  assert.equal(runtime.verifiedRuntimeCheck(args, { structuredContent: { exit_code: 1 } }, false), undefined);
  assert.equal(runtime.verifiedRuntimeCheck(args, { structuredContent: { exit_code: 0 } }, true), undefined);
  assert.equal(runtime.verifiedRuntimeCheck(args, { content: [{ type: "text", text: "Exit 0" }] }, false), undefined);
});
