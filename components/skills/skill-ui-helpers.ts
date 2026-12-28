import type { SkillInfo, SkillInstallInfo, SkillInstallScope, SkillUpdateResult } from "@/lib/api-types";
import type { CatalogSkill } from "@/lib/skill-sources/types";
import type { TranslationParams } from "@/lib/i18n/types";
import { SkillsRequestError } from "./client";

export type ManagedInstallSummary = SkillInstallInfo & { name: string };

export type CatalogInstallMatch =
  | { kind: "none" }
  | {
    kind: "updatable";
    install: SkillInstallInfo;
    hasUpdate: boolean;
    currentVersion?: string;
    latestVersion?: string;
    localModified?: boolean;
  }
  | { kind: "pinned"; install: SkillInstallInfo }
  | { kind: "source-unavailable"; install: SkillInstallInfo }
  | { kind: "conflict"; sourceName?: string; localOnly: boolean };

export function skillUpdateKey(install?: Pick<SkillInstallInfo, "scope" | "package">): string {
  return install ? `${install.scope}:${install.package}` : "";
}

export function formatSkillVersion(version?: string): string {
  if (!version) return "";
  const trimmed = version.trim();
  if (/^[0-9a-f]{12,}$/i.test(trimmed)) return trimmed.slice(0, 7);
  return trimmed;
}

function normalizeName(value?: string): string {
  return (value ?? "").trim().toLowerCase();
}

function normalizeSkillSlug(value?: string): string {
  const trimmed = (value ?? "").trim().toLowerCase();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function matchesCatalogIdentity(item: CatalogSkill, install: SkillInstallInfo, installedName?: string): boolean {
  if (install.sourceId === item.sourceId && install.skillId === item.id) return true;
  if (item.sourceId === "skills-sh" && install.skillsShUrl?.replace(/^https?:\/\//, "") === `skills.sh/${item.id}`) {
    return true;
  }
  if (install.sourceId === item.sourceId) {
    const itemName = normalizeName(item.name);
    const itemSlug = normalizeSkillSlug(item.id);
    const candidateName = normalizeName(installedName);
    const candidateSlug = normalizeSkillSlug(install.skillId);
    if (candidateName && (candidateName === itemName || candidateName === itemSlug)) return true;
    if (candidateSlug && candidateSlug === itemSlug) return true;
  }
  return false;
}

function collectScopedInstalls(
  installed: SkillInfo[],
  managedInstalls: ManagedInstallSummary[] | undefined,
  targetScope?: SkillInstallScope,
): Array<{ name: string; scope: SkillInstallScope; install?: SkillInstallInfo }> {
  const rows: Array<{ name: string; scope: SkillInstallScope; install?: SkillInstallInfo }> = [];
  const seenPackages = new Set<string>();
  for (const item of managedInstalls ?? []) {
    if (targetScope && item.scope !== targetScope) continue;
    const key = skillUpdateKey(item);
    seenPackages.add(key);
    rows.push({ name: item.name, scope: item.scope, install: item });
  }
  for (const skill of installed) {
    const scope: SkillInstallScope = skill.install?.scope || (skill.sourceInfo?.scope === "project" ? "project" : "global");
    if (targetScope && scope !== targetScope) continue;
    if (skill.install) {
      const key = skillUpdateKey(skill.install);
      if (seenPackages.has(key)) continue;
      seenPackages.add(key);
    }
    rows.push({ name: skill.name, scope, install: skill.install });
  }
  return rows;
}

export function matchInstalledSkill(
  item: CatalogSkill,
  installed: SkillInfo[],
  managedInstalls: ManagedInstallSummary[] | undefined,
  updates: Record<string, SkillUpdateResult>,
  targetScope?: SkillInstallScope,
): CatalogInstallMatch {
  const candidates = collectScopedInstalls(installed, managedInstalls, targetScope);
  const direct = candidates.find((row) => row.install && matchesCatalogIdentity(item, row.install, row.name));
  if (direct?.install) {
    const install = direct.install;
    if (install.pinned) return { kind: "pinned", install };
    if (install.sourceType === "piora" && !install.canCheckForUpdates) {
      return { kind: "source-unavailable", install };
    }
    const update = updates[skillUpdateKey(install)];
    const currentVersion = update?.currentVersion ?? install.versionHash;
    const latestVersion = update?.latestVersion ?? item.version;
    const versionChanged = Boolean(
      currentVersion && latestVersion && currentVersion.trim() !== latestVersion.trim(),
    );
    const hasUpdate = update
      ? update.state === "update-available"
      : versionChanged;
    return {
      kind: "updatable",
      install,
      hasUpdate,
      currentVersion,
      latestVersion,
      localModified: update?.localModified,
    };
  }

  if (targetScope) {
    const itemName = normalizeName(item.name);
    const itemSlug = normalizeSkillSlug(item.id);
    const collision = candidates.find((row) => {
      const name = normalizeName(row.name);
      return name === itemName || name === itemSlug;
    });
    if (collision) {
      if (collision.install) {
        return { kind: "conflict", sourceName: collision.install.source, localOnly: false };
      }
      return { kind: "conflict", localOnly: true };
    }
  }
  return { kind: "none" };
}

export function hasOtherScopeInstall(
  name: string,
  installed: SkillInfo[],
  managedInstalls: ManagedInstallSummary[] | undefined,
  currentScope: SkillInstallScope,
): boolean {
  const target = normalizeName(name);
  if (!target) return false;
  if (installed.some((skill) => {
    const scope: SkillInstallScope = skill.install?.scope || (skill.sourceInfo?.scope === "project" ? "project" : "global");
    return normalizeName(skill.name) === target && scope !== currentScope;
  })) return true;
  return Boolean(managedInstalls?.some((item) => normalizeName(item.name) === target && item.scope !== currentScope));
}

export function formatSkillRequestError(
  error: unknown,
  t: (key: string, params?: TranslationParams) => string,
): string {
  if (error instanceof SkillsRequestError) {
    switch (error.code) {
      case "conflict":
        return t("skills.errorConflict");
      case "stale-local":
        return t("skills.overwriteStale");
      case "modified":
        return t("skills.errorModified");
      case "changed":
      case "disabled":
      case "missing":
        return t("skills.errorChanged");
      case "auth":
        return t("skills.errorAuth");
      case "network":
      case "timeout":
      case "upstream":
        return t("skills.errorNetwork");
      case "integrity":
      case "archive":
      case "format":
        return t("skills.errorIntegrity");
      case "busy":
        return t("skills.errorBusy");
      case "size":
        return t("skills.descriptionTooLarge");
      default:
        break;
    }
    if (error.status === 409) return t("skills.errorConflict");
    if (error.status === 401 || error.status === 403) return t("skills.errorAuth");
    if (error.status === 502 || error.status === 503 || error.status === 504) return t("skills.errorNetwork");
    return error.message;
  }
  return error instanceof Error ? error.message : String(error);
}
