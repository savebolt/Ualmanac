export type ThemeId = "ualmanac";
export type ThemeMeta = {
  id: ThemeId;
  name: string;
  swatch: [string, string, string, string];
  dark: boolean;
};
export const THEMES: ThemeMeta[] = [
  {
    id: "ualmanac",
    name: "Midnight Almanac",
    swatch: ["#01143F", "#001E50", "#007A9A", "#F2F0E8"],
    dark: true,
  },
];
export const DEFAULT_THEME: ThemeId = "ualmanac";
export function isThemeId(value: unknown): value is ThemeId {
  return value === "ualmanac";
}
