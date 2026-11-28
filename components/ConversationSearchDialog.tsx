"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useI18n } from "@/hooks/useI18n";
import type { ConversationArchiveFilter, ConversationSearchResponse, ConversationSearchResult } from "@/lib/conversation-search";
import { filterFileEntries } from "@/lib/file-fuzzy";
import { getFileName, joinFilePath } from "@/lib/file-paths";
import type { WorkspaceSearchResponse, WorkspaceSearchResult } from "@/lib/workspace-search";
import { getProjectLabel } from "@/lib/session-project-groups";
import { filterSettingsSearchItems, SETTINGS_SEARCH_ITEMS, type SettingsKey, type SettingsSearchItem } from "@/lib/settings-search";
import type { SessionInfo } from "@/lib/types";
import type { SessionFlags } from "@/lib/session-flags";
import { matchesConversationFilter } from "@/lib/conversation-search-filter";
import { AliIcon } from "./AliIcon";
import styles from "./ConversationSearchDialog.module.css";

interface Props {
  sessions: SessionInfo[];
  flags: SessionFlags;
  hasProject: boolean;
  onClose: () => void;
  onSelect: (session: SessionInfo, entryId: string) => void;
  onSelectSession: (session: SessionInfo) => void;
  onOpenSettings: (key: SettingsKey, itemId?: string) => void;
  onNewChat: () => void;
  onOpenProject: () => void;
  workspaceCwd?: string | null;
  onOpenFile?: (path: string, name: string, options?: { line?: number; column?: number }) => void;
}

const CATEGORY_LABELS = {
  all: "conversationSearch.categoryAll",
  actions: "conversationSearch.groupActions",
  chats: "conversationSearch.groupChats",
  messages: "conversationSearch.groupMessages",
  settings: "conversationSearch.groupSettings",
  files: "search.files",
  text: "search.content",
} as const;
type SearchCategory = keyof typeof CATEGORY_LABELS;
const SEARCH_CATEGORIES = Object.keys(CATEGORY_LABELS) as SearchCategory[];

interface ChatResultRow {
  id: string;
  result: ConversationSearchResult;
}

function HighlightedSnippet({ result }: { result: ConversationSearchResult }) {
  const start = Math.max(0, Math.min(result.snippet.length, result.matchStart));
  const end = Math.max(start, Math.min(result.snippet.length, start + result.matchLength));
  return <>
    {result.snippet.slice(0, start)}
    <mark>{result.snippet.slice(start, end)}</mark>
    {result.snippet.slice(end)}
  </>;
}

function sessionTitle(session: SessionInfo, fallback: string): string {
  return session.name?.trim() || session.firstMessage.trim() || fallback;
}

function sessionProjectKey(session: SessionInfo): string {
  return session.projectless ? "__projectless__" : session.projectRoot ?? session.cwd;
}

export function ConversationSearchDialog({ sessions, flags, hasProject, onClose, onSelect, onSelectSession, onOpenSettings, onNewChat, onOpenProject, workspaceCwd, onOpenFile }: Props) {
  const { locale, t } = useI18n();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SearchCategory>("all");
  const [project, setProject] = useState("");
  const [archive, setArchive] = useState<ConversationArchiveFilter>("all");
  const [response, setResponse] = useState<ConversationSearchResponse>({ results: [], durationMs: 0, truncated: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const trimmedQuery = query.trim();
  const canSearchWorkspace = Boolean(workspaceCwd && onOpenFile);
  const workspaceMode = category === "files" ? "files" : category === "text" ? "content" : null;
  const workspaceRequest = canSearchWorkspace && workspaceMode && workspaceCwd && trimmedQuery
    ? new URLSearchParams({ cwd: workspaceCwd, q: trimmedQuery, mode: workspaceMode }).toString() : "";
  const [workspaceSearch, setWorkspaceSearch] = useState<{ request: string; response?: WorkspaceSearchResponse; error?: string } | null>(null);
  const currentWorkspaceSearch = workspaceSearch?.request === workspaceRequest ? workspaceSearch : null;
  const visibleWorkspaceResults = currentWorkspaceSearch?.response?.results;
  const pending = loading || Boolean(workspaceRequest && !currentWorkspaceSearch);
  const searchError = error || currentWorkspaceSearch?.error;
  const showChats = category === "all" || category === "chats";
  const showMessages = category === "all" || category === "messages";
  const showFilters = Boolean(trimmedQuery) && (showChats || showMessages);
  const quickActions = useMemo(() => category === "all" || category === "actions" ? [
    { id: "action:new-chat", icon: "compose" as const, label: t("sidebar.newChat"), run: onNewChat },
    { id: "action:open-folder", icon: "folder-open" as const, label: t("conversationSearch.openFolder"), run: onOpenProject },
  ].filter((item) => item.label.toLocaleLowerCase().includes(trimmedQuery.toLocaleLowerCase())) : [], [category, onNewChat, onOpenProject, t, trimmedQuery]);
  const hasDesktop = typeof window !== "undefined" && Boolean(window.piDesktop);
  useFocusTrap(dialogRef, true, { initialFocus: inputRef, onEscape: onClose });

  const projects = useMemo(() => {
    const entries = new Map<string, string>();
    for (const session of sessions) {
      const key = sessionProjectKey(session);
      entries.set(key, session.projectless ? t("conversationSearch.projectless") : getProjectLabel(key));
    }
    return [...entries].sort((left, right) => left[1].localeCompare(right[1], locale));
  }, [locale, sessions, t]);

  const recentSessions = useMemo(() => sessions.filter((session) => matchesConversationFilter(session, flags, archive, project))
    .sort((left, right) => Date.parse(right.modified) - Date.parse(left.modified))
    .slice(0, 6), [sessions, flags, archive, project]);

  const titleMatches = useMemo(() => {
    if (!trimmedQuery) return [];
    const candidates = sessions.filter((session) => matchesConversationFilter(session, flags, archive, project));
    const indexed = candidates.map((session, index) => ({
      path: `${sessionTitle(session, t("conversationSearch.untitled"))} ${session.firstMessage}`,
      isDir: false,
      index,
    }));
    return filterFileEntries(indexed, trimmedQuery, 8).map((match) => candidates[(match as typeof indexed[number]).index]);
  }, [archive, project, sessions, flags, t, trimmedQuery]);

  const settingsResults = useMemo(() => category === "settings" || category === "all" && trimmedQuery
    ? filterSettingsSearchItems(trimmedQuery, t, { hasProject, hasDesktop, limit: trimmedQuery ? 12 : 6 })
    : [], [category, hasProject, hasDesktop, t, trimmedQuery]);

  const chatResultRows = useMemo<ChatResultRow[]>(() => showMessages && trimmedQuery ? response.results.map((result, index) => ({
    id: `message:${result.sessionId}:${result.entryId}:${index}`,
    result,
  })) : [], [response.results, showMessages, trimmedQuery]);

  const displayedSessions = useMemo(() => showChats ? (trimmedQuery ? response.sessionMatches ?? titleMatches : recentSessions) : [],
    [recentSessions, response.sessionMatches, showChats, titleMatches, trimmedQuery]);
  const rowIds = useMemo(() => [
    ...quickActions.map((item) => item.id),
    ...displayedSessions.map((session) => `session:${session.id}`),
    ...chatResultRows.map((row) => row.id),
    ...settingsResults.map((item) => `setting:${item.id}`),
    ...(visibleWorkspaceResults?.map((_, index) => `file:${index}`) ?? []),
  ], [quickActions, chatResultRows, displayedSessions, settingsResults, visibleWorkspaceResults]);

  useEffect(() => {
    if (!showFilters) {
      setResponse({ results: [], durationMs: 0, truncated: false });
      setLoading(false);
      setError(null);
      return;
    }
    setResponse({ results: [], durationMs: 0, truncated: false });
    setLoading(true);
    setError(null);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams({ q: trimmedQuery, archive, limit: "100", titles: "1" });
      if (project) params.set("project", project);
      try {
        const searchResponse = await fetch(`/api/sessions/search?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = await searchResponse.json().catch(() => ({})) as ConversationSearchResponse & { error?: string };
        if (!searchResponse.ok) throw new Error(payload.error || `HTTP ${searchResponse.status}`);
        if (controller.signal.aborted) return;
        setResponse(payload);
      } catch (searchError) {
        if (controller.signal.aborted) return;
        setError(searchError instanceof Error ? searchError.message : String(searchError));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [archive, project, showFilters, trimmedQuery]);

  useEffect(() => {
    setWorkspaceSearch(null);
    if (!workspaceRequest) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await fetch(`/api/search?${workspaceRequest}`, { cache: "no-store", signal: controller.signal });
        const response = await result.json() as WorkspaceSearchResponse & { error?: string };
        if (!result.ok) throw new Error(response.error || `HTTP ${result.status}`);
        if (!controller.signal.aborted) setWorkspaceSearch({ request: workspaceRequest, response });
      } catch (reason) {
        if (!controller.signal.aborted) setWorkspaceSearch({ request: workspaceRequest, error: reason instanceof Error ? reason.message : String(reason) });
      }
    }, 220);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [workspaceRequest]);

  useEffect(() => { setActiveIndex(0); }, [archive, category, project, trimmedQuery]);
  useEffect(() => {
    if (activeIndex >= rowIds.length) setActiveIndex(Math.max(0, rowIds.length - 1));
  }, [activeIndex, rowIds.length]);
  useEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>(`[data-search-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  const openMessageResult = (result: ConversationSearchResult) => {
    const session = sessions.find((candidate) => candidate.id === result.sessionId);
    if (!session) {
      setError(t("conversationSearch.sessionMissing"));
      return;
    }
    onSelect(session, result.entryId);
    onClose();
  };

  const openSession = (session: SessionInfo) => {
    onSelectSession(session);
    onClose();
  };

  const openSetting = (item: SettingsSearchItem) => {
    onOpenSettings(item.section, item.id);
    onClose();
  };

  const openAction = (run: () => void) => {
    onClose();
    run();
  };

  const openFile = (result: WorkspaceSearchResult) => {
    if (!workspaceCwd || !onOpenFile) return;
    onOpenFile(joinFilePath(workspaceCwd, result.path), getFileName(result.path), { line: result.line, column: result.column });
    onClose();
  };

  const activateRow = (rowId: string | undefined) => {
    if (!rowId) return;
    const action = quickActions.find((item) => item.id === rowId);
    if (action) { openAction(action.run); return; }
    if (rowId.startsWith("file:")) {
      const result = visibleWorkspaceResults?.[Number(rowId.slice(5))];
      if (result) openFile(result);
      return;
    }
    if (rowId.startsWith("session:")) {
      const session = displayedSessions.find((candidate) => `session:${candidate.id}` === rowId);
      if (session) openSession(session);
      return;
    }
    if (rowId.startsWith("message:")) {
      const row = chatResultRows.find((candidate) => candidate.id === rowId);
      if (row) openMessageResult(row.result);
      return;
    }
    const setting = settingsResults.find((candidate) => `setting:${candidate.id}` === rowId);
    if (setting) openSetting(setting);
  };

  const sectionLabel = (item: SettingsSearchItem): string => {
    const section = SETTINGS_SEARCH_ITEMS.find((candidate) => candidate.id === item.section);
    return section ? t(section.labelKey) : t("sidebar.settings");
  };

  const getRowIndex = (rowId: string): number => rowIds.indexOf(rowId);
  const totalMatches = rowIds.length;

  return createPortal(
    <div className={styles.backdrop} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("conversationSearch.title")}
        onKeyDown={(event) => {
          if (event.target !== inputRef.current || event.nativeEvent.isComposing) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((current) => event.key === "ArrowDown"
              ? Math.min(Math.max(0, rowIds.length - 1), current + 1)
              : Math.max(0, current - 1));
          }
          if (event.key === "Enter") {
            event.preventDefault();
            activateRow(rowIds[activeIndex]);
          }
        }}
      >
        <label className={styles.searchBox}>
          <AliIcon name="search" size={16} />
          <input
            ref={inputRef}
            value={query}
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("conversationSearch.placeholder")}
            aria-label={t("conversationSearch.placeholder")}
            aria-controls="unified-search-results"
            aria-activedescendant={rowIds[activeIndex] ? `unified-search-row-${activeIndex}` : undefined}
          />
          {pending ? <AliIcon className="animate-spin" name="reload" size={14} /> : null}
          <kbd>Esc</kbd>
        </label>

        {showFilters ? <div className={styles.filters}>
          <select value={project} onChange={(event) => setProject(event.target.value)} aria-label={t("conversationSearch.projectFilter")}>
            <option value="">{t("conversationSearch.allProjects")}</option>
            {projects.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <select value={archive} onChange={(event) => setArchive(event.target.value as ConversationArchiveFilter)} aria-label={t("conversationSearch.archiveFilter")}>
            <option value="all">{t("conversationSearch.allChats")}</option>
            <option value="active">{t("conversationSearch.activeChats")}</option>
            <option value="archived">{t("conversationSearch.archivedChats")}</option>
          </select>
        </div> : null}

        <div className={styles.results} id="unified-search-results">
          {quickActions.length > 0 && <section>
            <div className={styles.groupLabel}>{t("conversationSearch.groupActions")}</div>
            {quickActions.map((action) => {
              const rowIndex = getRowIndex(action.id);
              return <button
                id={`unified-search-row-${rowIndex}`}
                key={action.id}
                type="button"
                className={styles.row}
                data-active={rowIndex === activeIndex}
                data-search-index={rowIndex}
                onMouseEnter={() => setActiveIndex(rowIndex)}
                onClick={() => openAction(action.run)}
              >
                <span className={styles.rowIcon}><AliIcon name={action.icon} size={16} /></span>
                <span className={styles.rowTitle}>{action.label}</span>
              </button>;
            })}
          </section>}
          {displayedSessions.length > 0 ? <section>
            <div className={styles.groupLabel}>{t(trimmedQuery ? "conversationSearch.groupChats" : "conversationSearch.groupRecent")}</div>
            {displayedSessions.map((session) => {
              const rowId = `session:${session.id}`;
              const rowIndex = getRowIndex(rowId);
              const projectKey = sessionProjectKey(session);
              return <button
                id={`unified-search-row-${rowIndex}`}
                key={rowId}
                type="button"
                className={styles.row}
                data-active={rowIndex === activeIndex}
                data-search-index={rowIndex}
                onMouseEnter={() => setActiveIndex(rowIndex)}
                onClick={() => openSession(session)}
              >
                <span className={styles.rowIcon}><AliIcon name="messages-square" size={15} /></span>
                <span className={styles.rowCopy}>
                  <span className={styles.rowTitle}>{sessionTitle(session, t("conversationSearch.untitled"))}</span>
                  {trimmedQuery ? <span className={styles.rowDescription}>{session.firstMessage}</span> : null}
                </span>
                <span className={styles.rowMeta}>{session.projectless ? t("conversationSearch.projectless") : getProjectLabel(projectKey)}</span>
              </button>;
            })}
          </section> : null}

          {chatResultRows.length > 0 ? <section>
            <div className={styles.groupLabel}>{t("conversationSearch.groupMessages")}</div>
            {chatResultRows.map(({ id, result }) => {
              const rowIndex = getRowIndex(id);
              return <button
                id={`unified-search-row-${rowIndex}`}
                key={id}
                type="button"
                className={`${styles.row} ${styles.messageRow}`}
                data-active={rowIndex === activeIndex}
                data-search-index={rowIndex}
                onMouseEnter={() => setActiveIndex(rowIndex)}
                onClick={() => openMessageResult(result)}
              >
                <span className={styles.rowIcon}><AliIcon name="messages-square" size={15} /></span>
                <span className={styles.rowCopy}>
                  <span className={styles.rowTitle}>{result.title}</span>
                  <span className={styles.snippet}><HighlightedSnippet result={result} /></span>
                </span>
                <span className={styles.rowMeta}>{result.projectLabel}</span>
              </button>;
            })}
          </section> : null}

          {settingsResults.length > 0 ? <section>
            <div className={styles.groupLabel}>{t("conversationSearch.groupSettings")}</div>
            {settingsResults.map((item) => {
              const rowId = `setting:${item.id}`;
              const rowIndex = getRowIndex(rowId);
              return <button
                id={`unified-search-row-${rowIndex}`}
                key={rowId}
                type="button"
                className={styles.row}
                data-active={rowIndex === activeIndex}
                data-search-index={rowIndex}
                onMouseEnter={() => setActiveIndex(rowIndex)}
                onClick={() => openSetting(item)}
              >
                <span className={styles.rowIcon}><AliIcon name="setting" size={15} /></span>
                <span className={styles.rowCopy}>
                  <span className={styles.rowTitle}>{t(item.labelKey)}</span>
                  {item.descriptionKey ? <span className={styles.rowDescription}>{t(item.descriptionKey)}</span> : null}
                </span>
                <span className={styles.rowMeta}>{sectionLabel(item)}</span>
              </button>;
            })}
          </section> : null}

          {visibleWorkspaceResults?.length ? <section>
            <div className={styles.groupLabel}>{t(CATEGORY_LABELS[category])}</div>
            {visibleWorkspaceResults.map((result, rowIndex) => {
              return <button
                id={`unified-search-row-${rowIndex}`}
                key={rowIndex}
                type="button"
                className={styles.row}
                data-active={rowIndex === activeIndex}
                data-search-index={rowIndex}
                onMouseEnter={() => setActiveIndex(rowIndex)}
                onClick={() => openFile(result)}
              >
                <span className={styles.rowIcon}><AliIcon name="file-search" size={15} /></span>
                <span className={styles.rowCopy}>
                  <span className={styles.rowTitle} title={result.path}>{result.path}</span>
                  {result.preview !== undefined && <span className={styles.snippet}>{result.preview}</span>}
                </span>
                {result.line && <span className={styles.rowMeta}>{result.line}:{result.column ?? 1}</span>}
              </button>;
            })}
          </section> : null}

          {!pending && !searchError && totalMatches === 0 ? (
            <div className={styles.empty}><AliIcon name="search" size={20} /><span>{t(!trimmedQuery && workspaceMode ? "search.hint" : !trimmedQuery && category === "messages" ? "conversationSearch.hint" : "search.noResults")}</span></div>
          ) : null}
        </div>

        {searchError && <p className={styles.error} role="alert">{t("conversationSearch.failed", { error: searchError })}</p>}
        <footer className={styles.footer}>
          <div className={styles.categories} role="group" aria-label={t("conversationSearch.categories")}>
            {SEARCH_CATEGORIES.filter((item) => canSearchWorkspace || item !== "files" && item !== "text").map((item) => <button
              key={item}
              type="button"
              aria-pressed={category === item}
              onClick={() => { setCategory(item); inputRef.current?.focus(); }}
            >{t(CATEGORY_LABELS[item])}</button>)}
          </div>
          {trimmedQuery && !searchError && <span role="status" className={styles.status}>{pending
            ? t(workspaceMode ? "search.searching" : "conversationSearch.searching")
            : currentWorkspaceSearch?.response?.timedOut ? t("search.timedOut")
              : currentWorkspaceSearch?.response?.truncated ? t("search.truncated")
                : t(response.truncated && showMessages ? "conversationSearch.truncated" : "conversationSearch.unifiedResultCount", { count: totalMatches })}</span>}
        </footer>
      </div>
    </div>,
    document.body,
  );
}
