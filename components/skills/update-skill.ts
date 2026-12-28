import type { SkillInstallInfo } from "@/lib/api-types";
import type { TranslationParams } from "@/lib/i18n/types";
import { requestConfirmation } from "../ConfirmDialog";
import { SkillsRequestError, skillsRequest } from "./client";

/** Single-skill gestures only. Bulk updates must never retry with overwrite. */
export async function updateSkillWithConfirmation(
  install: SkillInstallInfo,
  name: string,
  cwd: string,
  t: (key: string, params?: TranslationParams) => string,
  detail?: { id: string; version?: string },
): Promise<boolean> {
  const request = {
    cwd: cwd || undefined, scope: install.scope, package: install.package,
    installId: install.installId, skillId: detail?.id, version: detail?.version,
  };
  try {
    await skillsRequest("/update", request);
  } catch (error) {
    if (!(error instanceof SkillsRequestError) || error.status !== 409 || error.code !== "modified"
      || !install.installId || !error.localHash || !/^[a-f0-9]{64}$/.test(error.localHash)) throw error;
    const confirmed = await requestConfirmation({
      title: t("skills.overwriteTitle"),
      message: t("skills.overwriteConfirm", { name, scope: t(`skills.${install.scope}`), source: install.source }),
      confirmLabel: t("skills.overwrite"), cancelLabel: t("skills.keepLocal"),
      focusCancel: true, tone: "danger",
    });
    if (!confirmed) return false;
    await skillsRequest("/update", { ...request, overwriteLocalHash: error.localHash });
  }
  return true;
}
