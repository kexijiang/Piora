// Permanent tools only. Workflow and side chat tabs belong to their sessions.
export const PANEL_TOOLS = [
  { id: "automation", icon: "calendar" },
  { id: "review", icon: "diff", shortcut: "panel.review" },
  { id: "commands", icon: "code", shortcut: "panel.commands" },
  { id: "ssh", icon: "server" },
  { id: "browser", icon: "earth", shortcut: "panel.browser" },
  { id: "design", icon: "workflow" },
  { id: "harmony", icon: "mobile" },
  { id: "files", icon: "folder-open", shortcut: "navigate.searchFiles" },
] as const;

export type RightPanelToolTab = typeof PANEL_TOOLS[number]["id"];

export function isPanelTool(value: unknown): value is RightPanelToolTab {
  return PANEL_TOOLS.some(tool => tool.id === value);
}

export function parseHiddenPanelTools(value: unknown): RightPanelToolTab[] {
  if (!Array.isArray(value) || !value.every(isPanelTool)) throw new TypeError("Invalid panel tools.");
  const hidden = [...new Set(value)];
  if (hidden.length === PANEL_TOOLS.length) throw new TypeError("Keep at least one panel tool visible.");
  return hidden;
}

export function visiblePanelTools(hidden: readonly RightPanelToolTab[], designEnabled: boolean) {
  const visible = PANEL_TOOLS.filter(({ id }) => (id !== "design" || designEnabled) && !hidden.includes(id));
  // The user may have kept only Design, then turned off the experiment.
  return visible.length ? visible : PANEL_TOOLS.filter(tool => tool.id === "files");
}
