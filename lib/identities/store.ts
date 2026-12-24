import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { writePrivateFileAtomicSync } from "../atomic-file.ts";
import { getRuntimeAgentDataDirectory } from "../runtime-home.ts";
import type { SessionInfo } from "../types.ts";
import { identityBadge } from "./types.ts";
import { identityTones, starterIdentities, type IdentityDirectory, type IdentityDraft, type IdentityModel, type IdentityOverrides } from "./types.ts";

export class IdentityError extends Error {
  readonly name = "IdentityError";
  constructor(message: string, readonly status = 400) { super(message); }
}
export const directoryFile = () => join(getRuntimeAgentDataDirectory(), "piora", "identities", "directory.json");
export function readDirectory(): IdentityDirectory {
  const file = directoryFile();
  if (!existsSync(file)) return { version: 1, identities: [], directs: [], notes: [], forgotten: [] };
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (data?.version === 1 && [data.identities, data.directs, data.notes, data.forgotten].every(Array.isArray)) {
      return data;
    }
  } catch { /* Never expose a JSON fragment containing private notes in an API error. */ }
  throw new IdentityError("智能体资料无法读取，请检查数据文件。", 500);
}

/** Keep the session index and user-edited conversation titles intact. */
export function withDirectIdentities(sessions: SessionInfo[]) {
  if (!sessions.length || !existsSync(directoryFile())) return sessions;
  try {
    const { directs, identities } = readDirectory();
    const bySession = new Map(directs.map(d => [d.sessionId, d]));
    const people = new Map(identities.map(p => [p.id, identityBadge(p)]));
    return sessions.map(s => {
      const binding = bySession.get(s.id);
      const identity = binding && people.get(binding.identityId);
      if (!identity) return s;
      const name = !s.name || s.name === binding.initialName ? identity.name : s.name;
      return { ...s, name, identity };
    });
  } catch { return sessions; }
}

export function markDirectModelChoice(...sessionIds: string[]) {
  if (!existsSync(directoryFile())) return;
  try {
    const ids = new Set(sessionIds);
    if (!readDirectory().directs.some(d => !d.manualModel && ids.has(d.sessionId))) return;
    changeDirectory(data => {
      for (const d of data.directs) if (ids.has(d.sessionId)) d.manualModel = true;
    });
  } catch { /* Model selection already succeeded; leave unrelated chats usable. */ }
}

/** Hold this lock only for synchronous local metadata changes. Never wait for models here. */
export function changeDirectory<T>(mutate: (data: IdentityDirectory) => T): T {
  const file = directoryFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const release = lockfile.lockSync(file, { realpath: false, stale: 30_000 });
  try {
    const data = readDirectory();
    const result = mutate(data);
    writePrivateFileAtomicSync(file, JSON.stringify(data));
    return result;
  } finally { release(); }
}

export function identityText(raw: unknown, max: number, optional = false) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if ((!optional && !value) || value.length > max || /\0|\[PIORA TEAM|leaseToken/i.test(value)) {
    throw new IdentityError("请输入有效的名称或内容，并检查字数。");
  }
  return value;
}
function modelRef(raw: unknown): IdentityModel | undefined {
  if (raw == null) return;
  if (typeof raw !== "object" || !("provider" in raw) || !("modelId" in raw)) throw new IdentityError("请选择有效模型。");
  return { provider: identityText(raw.provider, 120), modelId: identityText(raw.modelId, 240) };
}
export function parseOverrides(raw: unknown): IdentityOverrides {
  if (typeof raw !== "object" || !raw || Array.isArray(raw)) throw new IdentityError("群内设置无效。");
  if ("name" in raw && typeof raw.name === "string" && /[\r\n]/u.test(raw.name)) throw new IdentityError("名称只能是一行。");
  return {
    name: "name" in raw ? identityText(raw.name, 60, true) || undefined : undefined,
    specialty: "specialty" in raw ? identityText(raw.specialty, 1600, true) || undefined : undefined,
    ...("sessionModel" in raw && raw.sessionModel === true && !("model" in raw && raw.model)
      ? { sessionModel: true as const } : {}),
    model: "model" in raw ? modelRef(raw.model) : undefined,
  };
}
function parseProfile(raw: unknown): IdentityDraft {
  const fields = parseOverrides(raw);
  if (!fields.name || /[\r\n]/u.test(fields.name)) throw new IdentityError("请为智能体起一个名字。");
  const tone = (raw as IdentityDraft).tone;
  if (!identityTones.includes(tone)) throw new IdentityError("请选择头像颜色。");
  return { model: fields.model, name: fields.name, specialty: fields.specialty ?? "", tone, autonomous: (raw as IdentityDraft).autonomous !== false, learning: (raw as IdentityDraft).learning !== false };
}
export function requireIdentity(data: IdentityDirectory, id: unknown, allowArchived = false) {
  const item = data.identities.find(person => person.id === id);
  if (!item || (!allowArchived && item.archived)) throw new IdentityError("找不到这位智能体，请刷新后重试。", 404);
  return item;
}

export function saveIdentity(raw: unknown, id?: string, revision?: number, specialistKey?: string) {
  const profile = parseProfile(raw);
  return changeDirectory(data => {
    const now = Date.now();
    if (!id) {
      const existing = specialistKey && data.identities.find(p => p.specialistKey === specialistKey);
      if (existing) return requireIdentity(data, existing.id);
      const item = { ...profile, ...(specialistKey && { specialistKey }), id: randomUUID(), revision: 1, createdAt: now, updatedAt: now };
      data.identities.unshift(item);
      return item;
    }
    const item = requireIdentity(data, id);
    if (item.revision !== revision) throw new IdentityError("资料已在其他窗口更新，请刷新后重试。", 409);
    Object.assign(item, profile, { revision: item.revision + 1, updatedAt: now });
    if (profile.learning === false) for (const chat of data.directs) if (chat.identityId === item.id) delete chat.observation;
    return item;
  });
}
export function saveSpecialist(role: string) {
  const specialty = identityText(role, 64);
  const key = createHash("sha256").update(specialty.toLowerCase()).digest("hex");
  return saveIdentity({ name: specialty.slice(0, 60), specialty, tone: "graphite" }, undefined, undefined, key);
}
export function archiveIdentity(id: string, revision: number, archived: boolean) {
  return changeDirectory(data => {
    const item = requireIdentity(data, id, true);
    if (item.revision !== revision) throw new IdentityError("资料已更新，请刷新后重试。", 409);
    item.archived = archived;
    if (archived) for (const chat of data.directs) if (chat.identityId === id) delete chat.observation;
    item.updatedAt = Date.now();
    item.revision++;
    return item;
  });
}

export interface IdentityDeletionPreview {
  id: string;
  name: string;
  revision: number;
  archived: boolean;
  directCount: number;
  roomCount: number;
  noteCount: number;
}

export function previewDeleteIdentity(
  id: string,
  liveSessionIds: ReadonlySet<string>,
  roomCount: number,
): IdentityDeletionPreview {
  const data = readDirectory();
  const item = requireIdentity(data, id, true);
  if (item.starter) throw new IdentityError("内置推荐智能体不支持彻底删除，可使用归档隐藏。", 400);
  const directIds = new Set(data.directs.filter((chat) => chat.identityId === id).map((chat) => chat.sessionId));
  const directCount = [...directIds].filter((sessionId) => liveSessionIds.has(sessionId)).length;
  const noteCount = data.notes.filter((note) =>
    (note.scope === "identity" && note.key === id) || (note.scope === "direct" && directIds.has(note.key)),
  ).length;
  return {
    id: item.id,
    name: item.name,
    revision: item.revision,
    archived: Boolean(item.archived),
    directCount,
    roomCount,
    noteCount,
  };
}

export function deleteIdentity(id: string, revision: number) {
  return changeDirectory((data) => {
    const item = requireIdentity(data, id, true);
    if (item.starter) throw new IdentityError("内置推荐智能体不支持彻底删除，可使用归档隐藏。", 400);
    if (item.revision !== revision) throw new IdentityError("资料已更新，请刷新后重试。", 409);
    const directSessionIds = data.directs.filter((chat) => chat.identityId === id).map((chat) => chat.sessionId);
    const directSet = new Set(directSessionIds);
    data.identities = data.identities.filter((person) => person.id !== id);
    data.directs = data.directs.filter((chat) => chat.identityId !== id);
    data.notes = data.notes.filter((note) =>
      !(note.scope === "identity" && note.key === id)
      && !(note.scope === "direct" && directSet.has(note.key)),
    );
    return { deleted: item, directSessionIds };
  });
}

/** Opening or filtering the picker must not install a preset or start any sessions. */
export function selectIdentities(keys: unknown, zh: boolean) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 12 || keys.some(key => typeof key !== "string")) {
    throw new IdentityError("请选择 1–12 位智能体。");
  }
  return changeDirectory(data => {
    const picks = keys.map((key: string) => {
      if (!key.startsWith("starter:")) return requireIdentity(data, key);
      const draft = starterIdentities(zh).find(p => "starter:" + p.starter === key);
      if (!draft) throw new IdentityError("推荐人选已变更，请刷新。");
      const existing = data.identities.find(p => p.starter === draft.starter);
      if (existing) return requireIdentity(data, existing.id);
      const item = { ...draft, id: randomUUID(), revision: 1, createdAt: Date.now(), updatedAt: Date.now() };
      data.identities.push(item);
      return item;
    });
    if (new Set(picks.map(p => p.id)).size !== picks.length) throw new IdentityError("同一位智能体只能选择一次。");
    return picks;
  });
}
