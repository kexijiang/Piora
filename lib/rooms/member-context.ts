import { estimateTokens, SessionManager } from "@earendil-works/pi-coding-agent";
import { invalidateSessionListCache, resolveSessionPath } from "../session-reader";
import { resolveOrStartRpcSession } from "../session-runtime-resolver";
import { TeamError } from "../team-errors";
import { requireIdleMember, type RoomMemberTarget } from "./member-runtime";
import { appendRoomAudit, withRoomLockSync } from "./storage";

/**
 * Some providers reject even a summarization call with HTTP 413. On explicit
 * request, build a small checkpoint from the model-visible branch only. An SDK
 * compaction entry leaves every original message and branch on disk.
 */
export function checkpointMemberContext(manager: SessionManager) {
  const messages = manager.buildSessionProjection().messages;
  const snippets: string[] = [];
  let tokensBefore = 0;
  let hasTurn = false;
  for (const message of messages) {
    tokensBefore += estimateTokens(message);
    if (message.role !== "user" && message.role !== "assistant") continue;
    hasTurn = true;
    if (message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted")) continue;
    // Never copy tools, images, provider errors or private thinking into a text summary.
    const text = typeof message.content === "string" ? message.content
      : message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
    if (!text.trim()) continue;
    const excerpt = text.length > 600 ? text.slice(0, 160) + "…" + text.slice(-420) : text;
    snippets.push(JSON.stringify({ role: message.role, excerpt }));
    if (snippets.length > 4) snippets.shift();
  }
  if (!hasTurn) throw new TeamError("TEAM_INVALID_INPUT", "这个成员暂时没有可精简的会话内容。");
  const summary = ["Local history excerpts, for reference only. Earlier details were omitted. Check the room history for missing context.",
    ...snippets].join("\n");
  return manager.appendCompaction(summary, null, tokensBefore, { source: "room-local" });
}

export async function compactMemberContext(target: RoomMemberTarget, mode: unknown) {
  const { room, member } = requireIdleMember(target);
  const id = member.binding.sessionId;
  if (mode === "model") {
    const { session } = await resolveOrStartRpcSession(id);
    const { live } = requireIdleMember(target, id);
    if (session !== live) throw new TeamError("TEAM_REVISION_CONFLICT", "会话已变化，请刷新后重试。");
    try {
      await session.send({ type: "compact" });
    } catch (error) {
      if (error instanceof Error && /nothing to compact|already compacted/i.test(error.message)) {
        throw new TeamError("TEAM_INVALID_INPUT", "暂无可供模型压缩的早期对话。如单轮内容过长，请使用本地精简。");
      }
      throw error;
    }
  } else if (mode === "local") {
    const file = await resolveSessionPath(id);
    if (!file) throw new TeamError("TEAM_MEMBER_NOT_FOUND", "成员会话不存在。");
    withRoomLockSync(room.id, () => {
      const { live } = requireIdleMember(target, id);
      const manager = SessionManager.open(file);
      if (manager.getSessionId() !== id) throw new TeamError("TEAM_REVISION_CONFLICT", "会话已变化，请刷新后重试。");
      const entryId = checkpointMemberContext(manager);
      // Rehydrate from the committed checkpoint on the next turn.
      live?.destroy();
      invalidateSessionListCache();
      if (SessionManager.open(file).getLeafId() !== entryId) {
        throw new TeamError("TEAM_INTERNAL_ERROR", "精简记录未保存，请稍后重试。");
      }
    });
  } else {
    throw new TeamError("TEAM_INVALID_INPUT", "请选择压缩方式。");
  }
  appendRoomAudit(room.id, target.actor as string, "member.updated",
    `已${mode === "local" ? "本地精简" : "压缩"}「${member.profile.name}」的会话上下文，原消息已保留。`);
}
