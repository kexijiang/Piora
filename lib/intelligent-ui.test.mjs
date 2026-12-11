import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { createSdkTestFixture } from "./pi-sdk-test-fixture.mjs";

const jiti = createJiti(import.meta.url);
const { parseReplyCard, cardResults, cardValues } = await jiti.import("./intelligent-ui/card.ts");
const { writeLaboratorySettings } = await jiti.import("./laboratory-settings.ts");
const { default: registerIntelligentUi } = await jiti.import("../extensions/piora-intelligent-ui.ts");

const shopping = {
  version: 1, title: "Shopping list", summary: "Adjust serving sizes.", display: "table",
  fields: [
    { id: "people", kind: "range", label: "People", initial: 4, min: 1, max: 20, step: 1 },
    { id: "extra", kind: "choice", label: "Extra drinks", initial: 0, options: [{ value: 0, label: "None" }, { value: 3, label: "Three" }] },
    { id: "party", kind: "toggle", label: "Party", initial: false },
  ],
  rows: [
    { label: "Drinks", operation: "product", args: ["people", 2], unit: "bottles" },
    { label: "Extra", operation: "sum", args: ["party", "extra"] },
    { label: "Ratio", operation: "divide", args: ["people", "extra"] },
  ],
};

test("cards compute known amounts and ignore invalid saved values", () => {
  const card = parseReplyCard(JSON.stringify(shopping));
  assert.ok(card);
  const values = cardValues(card, { people: 7, extra: 4, party: true });
  assert.deepEqual(values, { people: 7, extra: 0, party: true });
  assert.deepEqual(cardResults(card, values).map(row => row.value), [14, 1, null]);
  assert.deepEqual(cardValues(card, { people: 1.5, extra: "3", party: 1 }), { people: 4, extra: 0, party: false });
});

test("malformed, oversized, and unknown cards cannot execute actions or evaluate freeform expressions", () => {
  for (const raw of [
    "{",
    JSON.stringify({ ...shopping, title: "x".repeat(12_000) }),
    JSON.stringify({ ...shopping, version: 2 }),
    JSON.stringify({ ...shopping, fields: [...shopping.fields, shopping.fields[0]] }),
    JSON.stringify({ ...shopping, onClick: "fetch" }),
    JSON.stringify({ ...shopping, rows: [{ label: "Results", operation: "fetch", args: [] }] }),
    JSON.stringify({ ...shopping, rows: [{ label: "Expression", operation: "sum", args: ["people * 2"] }] }),
  ]) assert.equal(parseReplyCard(raw), null);
});

test("real SDK receives guidance only for opted-in turns of the same cached session", { timeout: 30_000 }, async t => {
  const fixture = await createSdkTestFixture(t, {
    extension: registerIntelligentUi,
    step: ({ index }) => [{ type: "text", text: index === 1 ? `Example\n\n\`\`\`piora-ui\n${JSON.stringify(shopping)}\n\`\`\`` : "A plain reply" }],
  });
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  const session = await fixture.create();
  await session.prompt("Can you build a shopping calculator?");
  writeLaboratorySettings({ intelligentUiEnabled: true });
  await session.prompt("Build a shopping calculator now");
  writeLaboratorySettings({ intelligentUiEnabled: false });
  await session.prompt("Current values from Shopping list\nPeople = 7\nHow many drinks?");
  assert.doesNotMatch(fixture.requests[0].systemPrompt, /piora-ui/);
  assert.match(fixture.requests[1].systemPrompt, /piora-ui/);
  assert.doesNotMatch(fixture.requests[2].systemPrompt, /piora-ui/);
  assert.match(JSON.stringify(fixture.requests[2].messages), /People = 7/);
  assert.match(JSON.stringify(session.sessionManager.getBranch()), /piora-ui/, "closed cards remain in saved assistant messages");
  assert.deepEqual(fixture.requests.map(request => request.tools), [[], [], []]);
});
