export interface FileTabState {
  id: string;
  isDirty?: boolean;
}

export interface WorkspaceTab extends FileTabState {
  label: string;
  filePath: string;
  kind?: "inline-html";
  inlineHtml?: string;
  cwd?: string;
  sourceSessionId?: string | null;
  initialDisplayMode?: "source" | "preview" | "diff" | "edit";
  displayModeKey?: number;
  revealLine?: number;
  revealColumn?: number;
  revealKey?: number;
  preferBuiltIn?: boolean;
}

export interface FileTabOpenOptions {
  sourceSessionId?: string | null;
  modeHint?: "diff" | "preview";
  line?: number;
  column?: number;
  preferBuiltIn?: boolean;
}

export function openFileTab(
  tabs: WorkspaceTab[],
  file: Pick<WorkspaceTab, "id" | "label" | "filePath" | "cwd">,
  { sourceSessionId, modeHint, line, column, preferBuiltIn }: FileTabOpenOptions = {},
): WorkspaceTab[] {
  // A line reference is a source-navigation request. Reapply source mode even
  // when the tab was already open and the user had switched it to preview.
  const requestedMode = line ? "source" : modeHint;
  const existing = tabs.find((tab) => tab.id === file.id);
  if (!existing) {
    return [...tabs, {
      ...file,
      sourceSessionId,
      initialDisplayMode: requestedMode,
      ...(requestedMode ? { displayModeKey: 1 } : {}),
      ...(preferBuiltIn ? { preferBuiltIn } : {}),
      ...(line ? { revealLine: line, revealColumn: column, revealKey: 1 } : {}),
    }];
  }

  const modeRequested = Boolean(line)
    || requestedMode === "preview"
    || requestedMode !== undefined && requestedMode !== existing.initialDisplayMode;
  const sourceChanged = sourceSessionId !== undefined && sourceSessionId !== existing.sourceSessionId;
  const builtInChanged = preferBuiltIn !== undefined && preferBuiltIn !== existing.preferBuiltIn;
  if (!modeRequested && !sourceChanged && !builtInChanged && !line) return tabs;

  const next = { ...existing };
  if (sourceChanged) next.sourceSessionId = sourceSessionId;
  if (builtInChanged) next.preferBuiltIn = preferBuiltIn;
  if (modeRequested) {
    next.initialDisplayMode = requestedMode;
    next.displayModeKey = (existing.displayModeKey ?? 0) + 1;
  }
  if (requestedMode === "preview") {
    delete next.revealLine;
    delete next.revealColumn;
    delete next.revealKey;
  }
  if (line) {
    next.initialDisplayMode = requestedMode;
    next.revealLine = line;
    next.revealColumn = column;
    next.revealKey = (existing.revealKey ?? 0) + 1;
  }
  return tabs.map((tab) => tab.id === file.id ? next : tab);
}

export interface InlineHtmlPreviewPayload {
  id: string;
  title: string;
  html: string;
}

export function updateInlineHtmlTab(
  tabs: WorkspaceTab[],
  { id, title, html }: InlineHtmlPreviewPayload,
  open: boolean,
): WorkspaceTab[] {
  const existing = tabs.find((tab) => tab.id === id);
  if (!existing) {
    return open ? [...tabs, { id, label: title, filePath: id, kind: "inline-html", inlineHtml: html }] : tabs;
  }
  if (existing.kind !== "inline-html" || !open && existing.label === title && existing.inlineHtml === html) return tabs;
  const next = { ...existing, label: title, inlineHtml: html };
  if (open) next.displayModeKey = (existing.displayModeKey ?? 0) + 1;
  return tabs.map((tab) => tab.id === id ? next : tab);
}

export const MAX_CLOSED_FILE_TABS = 12;

export function moveFileTab<T extends FileTabState>(tabs: readonly T[], tabId: string, targetIndex: number): T[] {
  const sourceIndex = tabs.findIndex((tab) => tab.id === tabId);
  if (sourceIndex < 0 || tabs.length < 2) return [...tabs];
  const boundedTarget = Math.max(0, Math.min(Math.trunc(targetIndex), tabs.length - 1));
  if (sourceIndex === boundedTarget) return [...tabs];
  const next = [...tabs];
  const [tab] = next.splice(sourceIndex, 1);
  next.splice(boundedTarget, 0, tab);
  return next;
}

export function tabsAfter<T extends FileTabState>(tabs: readonly T[], tabId: string): T[] {
  const index = tabs.findIndex((tab) => tab.id === tabId);
  return index < 0 ? [] : tabs.slice(index + 1);
}

export function tabsExcept<T extends FileTabState>(tabs: readonly T[], tabId: string): T[] {
  return tabs.filter((tab) => tab.id !== tabId);
}

export function rememberClosedFileTabs<T extends FileTabState>(
  history: readonly T[],
  closedTabs: readonly T[],
  limit = MAX_CLOSED_FILE_TABS,
): T[] {
  if (limit <= 0) return [];
  const closed = [...closedTabs].reverse().map((tab) => ({ ...tab, isDirty: false }));
  const closedIds = new Set(closed.map((tab) => tab.id));
  const deduped = [...closed, ...history.filter((tab) => !closedIds.has(tab.id))];
  return deduped.slice(0, limit);
}

export function findReopenableFileTab<T extends FileTabState>(history: readonly T[], openTabs: readonly T[]): T | null {
  const openIds = new Set(openTabs.map((tab) => tab.id));
  return history.find((tab) => !openIds.has(tab.id)) ?? null;
}
