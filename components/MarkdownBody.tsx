"use client";

import { createContext, lazy, memo, Suspense, useContext, useDeferredValue, useId, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { resolveLocalFileHref } from "@/lib/file-links";
import { createLocalFileLinkClickHandler } from "@/lib/file-link-click";
import { FILE_REFERENCE_HREF, formatFileReference, parseFileReference, remarkFileReferences, type OpenFileReference } from "@/lib/file-references";
import { getFileApiUrl, getFileName } from "@/lib/file-paths";
import { isImagePath } from "@/lib/file-types";
import { parseAnsiLine } from "@/lib/ansi";
import { markdownRemarkPlugins, normalizeDisplayMath, normalizeTextHighlights } from "@/lib/markdown";
import { useMarkdownRehypePlugins } from "@/hooks/useMarkdownRehypePlugins";
import { rehypeAssistantEmphasis } from "@/lib/markdown-emphasis";
import { answerLinkTargetForClick, normalizeAnswerLink } from "@/lib/answer-links";
import { buildInlineHtmlTabId, isHtmlCodeLanguage } from "@/lib/file-preview/html-preview";
import { useAnswerLinks } from "./AnswerLinkProvider";
import { LongMarkdown } from "./LongMarkdown";
import { ReplyFileLink } from "./message-view/ReplyFileLink";
import { RenderErrorBoundary } from "./RenderErrorBoundary";

export { preloadMarkdownMathRenderer, preloadMarkdownRawHtmlParser } from "@/hooks/useMarkdownRehypePlugins";

const LONG_REPLY_LENGTH = 32 * 1024;

let markdownCodeToolsPromise: ReturnType<typeof importMarkdownCodeTools> | null = null;

function importMarkdownCodeTools() {
  return import("./MermaidBlock");
}

function loadMarkdownCodeTools() {
  markdownCodeToolsPromise ??= importMarkdownCodeTools();
  return markdownCodeToolsPromise;
}

const LazyMermaidBlock = lazy(() => loadMarkdownCodeTools().then((module) => ({ default: module.MermaidBlock })));
const LazyCodeBlock = lazy(() => loadMarkdownCodeTools().then((module) => ({ default: module.CodeBlock })));
const LazyHtmlCodeBlock = lazy(() => import("./file-viewer/HtmlCodeBlock").then((module) => ({ default: module.HtmlCodeBlock })));
const LazyReplyCardBlock = lazy(() => import("./intelligent-ui/ReplyCardBlock").then(module => ({ default: module.ReplyCardBlock })));
const MarkdownStreamingContext = createContext(false);

function StreamingReplyCardBlock({ source, id }: { source: string; id?: string }) {
  const streaming = useContext(MarkdownStreamingContext);
  return <LazyReplyCardBlock source={source} id={id} streaming={streaming} />;
}

function StreamingMermaidBlock({ code }: { code: string }) {
  const isStreaming = useContext(MarkdownStreamingContext);
  return <LazyMermaidBlock code={code} isStreaming={isStreaming} defaultPreview />;
}

function StreamingHtmlCodeBlock({ code, lang, tabId }: { code: string; lang: string; tabId: string }) {
  const isStreaming = useContext(MarkdownStreamingContext);
  return <LazyHtmlCodeBlock code={code} lang={lang} tabId={tabId} isStreaming={isStreaming} />;
}

function CodeBlockFallback({ code, lang }: { code: string; lang: string }) {
  return (
    <div className="markdown-code-block">
      <div className="markdown-code-header">
        <span className="markdown-code-lang">{lang || "text"}</span>
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

function MermaidPreviewFallback() {
  return (
    <div className="markdown-code-block">
      <div className="markdown-code-header">
        <span className="markdown-code-lang">mermaid</span>
      </div>
      <div className="mermaid-block mermaid-block-loading" />
    </div>
  );
}

export interface MarkdownBodyProps {
  children: string;
  className?: string;
  isStreaming?: boolean;
  htmlArtifactSourceId?: string;
  sourceSessionId?: string;
  cwd?: string;
  onOpenFile?: OpenFileReference;
}

export const MarkdownBody = memo(function MarkdownBody(props: MarkdownBodyProps) {
  const deferredText = useDeferredValue(props.children);
  // Schedule streaming Markdown behind urgent typing/navigation. The final
  // message is always rendered immediately, including the final code/math block.
  return <MarkdownRenderer {...props}>{props.isStreaming ? deferredText : props.children}</MarkdownRenderer>;
});

const MarkdownRenderer = memo(function MarkdownRenderer({ children, className, isStreaming, htmlArtifactSourceId, sourceSessionId, cwd, onOpenFile }: MarkdownBodyProps) {
  const isAssistantMessage = className?.split(/\s+/).includes("markdown-assistant-message") ?? false;
  const answerLinks = useAnswerLinks();
  const fallbackSourceId = useId();
  const sourceId = htmlArtifactSourceId ?? fallbackSourceId;
  const fileReferences = Boolean(onOpenFile) && (isAssistantMessage || Boolean(className?.split(/\s+/).includes("markdown-thinking")));
  // Stable renderer identities keep stateful blocks mounted across message hover updates.
  const components = useMemo<Components>(() => ({
    text({ children }) {
      const text = String(children);
      if (!text.includes("\x1b")) return <>{children}</>;

      return (
        <>
          {parseAnsiLine(text).map((segment, index) => (
            Object.keys(segment.style).length > 0
              ? <span key={`${text}-${index}`} style={segment.style}>{segment.text}</span>
              : <span key={`${text}-${index}`}>{segment.text}</span>
          ))}
        </>
      );
    },
    code({ className, children, node, ...props }) {
      const lang = className?.replace("language-", "").toLowerCase() ?? "";
      const raw = String(children);
      const isBlock = className?.includes("language-") || raw.includes("\n");
      if (isBlock) {
        if (lang === "mermaid") {
          const code = raw.replace(/\n$/, "");
          return (
            <Suspense fallback={<MermaidPreviewFallback />}>
              <StreamingMermaidBlock code={code} />
            </Suspense>
          );
        }
        const code = raw.replace(/\n$/, "");
        const offset = node?.position?.start.offset;
        if (isAssistantMessage && lang === "piora-ui") {
          const id = htmlArtifactSourceId && offset !== undefined ? `${htmlArtifactSourceId}:${offset}` : undefined;
          return <RenderErrorBoundary resetKey={id ?? code} fallback={<CodeBlockFallback code={code} lang={lang} />}>
            <Suspense fallback={null}><StreamingReplyCardBlock source={code} id={id} /></Suspense>
          </RenderErrorBoundary>;
        }
        if (isAssistantMessage && isHtmlCodeLanguage(lang) && offset !== undefined) {
          return (
            <Suspense fallback={<CodeBlockFallback code={code} lang={lang} />}>
              <StreamingHtmlCodeBlock code={code} lang={lang} tabId={buildInlineHtmlTabId(sourceId, offset)} />
            </Suspense>
          );
        }
        return (
          <Suspense fallback={<CodeBlockFallback code={code} lang={lang} />}>
            <LazyCodeBlock code={code} lang={lang} />
          </Suspense>
        );
      }
      return (
        <code
          className="markdown-inline-code"
          {...props}
        >
          {children}
        </code>
      );
    },
    pre({ children }) {
      return <>{children}</>;
    },
    a({ href, children, ...props }) {
      // `node` is react-markdown metadata, not a DOM attribute.
      delete props.node;
      let reference = null;
      if (href?.startsWith(FILE_REFERENCE_HREF)) {
        try { reference = parseFileReference(decodeURIComponent(href.slice(FILE_REFERENCE_HREF.length))); } catch { /* Invalid reference remains inert. */ }
      } else if (href && resolveLocalFileHref(href, cwd)) reference = parseFileReference(href);
      const resolved = reference ? resolveLocalFileHref(reference.path, cwd) : null;
      const filePath = onOpenFile ? reference ? formatFileReference({ ...reference, path: resolved ?? reference.path }) : resolveLocalFileHref(href, cwd) : null;
      const openFile = onOpenFile && ((path: string) => onOpenFile(path, sourceSessionId ? { sourceSessionId } : undefined));
      if (!filePath || !openFile) {
        const webUrl = isAssistantMessage && answerLinks ? normalizeAnswerLink(href) : null;
        const handleWebLink = (event: React.MouseEvent<HTMLAnchorElement>) => {
          if (!webUrl || !answerLinks || event.defaultPrevented || event.altKey || (event.button !== 0 && event.button !== 1)) return;
          event.preventDefault();
          if (answerLinkTargetForClick(answerLinks.target, event) === "builtin") answerLinks.openLink(webUrl);
          else window.open(webUrl, "_blank", "noopener,noreferrer");
        };
        return (
          <a href={href} {...props} target="_blank" rel="noopener noreferrer" onClick={handleWebLink} onAuxClick={handleWebLink}>
            {children}
          </a>
        );
      }

      const handleClick = createLocalFileLinkClickHandler(filePath, openFile);

      if (fileReferences && reference) {
        return (
          <ReplyFileLink {...props} href={href} title={filePath} onOpen={() => openFile(filePath)} sessionId={sourceSessionId}
            recoverMissing={!!resolved && !/^(?:[a-z]:|[\\/]|file:)/i.test(reference.path)}
            path={resolved ?? reference.path} hasLocation={!!reference.line}>
            {children}
          </ReplyFileLink>
        );
      }
      return (
        <a href={href} {...props} title={filePath} onClick={handleClick}>
          {children}
        </a>
      );
    },
    img({ src, alt, ...props }) {
      delete props.node;
      if (isAssistantMessage && onOpenFile && typeof src === "string" && src.startsWith(FILE_REFERENCE_HREF)) {
        let path = "";
        try { path = decodeURIComponent(src.slice(FILE_REFERENCE_HREF.length)); } catch { /* Invalid reference stays inert. */ }
        if (parseFileReference(path) && isImagePath(path)) {
          const resolved = resolveLocalFileHref(path, cwd);
          const target = resolved ?? path;
          return <>
            {resolved && !resolved.startsWith("//") && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={getFileApiUrl(resolved, "read", sourceSessionId)} alt={alt ?? ""} loading="lazy" {...props} />
            )}
            <ReplyFileLink path={target} hasLocation={false} href={src} title={target} sessionId={sourceSessionId} onOpen={() => onOpenFile(target, sourceSessionId ? { sourceSessionId } : undefined)}>
              {alt || getFileName(target)}
            </ReplyFileLink>
          </>;
        }
      }
      const filePath = typeof src === "string" ? resolveLocalFileHref(src, cwd) : null;
      const imageSrc = filePath
        ? getFileApiUrl(filePath, "read")
        : src;
      // Dynamic local paths are served directly by the file API.
      // eslint-disable-next-line @next/next/no-img-element
      return <img src={imageSrc} alt={alt ?? ""} loading="lazy" {...props} />;
    },
    table({ children }) {
      return (
        <div className="markdown-table-wrap">
          <table>{children}</table>
        </div>
      );
    },
  }), [cwd, onOpenFile, isAssistantMessage, fileReferences, answerLinks, sourceId, htmlArtifactSourceId, sourceSessionId]);

  return (
    <MarkdownStreamingContext.Provider value={Boolean(isStreaming)}>
      <div className={["markdown-body", className].filter(Boolean).join(" ")}>
        {isAssistantMessage && children.length >= LONG_REPLY_LENGTH
          ? <LongMarkdown source={children} fileReferences={fileReferences} components={components} />
          : <InlineMarkdown source={children} isAssistantMessage={isAssistantMessage} fileReferences={fileReferences} components={components} />}
      </div>
    </MarkdownStreamingContext.Provider>
  );
});

function InlineMarkdown({ source, fileReferences, isAssistantMessage, components }: {
  source: string;
  fileReferences: boolean;
  isAssistantMessage: boolean;
  components: Components;
}) {
  const normalizedMarkdown = useMemo(() => normalizeTextHighlights(normalizeDisplayMath(source)), [source]);
  const baseRehypePlugins = useMarkdownRehypePlugins(normalizedMarkdown);
  const remarkPlugins = useMemo(() => fileReferences ? [...markdownRemarkPlugins, remarkFileReferences] : markdownRemarkPlugins, [fileReferences]);
  const rehypePlugins = useMemo(() => isAssistantMessage
    ? [...(baseRehypePlugins ?? []), rehypeAssistantEmphasis]
    : baseRehypePlugins, [baseRehypePlugins, isAssistantMessage]);
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
      {normalizedMarkdown}
    </ReactMarkdown>
  );
}
