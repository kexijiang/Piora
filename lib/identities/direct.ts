import { realpathSync, statSync } from "node:fs";
import { getProjectlessChatWorkspace } from "../projectless-chat-server";
import { isProjectlessChatCwd } from "../projectless-chat-path";
import { getAllowedFileRoots, isExistingFilePathAllowed } from "../file-access";
import { readSessionHeader, resolveSessionPath } from "../session-reader";
import { prepareIdentitySession } from "./sessions";
import type { SessionInfo } from "../types";
import { projectKey, type NoteContext } from "./memory";
import { changeDirectory, IdentityError, readDirectory, requireIdentity } from "./store";
import { identityBadge, type Identity, type DirectBinding } from "./types";
import { resolveProject } from "../worktree";

export async function identityWorkspace(requested: unknown) {
  if (!requested || typeof requested === "string" && isProjectlessChatCwd(requested)) {
    return { cwd: getProjectlessChatWorkspace(), project: "" };
  }
  if (typeof requested !== "string" || !isExistingFilePathAllowed(requested, await getAllowedFileRoots())) {
    throw new IdentityError("请先在 Piora 中打开这个项目。", 403);
  }
  const cwd = process.platform === "win32" ? realpathSync.native(requested) : realpathSync(requested);
  if (!statSync(cwd).isDirectory()) throw new IdentityError("项目文件夹不存在。");
  const { projectRoot } = await resolveProject(cwd);
  // A memory key is case-folded on Windows. Never hand it to the next workspace picker as a path.
  return { cwd, projectRoot, project: projectKey(projectRoot) };
}

function info(d: DirectBinding, person: Identity, file: string, projectRoot = d.project || d.cwd): SessionInfo {
  return {
    name: person.name, identity: identityBadge(person), path: file, id: d.sessionId, cwd: d.cwd, projectRoot,
    projectless: isProjectlessChatCwd(d.cwd), messageCount: 0, firstMessage: "",
    created: new Date(d.createdAt).toISOString(), modified: statSync(file).mtime.toISOString(),
  };
}
export async function openDirect(identityId: string, workspace: { cwd: string; project: string; projectRoot?: string }, fresh = false): Promise<SessionInfo> {
  const { cwd, project } = workspace;
  // Resolve potentially moved files outside the short metadata lock. Concurrent
  // clicks recheck the newest binding inside it before creating any new file.
  const data = readDirectory();
  const person = requireIdentity(data, identityId);
  // Sibling Git worktrees share project conventions, never their live
  // conversations or the directory where a command will be executed.
  const location = projectKey(cwd);
  const matches = (d: DirectBinding) => d.identityId === identityId && d.project === project && projectKey(d.cwd) === location;
  const previous = data.directs.find(matches);
  if (!fresh && previous) {
    const file = await resolveSessionPath(previous.sessionId);
    const header = file ? readSessionHeader(file) : undefined;
    if (file && header?.id === previous.sessionId && projectKey(header.cwd) === location) return info(previous, person, file, workspace.projectRoot);
  }
  const prepare = await prepareIdentitySession(cwd);
  const created = changeDirectory(current => {
    const latest = current.directs.find(matches);
    if (!fresh && latest && latest.sessionId !== previous?.sessionId) return;
    const user = requireIdentity(current, identityId);
    const { file, sessionId } = prepare(user.name, user.model);
    const binding = { identityId, initialName: user.name, project, cwd, sessionId, createdAt: Date.now() };
    current.directs.unshift(binding);
    return info(binding, user, file, workspace.projectRoot);
  });
  return created ?? openDirect(identityId, workspace);
}

export function directNotesContext(identityId: string, project: string, sessionId?: string, cwd?: string): NoteContext {
  const data = readDirectory();
  requireIdentity(data, identityId, true);
  // Only an explicitly opened chat can show or edit its private notes.
  const direct = sessionId && data.directs.find(d => d.identityId === identityId && d.project === project &&
    d.sessionId === sessionId && (!cwd || projectKey(d.cwd) === projectKey(cwd)))?.sessionId;
  if (sessionId && !direct) throw new IdentityError("会话不属于该智能体或项目。", 403);
  return { identityId, project, direct };
}
