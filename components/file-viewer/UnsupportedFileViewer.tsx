"use client";

import { canOpenWithSystemDefaultApp } from "@/lib/file-types";
import { PreviewMessage, PreviewShell } from "./PreviewShell";
import type { FileViewerProps } from "./shared";

export function UnsupportedFileViewer(props: FileViewerProps) {
  return <PreviewShell {...props} automatic={!props.preferBuiltIn}>
    {({ access }) => <PreviewMessage message={access === "reference" ? "files.unsupportedReference"
      : canOpenWithSystemDefaultApp(props.filePath) ? "files.unsupportedPreview" : "files.executableRevealOnly"} />}
  </PreviewShell>;
}
