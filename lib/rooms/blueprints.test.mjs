import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { ROOM_BLUEPRINTS, getRoomBlueprintMembers, memberAvatarTone } = await jiti.import("./blueprints.ts");
const { createManagedRoom } = await jiti.import("../room-creation.ts");
const { getRoom } = await jiti.import("../room-store.ts");

test("room blueprints provide localized presets and deterministic avatar tones", () => {
  assert.ok(ROOM_BLUEPRINTS.length >= 5);
  for (const blueprint of ROOM_BLUEPRINTS) {
    for (const locale of ["zh-CN", "en"]) {
      const members = getRoomBlueprintMembers(blueprint.id, locale);
      assert.ok(members.length >= 2);
      for (const member of members) {
        assert.ok(member.name.trim().length > 0);
        if (blueprint.id !== "blank") {
          assert.ok(member.roleDescription.trim().length > 0);
          assert.ok(member.systemPrompt.trim().length > 0);
          assert.ok(member.personality.length > 0);
        }
      }
    }
  }
  const toneA = memberAvatarTone("member-alpha");
  assert.equal(toneA, memberAvatarTone("member-alpha"));
  assert.ok(toneA >= 0 && toneA <= 5);
});

test("createManagedRoom persists custom blueprint systemPrompt, personality, and capabilities", async (t) => {
  const prevRoot = process.env.PIORA_ROOMS_ROOT;
  const root = mkdtempSync(join(tmpdir(), "piora-blueprints-"));
  const projectDir = mkdtempSync(join(tmpdir(), "piora-blueprints-proj-"));
  process.env.PIORA_ROOMS_ROOT = root;
  t.after(() => {
    if (prevRoot === undefined) delete process.env.PIORA_ROOMS_ROOT;
    else process.env.PIORA_ROOMS_ROOT = prevRoot;
    rmSync(root, { recursive: true, force: true });
    rmSync(projectDir, { recursive: true, force: true });
  });

  const presetMembers = getRoomBlueprintMembers("debate-table", "zh-CN");
  let provisionedCount = 0;
  const created = await createManagedRoom(
    {
      clientCreationId: "blueprint-creation-001",
      name: "辩论测试群",
      cwd: projectDir,
      template: "custom",
      agents: presetMembers,
    },
    {
      resolveProfile: async (_room, profile) => profile,
      provision: async (_room, _profile, memberId) => {
        provisionedCount += 1;
        return {
          sessionId: `sess-${memberId}`,
          cwd: projectDir,
          projectRoot: projectDir,
          managedByPiora: true,
          boundAt: Date.now(),
          status: "ready",
        };
      },
    },
  );

  assert.equal(provisionedCount, 3);
  const loaded = getRoom(created.id);
  assert.equal(loaded.coordination.mode, "manual");
  assert.equal(loaded.members.length, 3);
  assert.equal(loaded.members[0].profile.name, "正方策略师");
  assert.match(loaded.members[1].profile.systemPrompt, /魔鬼代言人/);
  assert.deepEqual(loaded.members[2].profile.capabilities, ["synthesis", "decision-making"]);
});
