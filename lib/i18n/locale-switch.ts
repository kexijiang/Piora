import type { Locale } from "./types";

export const localeStorageKey = "pi-locale";
const switching = "pi-locale:loading-en";

/** Keep a tab-local intent only while the English chunk is loading. A fresh
 * document can finish the switch after a reload. An older intent cannot
 * displace a choice already saved in another window. */
export function beginEnglishSwitch() {
  try {
    const previous = localStorage.getItem(localeStorageKey);
    sessionStorage.setItem(switching, previous === "zh-CN" ? "zh-CN" : "unset");
  } catch {
    // The in-memory switch still works when storage has been disabled.
  }
}

export function clearEnglishSwitch() {
  try { sessionStorage.removeItem(switching); } catch { /* storage unavailable */ }
}

export function resumeEnglishSwitch() {
  try {
    const pending = sessionStorage.getItem(switching);
    if (!pending) return false;
    const saved = localStorage.getItem(localeStorageKey);
    if ((pending === "zh-CN" && saved === pending) || (pending === "unset" && saved === null)) return true;
    clearEnglishSwitch();
  } catch { /* fall back to the normal preference lookup */ }
  return false;
}

export function persistLocale(locale: Locale) {
  try { localStorage.setItem(localeStorageKey, locale); } catch { /* keep the rendered locale */ }
  clearEnglishSwitch();
}
