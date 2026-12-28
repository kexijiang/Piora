/** This data crosses the command journal, browser and local wallpaper library. */
export interface GeneratedTheme {
  readonly title: string;
  readonly mode: "dark" | "light";
  readonly accent: string;
  readonly source: string;
}

export function isGeneratedThemeId(value: unknown): value is string {
  return typeof value === "string" && /^theme-[a-f0-9]{64}$/.test(value);
}

export const THEME_PROMPT_LIMIT = 4_000;
export const GENERATED_THEME_MAX_BYTES = 64 * 1024;

export function isGeneratedTheme(value: unknown): value is GeneratedTheme {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<GeneratedTheme>;
  return typeof data.title === "string" && data.title.length > 0 && data.title.length <= 80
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
