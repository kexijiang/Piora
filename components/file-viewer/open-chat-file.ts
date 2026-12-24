import { getFileName } from "@/lib/file-paths";
import { failureMessage, openLinkedFile } from "@/lib/file-preview/open-linked-file";
import type { TranslationParams } from "@/lib/i18n/types";
import { showPioraMessage } from "../PioraMessage";

export async function openChatFile(filePath: string, openInBuiltIn: (preferBuiltIn: boolean) => void, t: (key: string, params?: TranslationParams) => string) {
  const outcome = await openLinkedFile({ filePath, desktop: window.piDesktop });
  if (outcome.kind === "built-in") {
    openInBuiltIn(false);
    return;
  }

  const notice = outcome.kind === "opened-external"
    ? { title: t("files.openedWithDefaultAppTitle"), message: getFileName(filePath), tone: "info" as const, durationMs: 6000 }
    : {
      title: t("files.openWithDefaultAppFailedTitle"),
      message: t(failureMessage[outcome.reason]),
      tone: "error" as const,
      durationMs: 8000,
    };
  await showPioraMessage({
    ...notice,
    presentation: "notice",
    actions: [{ id: "done", label: t("i18n.close") }],
  });
}
