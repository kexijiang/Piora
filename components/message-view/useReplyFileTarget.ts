import { useCallback, useEffect, useRef, useState } from "react";
import { resolveReplyFileTarget, type ReplyFileTarget, type ReplyFileSource } from "@/lib/file-preview/reply-file-target";

/** One lookup per card, shared by visibility, clicks on the card and the inline link. */
export function useReplyFileTarget(path: string, cwd?: string, sessionId?: string, source?: ReplyFileSource) {
  const { paths, bare, entryId } = source ?? {};
  const element = useRef<HTMLDivElement>(null);
  const [metadata, setMetadata] = useState<ReplyFileTarget>();
  // The card key includes the source and its candidate set. Keep a resolved
  // path even after a failed retry so another click cannot switch files.
  const confirmed = useRef<string | undefined>(undefined);
  const pending = useRef<{ path: string; controller: AbortController; result: Promise<ReplyFileTarget | undefined> } | null>(null);
  const observer = useRef<IntersectionObserver | null>(null);
  const load = useCallback((selected?: string) => {
    observer.current?.disconnect();
    const exact = selected ?? confirmed.current;
    const requested = exact ?? path;
    if (pending.current?.path === requested) return pending.current.result;
    pending.current?.controller.abort();
    const controller = new AbortController();
    const result = resolveReplyFileTarget(requested, exact ? undefined : cwd, sessionId, controller.signal,
      exact ? undefined : { paths, bare, entryId })
      .then(target => {
        if (controller.signal.aborted) return;
        pending.current = null;
        if (!target.error && !target.choices) confirmed.current = target.path;
        setMetadata(target);
        return target;
      });
    pending.current = { path: requested, controller, result };
    return result;
  }, [cwd, path, sessionId, paths, bare, entryId]);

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
    if (!selected && metadata?.choices) return metadata;
    // A visible card is only a snapshot. Recheck the actual resolved path
    // so a moved or deleted file cannot silently open a different namesake.
    const result = await load(selected);
    return id === actionId.current ? result : undefined;
  };
  return { element, metadata, resolve };
}
