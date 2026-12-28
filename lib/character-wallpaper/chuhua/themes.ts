/** Original art is anchored at these percentages in the static and animated versions. */
const common = {
  group: "chuhua",
  sidebarOverlay: 36,
  filePanelOverlay: 42,
  blur: 0,
} as const;

export const CHUHUA_THEMES = [
  {
    ...common,
    id: "character-chuhua-whale",
    scene: "whale",
    nameZh: "泪落成鲸",
    nameEn: "A Whale from One Tear",
    isDark: true,
    asset: "/themes/character-backgrounds/chuhua-whale.webp",
    colors: { bg: "#0C172B", panel: "#17304C", accent: "#9BDEFF", text: "#EEEFFF" },
    overlay: 45,
    focusX: 0.687, focusY: 0.37,
  },
  {
    ...common,
    id: "character-chuhua-phoenix",
    scene: "phoenix",
    nameZh: "凤醒珠帘",
    nameEn: "The Phoenix Awakes",
    isDark: true,
    asset: "/themes/character-backgrounds/chuhua-phoenix.webp",
    colors: { bg: "#1A1016", panel: "#35212A", accent: "#FFBD74", text: "#FFF1E5" },
    overlay: 25,
    focusX: 0.735, focusY: 0.34,
  },
  {
    ...common,
    id: "character-chuhua-sword",
    scene: "sword",
    nameZh: "一剑停雪",
    nameEn: "A Blade Stills the Snow",
    isDark: true,
    asset: "/themes/character-backgrounds/chuhua-sword.webp",
    colors: { bg: "#0C1625", panel: "#1B304A", accent: "#BCDFFF", text: "#EFF5FF" },
    overlay: 45,
    focusX: 0.716, focusY: 0.4,
  },
  {
    ...common,
    id: "character-chuhua-eclipse",
    scene: "eclipse",
    nameZh: "指间日蚀",
    nameEn: "Eclipse at Her Fingertips",
    isDark: true,
    asset: "/themes/character-backgrounds/chuhua-eclipse.webp",
    colors: { bg: "#120D1C", panel: "#2E203F", accent: "#EFB4FF", text: "#F7F1FF" },
    overlay: 40,
    focusX: 0.84, focusY: 0.37,
  },
  {
    ...common,
    id: "character-chuhua-train",
    scene: "train",
    nameZh: "纸燕末班车",
    nameEn: "Last Train of Paper Swallows",
    isDark: true,
    asset: "/themes/character-backgrounds/chuhua-train.webp",
    colors: { bg: "#141426", panel: "#29263C", accent: "#FFB283", text: "#FAF2FE" },
    overlay: 40,
    focusX: 0.758, focusY: 0.38,
  },
  {
    ...common,
    id: "character-chuhua-spring",
    scene: "spring",
    nameZh: "春山出画",
    nameEn: "Spring Beyond the Fan",
    isDark: false,
    asset: "/themes/character-backgrounds/chuhua-spring.webp",
    colors: { bg: "#FCF8F0", panel: "#E7F1E9", accent: "#126357", text: "#203931" },
    overlay: 30,
    focusX: 0.665, focusY: 0.4,
  },
] as const;

export type ChuhuaTheme = (typeof CHUHUA_THEMES)[number];

export function findChuhuaTheme(id: string | null | undefined): ChuhuaTheme | undefined {
  return CHUHUA_THEMES.find((theme) => theme.id === id);
}
