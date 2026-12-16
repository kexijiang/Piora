import type { useRightPanelTools } from "@/hooks/useRightPanelTools";
import type { KeyboardEvent } from "react";
import { useI18n } from "@/hooks/useI18n";
import { PANEL_TOOLS } from "@/lib/workspace/panel-tools";
import { AliIcon } from "../AliIcon";
import styles from "./WorkspacePanel.module.css";

type ShortcutLabels = Readonly<Record<string, string>>;

export function navigateToolMenu(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
  if (!buttons.length) return;
  const index = buttons.findIndex(button => button === document.activeElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
  event.preventDefault();
  buttons[next].focus();
}

export function PanelToolLabel({ tool, shortcutLabels }: { tool: typeof PANEL_TOOLS[number]; shortcutLabels: ShortcutLabels }) {
  const { t } = useI18n();
  const shortcut = "shortcut" in tool && shortcutLabels?.[tool.shortcut];
  return <>
    <AliIcon name={tool.icon} size={15} />
    <span>{t(`workspace.${tool.id}`)}</span>
    {shortcut && <kbd aria-hidden="true">{shortcut}</kbd>}
  </>;
}

export function PanelToolChecklist({ tools, shortcutLabels, onDone }: {
  tools: ReturnType<typeof useRightPanelTools>;
  shortcutLabels: ShortcutLabels;
  onDone: () => void;
}) {
  const { t } = useI18n();
  return <>
    <div className={styles.toolHint}>{t("workspace.toolsHint")}</div>
    {PANEL_TOOLS.map(tool => {
      const gated = tool.id === "design" && !tools.designEnabled;
      const checked = tools.visible.some(item => item.id === tool.id);
      return <button key={tool.id} type="button" role="menuitemcheckbox" aria-checked={checked}
        aria-label={t(`workspace.${tool.id}`)} disabled={!tools.loaded || gated || (checked && tools.visible.length === 1)}
        onClick={() => tools.toggle(tool.id)}>
        <span className={styles.toolCheck}>{checked && <AliIcon name="check" size={12} />}</span>
        <PanelToolLabel tool={tool} shortcutLabels={shortcutLabels} />
        {gated && <small>{t("workspace.designNeedsLab")}</small>}
      </button>;
    })}
    <div role="separator" className={styles.toolDivider} />
    <button type="button" role="menuitem" onClick={onDone}>
      <AliIcon name="check" size={15} /><span>{t("workspace.toolsDone")}</span>
    </button>
  </>;
}
