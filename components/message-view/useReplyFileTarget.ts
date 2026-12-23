import { useCallback, useEffect, useRef, useState } from "react";
import { resolveReplyFileTarget, type ReplyFileTarget } from "@/lib/file-preview/reply-file-target";

/** One lookup per card, shared by visibility, clicks on the card and the inline link. */
export function useReplyFileTarget(path: string, cwd?: string, sessionId?: string) {
  const element = useRef<HTMLDivElement>(null);
  const [metadata, setMetadata] = useState<ReplyFileTarget>();
  const pending = useRef<{ path: string; controller: AbortController; result: Promise<ReplyFileTarget | undefined> } | null>(null);
  const observer = useRef<IntersectionObserver | null>(null);
  const load = useCallback((selected?: string) => {
    observer.current?.disconnect();
    const requested = selected ?? path;
    if (pending.current?.path === requested) return pending.current.result;
    pending.current?.controller.abort();
    const controller = new AbortController();
    const result = resolveReplyFileTarget(requested, selected ? undefined : cwd, sessionId, controller.signal)
      .then(target => {
        if (controller.signal.aborted) return;
        pending.current = null;
        setMetadata(target);
        return target;
      });
    pending.current = { path: requested, controller, result };
    return result;
  }, [cwd, path, sessionId]);

  useEffect(() => {
    const node = element.current;
    // Network shares must never be probed just by scrolling through chat.
    if (node && !path.startsWith("//")) {
      observer.current = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) void load();
      });
      observer.current.observe(node);
    }
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [load, path]);

  // Ignore a superseded click while the original path is still being checked.
  const actionId = useRef(0);
  const resolve = async (selected?: string) => {
    const id = ++actionId.current;
    if (!selected && metadata && !metadata.error) return metadata;
    const result = await load(selected);
    return id === actionId.current ? result : undefined;
  };
  return { element, metadata, resolve };
}
