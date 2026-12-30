export const MAX_THEME_REVISIONS = 3;
const recoveryKinds = ["recovered", "continued", "simplified"] as const;
export type ThemeReviewPhase = "theme_continue" | "theme_simplify" | "theme_render" | "theme_review" | "theme_refine";
const reviewStatuses = ["approved", "limit", "unchanged", "noVision", "agentUnavailable", "noBrowser", "noFrame", "failed", "timeout"] as const;

/** Only these counters and the outcome persist. Never journal review images or model deliberations. */
export interface ThemeReview {
  readonly status: typeof reviewStatuses[number];
  readonly attempts: number;
  readonly reviewed: number;
  readonly selected: number;
  readonly viaAgent: boolean;
}

function isThemeReview(value: ThemeReview): boolean {
  return !!value && reviewStatuses.includes(value.status) && typeof value.viaAgent === "boolean"
    && Number.isInteger(value.attempts) && value.attempts >= 0 && value.attempts <= MAX_THEME_REVISIONS
    && Number.isInteger(value.reviewed) && value.reviewed >= 0 && value.reviewed <= value.attempts + 1
    && Number.isInteger(value.selected) && value.selected >= 0 && value.selected <= value.attempts;
}

/** This data crosses the command journal, browser and local wallpaper library. */
export interface GeneratedTheme {
  readonly title: string;
  readonly mode: "dark" | "light";
  readonly accent: string;
  readonly source: string;
  readonly review?: ThemeReview;
  readonly referenceCount?: number;
  readonly recovery?: typeof recoveryKinds[number];
}

export function isGeneratedThemeId(value: unknown): value is string {
  return typeof value === "string" && /^theme-[a-f0-9]{64}$/.test(value);
}

export const THEME_PROMPT_LIMIT = 4_000;
export const GENERATED_THEME_MAX_BYTES = 64 * 1024;

export function isGeneratedTheme(value: unknown): value is GeneratedTheme {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<GeneratedTheme>;
  return (data.review === undefined || isThemeReview(data.review))
    && (data.referenceCount === undefined || (Number.isSafeInteger(data.referenceCount) && data.referenceCount > 0))
    && (data.recovery === undefined || recoveryKinds.includes(data.recovery))
    && typeof data.title === "string" && data.title.length > 0 && data.title.length <= 80
    && (data.mode === "dark" || data.mode === "light")
    && typeof data.accent === "string" && /^#[0-9a-f]{6}$/i.test(data.accent)
    && typeof data.source === "string" && data.source.length > 0 && data.source.length <= GENERATED_THEME_MAX_BYTES
    && new TextEncoder().encode(data.source).length <= GENERATED_THEME_MAX_BYTES;
}

/** Only the bundled extension gets argument hints, queue semantics and a lower-case alias. */
export function isThemeCommand(command: {
  name: string;
  source: string;
  sourceInfo?: { path: string; source: string };
}): boolean {
  return command.name === "Theme" && command.source === "extension" && command.sourceInfo?.source === "piora"
    && /(?:^|[/\\])piora-theme\.ts$/i.test(command.sourceInfo?.path ?? "");
}

export function themeFileName(theme: GeneratedTheme): string {
  return (theme.title.replace(/[\\/:*?"<>|]/g, "-").trim().slice(0, 64) || "Piora") + ".js";
}
