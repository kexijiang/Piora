import { useMemo, type ReactNode } from "react";
import { resolveLocalFileHref } from "@/lib/file-links";
import { createLocalFileLinkClickHandler } from "@/lib/file-link-click";
import { detectUserMessageLinks } from "@/lib/user-message-links";

export function UserMessageText({ text, cwd, onOpenFile, preview }: {
  text: string;
  cwd?: string;
  onOpenFile?: (filePath: string) => void;
  preview?: { length: number; incompleteLastToken: boolean };
}) {
  const segments = useMemo(() => detectUserMessageLinks(text), [text]);
  const limit = preview?.length ?? text.length;
  const incompleteFrom = preview?.incompleteLastToken ? /\s\S*$/u.exec(text)?.index ?? 0 : text.length;
  const children: ReactNode[] = [];
  let offset = 0;
  for (const segment of segments) {
    const start = offset;
    if (start >= limit) break;
    offset += segment.text.length;
    if (offset > limit || offset > incompleteFrom) {
      children.push(segment.text.slice(0, limit - start));
      continue;
    }
    if (segment.type === "url") {
      children.push(<a key={start} className="user-message-link" href={segment.href} target="_blank" rel="noopener noreferrer">{segment.text}</a>);
      continue;
    }
    if (segment.type === "path" && onOpenFile && segment.kind !== "home") {
      const filePath = resolveLocalFileHref(segment.path, cwd);
      if (filePath) {
        children.push(<a key={start} className="user-message-link" href={segment.path} onClick={createLocalFileLinkClickHandler(filePath, onOpenFile)}>{segment.text}</a>);
        continue;
      }
    }
    children.push(segment.text);
  }
  return <p className="user-message-text">{children}</p>;
}
