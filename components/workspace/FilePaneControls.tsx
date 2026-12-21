"use client";

import { useI18n } from "@/hooks/useI18n";
import { AliIcon } from "../AliIcon";
import styles from "./WorkspacePanel.module.css";

// "drawer" is the temporary navigator over the preview on narrow panels.
export type FilePaneLayout = "split" | "tree" | "preview" | "drawer";

interface Props {
  layout: FilePaneLayout;
  onChange: (layout: FilePaneLayout) => void;
  compact: boolean;
  runFiles: boolean;
}

export function FilePaneControls({ layout, onChange, compact, runFiles }: Props) {
  const { t } = useI18n();
  const treeOnly = layout === "tree";
  const previewOnly = layout === "preview" && !compact;
  const drawerOpen = compact && layout === "drawer";
  const treeLabel = t(previewOnly ? "files.expandTree" : "files.collapseTree");
  const previewLabel = t(treeOnly ? "files.expandPreview" : "files.collapsePreview");
  const drawerLabel = t(runFiles ? "files.runFileList" : "files.explorer");

  return <>
    {compact ? <button type="button" className={styles.fileTreeRail}
      aria-label={drawerLabel} title={drawerLabel} aria-controls="piora-file-explorer"
      aria-expanded={drawerOpen} onClick={() => onChange(drawerOpen ? "split" : "drawer")}>
      <AliIcon name={runFiles ? "diff" : "folder-open"} size={16} />
    </button> : !treeOnly && <button type="button" className={styles.filePaneToggle}
      aria-label={treeLabel} title={treeLabel} aria-controls="piora-file-explorer"
      aria-expanded={!previewOnly} onClick={() => onChange(previewOnly ? "split" : "preview")}>
      <AliIcon name={previewOnly ? "panel-left-open" : "panel-left-close"} size={16} />
    </button>}
    {drawerOpen && <button className={styles.fileTreeBackdrop} type="button"
      aria-label={t("i18n.close")} onClick={() => onChange("split")} />}
    {!previewOnly && !drawerOpen && <button type="button" className={styles.filePaneToggle}
      aria-label={previewLabel} title={previewLabel} aria-controls="piora-file-viewer"
      aria-expanded={!treeOnly} onClick={() => onChange(treeOnly ? "split" : "tree")}>
      <AliIcon name={treeOnly ? "panel-left-open" : "panel-left-close"} size={16} style={{ transform: "scaleX(-1)" }} />
    </button>}
  </>;
}
