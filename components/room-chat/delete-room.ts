import { getRoomMemberSessionId, type CollaborationRoom } from "@/lib/room-types";
import { requestConfirmation } from "../ConfirmDialog";

export async function confirmAndDeleteRoom(room: CollaborationRoom, locale: string) {
  const zh = locale === "zh-CN";
  const coordinator = room.members.find(m => m.memberId === room.coordination.coordinatorMemberId)
    ?? room.members.find(m => getRoomMemberSessionId(m) === room.coordination.coordinatorSessionId);
  const actor = coordinator && getRoomMemberSessionId(coordinator);
  if (!actor) throw new Error(zh ? "群聊没有可用的协调者会话，无法删除。" : "The group coordinator is unavailable.");
  const confirmed = await requestConfirmation({
    title: zh ? "删除群聊" : "Delete group",
    message: zh ? `确定删除“${room.name}”吗？群聊消息、任务、共享产物和配置记录都会被永久删除，无法撤销。`
      : `Delete “${room.name}”? All messages, tasks, shared artifacts and group settings will be permanently removed. This cannot be undone.`,
    confirmLabel: zh ? "删除群聊" : "Delete group",
    tone: "danger",
    focusCancel: true,
  });
  if (!confirmed) return false;
  const response = await fetch(`/api/rooms/${encodeURIComponent(room.id)}?sessionId=${encodeURIComponent(actor)}`, { method: "DELETE" });
  const data = await response.json() as { success?: boolean; error?: unknown };
  if (!response.ok || !data.success) {
    const error = data.error;
    const message = error && typeof error === "object" && "message" in error ? error.message : error;
    throw new Error(typeof message === "string" && message.trim() ? message : `HTTP ${response.status}`);
  }
  return true;
}
