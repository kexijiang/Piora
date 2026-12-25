import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createJiti } from "jiti";
const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "..") } });
const { readLaboratorySettings, writeLaboratorySettings, getLaboratorySettingsPath } = await jiti.import("./laboratory-settings.ts");
const { GET, PUT } = await jiti.import("../app/api/settings/laboratory/route.ts");

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "piora-laboratory-"));
  const previousDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  t.after(async () => {
    if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousDir;
    await rm(directory, { recursive: true, force: true });
  });
}
const put = body => PUT(new Request("http://localhost/api/settings/laboratory", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

const preferences = (planGoalEnabled, intelligentUiEnabled = false, turnFlowEnabled = true, designToHarmonyEnabled = false, browserPreviewEnabled = true) =>
  ({ planGoalEnabled, intelligentUiEnabled, turnFlowEnabled, designToHarmonyEnabled, browserPreviewEnabled, sshWorkbenchEnabled: false });

test("SSH workbench is opt-in on new and upgraded profiles, persists independently and can be disabled", async t => {
  await fixture(t);
  assert.equal(readLaboratorySettings().sshWorkbenchEnabled, false);
  writeLaboratorySettings({ planGoalEnabled: true });
  await writeFile(getLaboratorySettingsPath(), '{"browserPreviewEnabled":true}');
  assert.equal(readLaboratorySettings().sshWorkbenchEnabled, false);
  assert.equal((await put({ sshWorkbenchEnabled: "true" })).status, 400);
  assert.equal((await put({ sshWorkbenchEnabled: true })).status, 200);
  assert.deepEqual(readLaboratorySettings(), { ...preferences(true, false, true, false, true), sshWorkbenchEnabled: true });
  assert.deepEqual(await (await put({ sshWorkbenchEnabled: false })).json(), preferences(true, false, true, false, true));
});

test("chat browser preview defaults on for new and legacy profiles and preserves a saved opt-out", async t => {
  await fixture(t);
  assert.equal((await (await GET()).json()).browserPreviewEnabled, true);
  writeLaboratorySettings({ turnFlowEnabled: false });
  await writeFile(getLaboratorySettingsPath(), '{"turnFlowEnabled":false}');
  assert.deepEqual(readLaboratorySettings(), preferences(true, false, false));
  assert.equal((await (await GET()).json()).browserPreviewEnabled, true);
  assert.equal((await put({ browserPreviewEnabled: "false" })).status, 400);
  assert.equal(readLaboratorySettings().browserPreviewEnabled, true);
  assert.deepEqual(await (await put({ browserPreviewEnabled: false })).json(), preferences(true, false, false, false, false));
  writeLaboratorySettings({ designToHarmonyEnabled: true });
  assert.deepEqual(readLaboratorySettings(), preferences(true, false, false, true, false));
  assert.equal((await (await GET()).json()).browserPreviewEnabled, false);
  assert.deepEqual(await (await put({ browserPreviewEnabled: true })).json(), preferences(true, false, false, true, true));
  assert.deepEqual(readLaboratorySettings(), preferences(true, false, false, true, true));
});

test("Design to Harmony is opt-in and independent of the other experiments", async t => {
  await fixture(t);
  assert.deepEqual(await (await GET()).json(), preferences(true));
  assert.deepEqual(await (await put({ designToHarmonyEnabled: true })).json(), preferences(true, false, true, true));
  assert.deepEqual(await (await put({ turnFlowEnabled: false })).json(), preferences(true, false, false, true));
  assert.equal((await put({ designToHarmonyEnabled: 1 })).status, 400);
  assert.deepEqual(readLaboratorySettings(), preferences(true, false, false, true));
  assert.deepEqual(await (await put({ designToHarmonyEnabled: false })).json(), preferences(true, false, false));
});

test("laboratory defaults Plan and Goal on and Intelligent UI off, and preserves independent settings", async t => {
  await fixture(t);
  assert.deepEqual(readLaboratorySettings(), preferences(true));
  assert.deepEqual(await (await GET()).json(), preferences(true));
  writeLaboratorySettings({ planGoalEnabled: false });
  await writeFile(getLaboratorySettingsPath(), '{"planGoalEnabled":false}');
  assert.deepEqual(readLaboratorySettings(), preferences(false));
  assert.deepEqual(await (await put({ intelligentUiEnabled: true })).json(), preferences(false, true));
  const disabled = await put({ planGoalEnabled: false });
  assert.equal(disabled.status, 200);
  assert.deepEqual(await disabled.json(), preferences(false, true));
  assert.deepEqual(await (await GET()).json(), preferences(false, true));
  assert.deepEqual(await (await put({ planGoalEnabled: true })).json(), preferences(true, true));
  await rm(getLaboratorySettingsPath(), { force: true });
  assert.deepEqual(readLaboratorySettings(), preferences(true));
});

test("turn flow defaults on for new and legacy profiles and preserves a saved opt-out", async t => {
  await fixture(t);
  assert.deepEqual(await (await GET()).json(), preferences(true, false, true));
  writeLaboratorySettings({ planGoalEnabled: false });
  await writeFile(getLaboratorySettingsPath(), '{"planGoalEnabled":false,"intelligentUiEnabled":true}');
  assert.deepEqual(await (await GET()).json(), preferences(false, true, true));
  assert.deepEqual(await (await put({ turnFlowEnabled: false })).json(), preferences(false, true, false));
  assert.deepEqual(readLaboratorySettings(), preferences(false, true, false));
  assert.deepEqual(await (await put({ planGoalEnabled: true })).json(), preferences(true, true, false));
  assert.deepEqual(await (await GET()).json(), preferences(true, true, false));
  assert.deepEqual(await (await put({ turnFlowEnabled: true })).json(), preferences(true, true, true));
  assert.deepEqual(readLaboratorySettings(), preferences(true, true, true));
  assert.deepEqual(await (await put({ intelligentUiEnabled: false })).json(), preferences(true, false, true));
  assert.deepEqual(await (await GET()).json(), preferences(true, false, true));
  assert.deepEqual(await (await put({ turnFlowEnabled: false })).json(), preferences(true, false, false));
  assert.deepEqual(readLaboratorySettings(), preferences(true, false, false));
});

test("laboratory API rejects coercion, missing fields and unknown settings without changing saved state", async t => {
  await fixture(t); writeLaboratorySettings({ planGoalEnabled: true });
  for (const body of [null, [], {}, { planGoalEnabled: "true" }, { planGoalEnabled: 1 }, { planGoalEnabled: false, unknown: true },
    { intelligentUiEnabled: "false" }, { turnFlowEnabled: "true" }, { planGoalEnabled: false, turnFlowEnabled: null }]) {
    const response = await put(body);
    assert.equal(response.status, 400);
    assert.equal(typeof (await response.json()).error, "string");
    assert.deepEqual(readLaboratorySettings(), preferences(true));
  }
});

test("corrupt saved settings fail closed and can be repaired through a valid PUT", async t => {
  await fixture(t); writeLaboratorySettings({ planGoalEnabled: true });
  await writeFile(getLaboratorySettingsPath(), '{"planGoalEnabled":"true"}');
  assert.throws(readLaboratorySettings, /invalid/);
  assert.equal((await GET()).status, 500);
  assert.equal((await put({ planGoalEnabled: false })).status, 200);
  assert.deepEqual(readLaboratorySettings(), preferences(false));
});

test("laboratory API bounds JSON request bodies before parsing", async t => {
  await fixture(t);
  assert.equal((await put({ planGoalEnabled: false, oversized: "x".repeat(1_024) })).status, 413);
  assert.deepEqual(readLaboratorySettings(), preferences(true));
});
