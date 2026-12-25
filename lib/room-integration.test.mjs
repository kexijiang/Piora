import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { roomSettingsZh, roomSettingsEn } = await jiti.import("./i18n/messages/room-settings.ts");
const { FIRST_PARTY_EXTENSIONS } = await jiti.import("./first-party-extensions.ts");

const store = (await Promise.all([
  readFile(new URL("./room-store.ts", import.meta.url), "utf8"),
  readFile(new URL("./rooms/storage.ts", import.meta.url), "utf8"),
  readFile(new URL("./rooms/members.ts", import.meta.url), "utf8"),
  readFile(new URL("./rooms/messages.ts", import.meta.url), "utf8"),
  readFile(new URL("./rooms/tasks.ts", import.meta.url), "utf8"),
  readFile(new URL("./rooms/artifacts.ts", import.meta.url), "utf8"),
])).join("\n");
const extension = await readFile(new URL("../extensions/piora-room.ts", import.meta.url), "utf8");
const teamContextBuilder = await readFile(new URL("./team/context-builder.ts", import.meta.url), "utf8");
const settings = await readFile(new URL("../components/RoomSettingsDialog.tsx", import.meta.url), "utf8");
const header = await readFile(new URL("../components/room-chat/RoomHeader.tsx", import.meta.url), "utf8");
const deleteRoom = await readFile(new URL("../components/room-chat/delete-room.ts", import.meta.url), "utf8");
const shell = await readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
const chat = (await Promise.all([
  readFile(new URL("./room-chat.ts", import.meta.url), "utf8"),
  readFile(new URL("./rooms/chat-context.ts", import.meta.url), "utf8"),
])).join("\n");
const staging = await readFile(new URL("../scripts/stage-standalone.mjs", import.meta.url), "utf8");
const coordinator = await readFile(new URL("./room-coordinator.ts", import.meta.url), "utf8");
const api = await readFile(new URL("../app/api/rooms/[id]/route.ts", import.meta.url), "utf8");
const eventsApi = await readFile(new URL("../app/api/rooms/[id]/events/route.ts", import.meta.url), "utf8");

test("collaboration rooms expose shared and private persisted regions", () => {
  assert.match(store, /"shared", "messages\.jsonl"/);
  assert.match(store, /"private"/);
  assert.match(store, /appendPrivateNote/);
  assert.match(store, /subscribeRoom/);
});

test("coordinator dispatch uses leases, dedupe, and bounded concurrency", () => {
  assert.match(store, /dedupeKey/);
  assert.match(store, /最大并发数/);
  assert.match(store, /leaseDurationMs/);
  assert.match(store, /requireLease/);
  assert.match(coordinator, /claimRoomTask/);
  assert.match(coordinator, /releaseRoomTaskLease/);
  assert.match(coordinator, /PIORA COORDINATOR TASK/);
  assert.match(api, /dispatchReadyRoomTasks/);
});

test("Room tasks expose the shared TaskRun projection without replacing Room leases", () => {
  assert.match(api, /projectRoomTaskRun/);
  assert.match(api, /taskRuns:/);
  assert.match(eventsApi, /taskRunFor/);
  assert.match(eventsApi, /taskRun:/);
  assert.match(store, /requireLease/);
});

test("worktree-aware tasks publish shared artifacts without workspace collisions", () => {
  assert.match(store, /use a separate worktree for parallel work/);
  assert.match(store, /publishRoomArtifact/);
  assert.match(store, /Artifact source must stay inside/);
  assert.match(extension, /Type\.Literal\("publish_artifact"\)/);
  assert.match(coordinator, /Worktree branch/);
  assert.match(api, /export async function DELETE/);
});

test("room extension and first-class group chat support multi-session communication", () => {
  assert.match(extension, /name: "piora_room"/);
  assert.match(extension, /Type\.Literal\("send_shared"\)/);
  assert.match(extension, /before_agent_start/);
  assert.match(extension, /buildDynamicRoomChatContext/);
  assert.match(chat, /PIORA GROUP CHAT/);
  assert.match(chat, /relayRoomReply/);
  assert.match(chat, /dispatchExplicitRoomMentions/);
  assert.match(chat, /runtime scheduler/);
  assert.match(chat, /emitRoomPresence/);
  assert.match(chat, /getLastAssistantText/);
  assert.match(extension, /replyTo/);
  assert.match(extension, /dispatchExplicitRoomMentions/);
  assert.equal(
    FIRST_PARTY_EXTENSIONS.some(({ id, fileName, profiles }) => (
      id === "piora:room"
      && fileName === "piora-room.ts"
      && profiles.includes("normal")
      && !profiles.includes("device-control")
    )),
    true,
  );
  assert.match(staging, /extensions\/piora-room\.ts/);
  assert.match(staging, /\["Piora runtime support modules", "lib"\]/);
});

test("collaboration settings manage room identity, Agent bindings, roles, and workspace contracts", () => {
  assert.match(settings, /action: "update_room"/);
  assert.match(settings, /method: "PATCH"/);
  assert.match(settings, /expectedRevision: draft\.revision/);
  assert.match(settings, /targetSessionId: draft\.sessionId/);
  assert.match(settings, /action: "add_member"/);
  assert.match(settings, /targetSessionId/);
  assert.match(settings, /action: "update_workspace"/);
  assert.match(settings, /label=\{t\("roomSettings\.persona"\)\}/);
  for (const [key, label] of Object.entries({ persona: "成员设定（可选）", role: "任务编排职责", sharedWorkspace: "共享工作区", recentChanges: "最近变更" })) {
    const id = `roomSettings.${key}`;
    assert.ok(settings.includes(`t("${id}")`));
    assert.equal(roomSettingsZh[id], label);
    assert.ok(roomSettingsEn[id] && !/\p{Script=Han}/u.test(roomSettingsEn[id]));
  }
  assert.match(api, /updateRoomProfile/);
  assert.match(api, /updateRoomMember/);
  assert.match(api, /updateRoomWorkspace/);
  assert.match(api, /listRoomAudit/);
  assert.match(extension, /buildDynamicTeamContext\(sessionId\)/);
  assert.match(teamContextBuilder, /Workspace contract/);
});

test("room header and settings share confirmation and clear the selected workspace only on successful deletion", () => {
  for (const entry of [header, settings]) {
    assert.match(entry, /if \(await confirmAndDeleteRoom\(room, locale\)\) onRoomDeleted\(room\.id\)/);
  }
  assert.match(deleteRoom, /await requestConfirmation/);
  assert.match(deleteRoom, /focusCancel: true/);
  assert.match(deleteRoom, /if \(!confirmed\) return false;[\s\S]*method: "DELETE"/);
  assert.match(deleteRoom, /!response\.ok \|\| !data\.success/);
  assert.match(settings, /title=\{t\("roomSettings\.deleteWarning"\)\}/);
  assert.match(roomSettingsZh["roomSettings.deleteWarning"], /永久删除群聊消息、任务、共享产物和所有协作配置/);
  assert.match(roomSettingsEn["roomSettings.deleteWarning"], /Permanently delete group messages/);
  assert.match(shell, /const handleRoomDeleted/);
  assert.match(shell, /onRoomDeleted=\{handleRoomDeleted\}/);
  assert.match(shell, /setRefreshKey\(\(key\) => key \+ 1\)/);
});
