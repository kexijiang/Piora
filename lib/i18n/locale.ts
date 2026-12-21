import type { Locale } from "./types";

/** Ignore missing or unsupported UI preferences from older clients. */
export function parseUiLocale(value: unknown): Locale | undefined {
  return value === "zh-CN" || value === "en" ? value : undefined;
}
