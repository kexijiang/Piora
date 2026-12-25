import type { Locale } from "./types";

/** Ignore missing or unsupported UI preferences from older clients. */
export function parseUiLocale(value: unknown): Locale | undefined {
  return value === "zh-CN" || value === "en" ? value : undefined;
}

/** Also used by startup, crash recovery and standalone windows outside the provider. */
export function readInitialLocale(): Locale {
  if (typeof window === "undefined") return "zh-CN";
  try {
    const stored = parseUiLocale(window.localStorage.getItem("pi-locale"));
    if (stored) return stored;
  } catch {
    // Storage can be disabled by browser privacy settings.
  }
  for (const language of window.navigator.languages?.length ? window.navigator.languages : [window.navigator.language]) {
    if (/^en(?:-|$)/i.test(language)) return "en";
    if (/^zh(?:-|$)/i.test(language)) return "zh-CN";
  }
  return "en";
}
