// Protocol probe only. Do not enumerate applications, capture a screen or send input.
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { DshDesktopBackend } = await jiti.import("../../lib/computer/dsh.ts");
let requested = 0;
const backend = new DshDesktopBackend(async () => { requested++; return false; });
try {
  await backend.connect(AbortSignal.timeout(150_000));
  assert.equal(requested, 0);
  console.log(JSON.stringify({ profile: "cua-mcp", connected: true, apiReference: true, consent: "elicit", desktopActions: 0 }));
} finally {
  await backend.close();
}
