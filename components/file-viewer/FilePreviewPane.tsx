"use client";

import type { ComponentProps, MouseEvent } from "react";
import ReactMarkdown from "react-markdown";
import { resolveLocalFileHref } from "@/lib/file-links";
import { getFileName } from "@/lib/file-paths";
import { markdownPreviewRemarkPlugins } from "@/lib/markdown";
import { CodeBlock, MermaidBlock } from "../MermaidBlock";
import { HtmlPreviewPane } from "./HtmlPreviewPane";
import { getFileApiUrl } from "./shared";

export function FilePreviewPane({
  isHtml,
  live,
  content,
  debouncedHtml,
  filePath,
  active,
  markdownPreview,
  markdownRehypePlugins,
  markdownDirectory,
  cwd,
  sourceSessionId,
  onOpenFile,
}: {
  isHtml: boolean;
  live: boolean;
  content: string;
  debouncedHtml: string;
  filePath?: string;
  active?: boolean;
  markdownPreview: string;
  markdownRehypePlugins: ComponentProps<typeof ReactMarkdown>["rehypePlugins"];
  markdownDirectory: string;
  cwd?: string;
  sourceSessionId?: string | null;
  onOpenFile?: (filePath: string, options?: { line?: number; column?: number }) => void;
}) {
  if (isHtml) {
    return (
      <HtmlPreviewPane
        html={live ? debouncedHtml : content}
        filePath={filePath}
        title={filePath ? getFileName(filePath) : undefined}
        compact={live}
        active={active}
      />
    );
  }

  return (
    <div
      className="markdown-body markdown-file-preview"
      style={{ padding: "24px 32px" }}
    >
      <ReactMarkdown
        remarkPlugins={markdownPreviewRemarkPlugins}
        rehypePlugins={markdownRehypePlugins}
        components={{
          code({ className, children, ...props }) {
            const lang = className?.replace("language-", "").toLowerCase() ?? "";
            const raw = String(children);
            const isBlock = className?.includes("language-") || raw.includes("\n");
            if (isBlock) {
              if (lang === "mermaid") {
                return <MermaidBlock code={raw.replace(/\n$/, "")} defaultPreview />;
              }
              return <CodeBlock code={raw.replace(/\n$/, "")} lang={lang} />;
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
          pre({ children }) {
            // Render the code block directly — CodeBlock provides its own wrapping.
            // For non-mermaid blocks, pass through to default pre rendering.
            return <>{children}</>;
          },
          a({ href, children, ...props }) {
            delete props.node;
            const linkedFile = onOpenFile
              ? resolveLocalFileHref(href, markdownDirectory, cwd ?? markdownDirectory)
              : null;
            if (!linkedFile || !onOpenFile) {
              return <a href={href} {...props}>{children}</a>;
            }

            const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
              if (event.defaultPrevented || event.button !== 0) return;
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpenFile(linkedFile);
            };

            return <a href={href} {...props} onClick={handleClick}>{children}</a>;
          },
          img({ src, alt, ...props }) {
            delete props.node;
            const imagePath = typeof src === "string"
              ? resolveLocalFileHref(src, markdownDirectory, cwd ?? markdownDirectory)
              : null;
            const imageSrc = imagePath
              ? getFileApiUrl(imagePath, "read", sourceSessionId)
              : src;
            // Dynamic local paths are served directly by the file API.
            // eslint-disable-next-line @next/next/no-img-element
            return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
          },
        }}
      >
        {markdownPreview}
      </ReactMarkdown>
    </div>
  );
}
