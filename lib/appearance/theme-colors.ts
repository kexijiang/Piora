import type { BackgroundPreference } from "../backgrounds";
import { isTheme, type Theme } from "../theme-preferences.ts";

export const COLOR_TOKENS = { bg: "--bg", panel: "--bg-panel", accent: "--accent", text: "--text" } as const;
export type ColorChannel = keyof typeof COLOR_TOKENS;
export const COLOR_CHANNELS = Object.keys(COLOR_TOKENS) as ColorChannel[];
export type ThemePalette = Record<ColorChannel, string>;
export type ThemeColors = Record<string, Partial<ThemePalette>>;
export const WALLPAPER_COLORS_CHANGED = "piora:wallpaper-colors";
const hex = /^#[a-f\d]{6}$/i;

type Background = Pick<BackgroundPreference, "source" | "presetId">;

// Several looks use the same UI theme with different artwork. Key by both,
// independently of blur, overlays and motion settings.
export function paletteKey(theme: Theme, background: Background): string {
  const id = background.source === "custom" ? "custom" : background.presetId;
  return id && id !== theme ? theme + ":" + id : theme;
}

export function normalizeThemeColors(value: unknown, knownBackground: (id: string) => boolean): ThemeColors | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const result: ThemeColors = {};
  for (const [key, entry] of Object.entries(value)) {
    const [theme, id, extra] = key.split(":");
    if (!isTheme(theme) || extra !== undefined || (id !== undefined && id !== "custom" && !knownBackground(id))) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const colors: Partial<ThemePalette> = {};
    for (const channel of COLOR_CHANNELS) {
      const color = (entry as Record<string, unknown>)[channel];
      if (typeof color === "string" && hex.test(color)) colors[channel] = color.toLowerCase();
    }
    if (Object.keys(colors).length) result[key] = colors;
  }
  return Object.keys(result).length ? result : undefined;
}

export function withThemeColor(preference: BackgroundPreference, theme: Theme, change: { channel: ColorChannel; color: string } | null): BackgroundPreference {
  const key = paletteKey(theme, preference);
  const themeColors = { ...preference.themeColors };
  if (change) {
    if (!COLOR_CHANNELS.includes(change.channel) || !hex.test(change.color)) return preference;
    themeColors[key] = { ...themeColors[key], [change.channel]: change.color.toLowerCase() };
  } else {
    delete themeColors[key];
  }
  const next = { ...preference };
  if (Object.keys(themeColors).length) next.themeColors = themeColors;
  else delete next.themeColors;
  return next;
}

export function applyThemeColors(root: HTMLElement, preference: BackgroundPreference) {
  const theme = root.dataset.theme;
  const colors = preference.themeColors?.[paletteKey(isTheme(theme) ? theme : "light", preference)];
  const previous = root.dataset.themeColors?.split(" ") ?? [];
  const active: ColorChannel[] = [];
  let wallpaperChanged = false;
  for (const channel of COLOR_CHANNELS) {
    const token = COLOR_TOKENS[channel];
    const value = colors?.[channel];
    if (value) active.push(channel);
    if (!value && !previous.includes(channel)) continue;
    if (root.style.getPropertyValue(token) === (value ?? "")) continue;
    if (value) root.style.setProperty(token, value);
    else root.style.removeProperty(token);
    if (channel === "accent" || channel === "panel") wallpaperChanged = true;
  }
  if (active.length) root.dataset.themeColors = active.join(" ");
  else delete root.dataset.themeColors;
  if (wallpaperChanged) window.dispatchEvent(new Event(WALLPAPER_COLORS_CHANGED));
}

// Also runs for plain themes with no background. Only fixed CSS properties and
// six-digit colors may reach the document before React mounts.
export function paletteInitializationScript(storageKey: string) {
  return `(function(){try{
    var r=document.documentElement,t=r.dataset.theme||"light",p=JSON.parse(localStorage.getItem("${storageKey}"));
    if(!p||!p.themeColors)return;
    var id=p.source==="custom"?"custom":p.source==="builtin"||p.source==="generated"?p.presetId:null;
    var c=p.themeColors[id&&id!==t?t+":"+id:t],tokens=${JSON.stringify(COLOR_TOKENS)},keys=[];
    if(!c)return;
    Object.keys(tokens).forEach(function(k){
      if(typeof c[k]==="string"&&${hex}.test(c[k])){
        r.style.setProperty(tokens[k],c[k]);keys.push(k);
      }
    });
    if(keys.length)r.dataset.themeColors=keys.join(" ");
  }catch(_){}})();`;
}
