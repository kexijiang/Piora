/** Invalidate only the mounted preview readers for this session. Workspace
 * navigation is a separate, user-initiated action. */
const readers = new Map<string, Set<() => void>>();

export function subscribeBrowserPreview(sessionId: string, read: () => void) {
  const listeners = readers.get(sessionId) ?? new Set<() => void>();
  readers.set(sessionId, listeners);
  listeners.add(read);
  return () => {
    listeners.delete(read);
    if (!listeners.size) readers.delete(sessionId);
  };
}

export function refreshBrowserPreview(sessionId: string | null | undefined) {
  if (sessionId) readers.get(sessionId)?.forEach(read => read());
}
