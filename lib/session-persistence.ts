import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type LazySessionManager = {
  getSessionFile(): string | undefined;
  isPersisted?(): boolean;
  getHeader(): unknown;
  getEntries(): unknown[];
};

/** Fence late SDK appends and rewrites before opening a replacement session.
 * Like flushed below, persist is runtime state in the pinned Pi SDK. Fail
 * closed if a future SDK no longer exposes the verified switch. */
export function detachSessionPersistence(manager: Pick<LazySessionManager, "getSessionFile" | "isPersisted">): boolean {
  if (!manager.getSessionFile() || manager.isPersisted?.() === false) return true;
  if (!manager.isPersisted || !("persist" in manager) || manager.persist !== true) return false;
  manager.persist = false;
  return !manager.isPersisted();
}

/**
 * Persist a newly-created SDK session before its first assistant message.
 *
 * Pi intentionally delays that first write. Managed Team Agents need a durable
 * session immediately, though, because the server may restart while an Agent is
 * idle and only its binding id remains in the room store.
 */
export function persistLazySessionManager(manager: LazySessionManager): string | undefined {
  if (manager.isPersisted?.() === false) return undefined;
  const sessionFile = manager.getSessionFile();
  if (!sessionFile || existsSync(sessionFile)) return sessionFile;

  const header = manager.getHeader();
  if (!header) return undefined;

  const content = [header, ...manager.getEntries()]
    .map((entry) => JSON.stringify(entry))
    .join("\n") + "\n";
  // Pi 1.8 defers directory creation until its own first write.
  mkdirSync(dirname(sessionFile), { recursive: true, mode: 0o700 });
  writeFileSync(sessionFile, content, { encoding: "utf8", flag: "wx", flush: true, mode: 0o600 });

  // SessionManager.flushed is private in the SDK type but remains runtime
  // state. Marking it prevents the next assistant message from trying to
  // recreate the file with the exclusive `wx` flag.
  (manager as unknown as { flushed: boolean }).flushed = true;
  return sessionFile;
}
