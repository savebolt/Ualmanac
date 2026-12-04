/**
 * A generated theme, and the rules that keep a hand-edited settings file from
 * putting garbage into inline CSS.
 */

import { hexToOklch, isHex, normalizeHex, oklchToHex, type Oklch } from "./color.ts";
import { COLOR_TOKENS, type TokenName } from "./tokens.ts";
import { DEFAULT_THEME, THEMES, type ThemeId, type ThemeMeta } from "../themes/index.ts";

export type ThemeMode = "dark" | "light";

export type Gradient = {
  enabled: boolean;
  angle: number;
  /** 2..5 hex stops, in order. */
  stops: string[];
  /** 0..100 — how much of the gradient survives. 0 = solid accent. */
  opacity: number;
  /** 0..16 px — softness of the gradient layer. Text is never blurred. */
  blur: number;
};

export type CustomTheme = {
  mode: ThemeMode;
  canvas: string;
  accent: string;
  ink: string;
  /** 0..100 — how far the panel ramp steps from the canvas. */
  shade: number;
  /** 0..100 — how much of the accent hue bleeds into neutrals. */
  tint: number;
  /** 0..100 — chroma of the accent and status colours. */
  intensity: number;
  gradient: Gradient;
  overrides: Partial<Record<TokenName, string>>;
};

export const DEFAULT_CUSTOM: CustomTheme = {
  mode: "dark",
  canvas: "#2d353b",
  accent: "#a7c080",
  ink: "#d3c6aa",
  shade: 50,
  tint: 15,
  intensity: 60,
  gradient: { enabled: false, angle: 135, stops: ["#a7c080", "#9ad3a1"], opacity: 100, blur: 0 },
  overrides: {},
};

export function themeMeta(id: ThemeId): ThemeMeta {
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.id === DEFAULT_THEME)!;
}

/** A second accent in the same lightness band, so button text stays readable. */
function siblingAccent(hex: string): string {
  const color = hexToOklch(hex);
  return oklchToHex({
    ...color,
    h: (color.h + 22) % 360,
    l: Math.min(0.95, color.l + 0.04),
  });
}

/** Seeds the editor with the preset that is active, so it never opens empty. */
export function seedFromTheme(id: ThemeId): CustomTheme {
  const meta = themeMeta(id);
  const [bg, , accent, text] = meta.swatch;
  return {
    ...DEFAULT_CUSTOM,
    mode: meta.dark ? "dark" : "light",
    canvas: bg,
    accent,
    ink: text,
    gradient: {
      enabled: false,
      angle: 135,
      stops: [accent, siblingAccent(accent)],
      opacity: 100,
      blur: 0,
    },
    overrides: {},
  };
}

const clampNumber = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

function cleanOverrides(raw: unknown): Partial<Record<TokenName, string>> {
  if (!raw || typeof raw !== "object") return {};
  const out: Partial<Record<TokenName, string>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(COLOR_TOKENS as string[]).includes(key)) continue;
    const hex = typeof value === "string" ? normalizeHex(value) : null;
    if (hex) out[key as TokenName] = hex;
  }
  return out;
}

function cleanGradient(raw: unknown, fallback: CustomTheme): Gradient {
  if (!raw || typeof raw !== "object") return { ...fallback.gradient };
  const value = raw as Partial<Gradient>;
  const stops = Array.isArray(value.stops)
    ? value.stops.map((s) => (typeof s === "string" ? normalizeHex(s) : null)).filter(Boolean)
    : [];
  const safeStops = (stops.length >= 2 ? stops : fallback.gradient.stops) as string[];
  return {
    enabled: Boolean(value.enabled),
    angle: clampNumber(value.angle, 0, 360, fallback.gradient.angle),
    stops: safeStops.slice(0, 5),
    opacity: clampNumber(value.opacity, 0, 100, fallback.gradient.opacity ?? 100),
    blur: clampNumber(value.blur, 0, 16, fallback.gradient.blur ?? 0),
  };
}

/**
 * Never throws. A settings file from another build, or one edited by hand, must
 * still produce a theme that can be painted.
 */
export function sanitizeCustom(raw: unknown, fallback: CustomTheme = DEFAULT_CUSTOM): CustomTheme {
  if (!raw || typeof raw !== "object") {
    return {
      ...fallback,
      gradient: { ...fallback.gradient, stops: [...fallback.gradient.stops] },
      overrides: { ...fallback.overrides },
    };
  }
  const value = raw as Partial<CustomTheme>;
  return {
    mode: value.mode === "light" ? "light" : fallback.mode,
    canvas: normalizeHex(String(value.canvas ?? "")) ?? fallback.canvas,
    accent: normalizeHex(String(value.accent ?? "")) ?? fallback.accent,
    ink: normalizeHex(String(value.ink ?? "")) ?? fallback.ink,
    shade: clampNumber(value.shade, 0, 100, fallback.shade),
    tint: clampNumber(value.tint, 0, 100, fallback.tint),
    intensity: clampNumber(value.intensity, 0, 100, fallback.intensity),
    gradient: cleanGradient(value.gradient, fallback),
    overrides: cleanOverrides(value.overrides),
  };
}

export function isCustomTheme(value: unknown): value is CustomTheme {
  return Boolean(value) && typeof value === "object" && isHex((value as CustomTheme).canvas);
}

/** Lightness bands the two modes live in. */
const BANDS = {
  canvas: { dark: [0.12, 0.34], light: [0.93, 0.985] },
  ink: { dark: [0.78, 0.94], light: [0.18, 0.34] },
} as const;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Keeps the relative position inside the band, so flipping twice is stable. */
function moveBand(value: number, from: readonly [number, number], to: readonly [number, number]) {
  const t = clamp01((value - from[0]) / (from[1] - from[0]));
  return to[0] + t * (to[1] - to[0]);
}

/**
 * Switching Dark/Light must move the seeds too, not just the ramp direction:
 * a dark canvas with light-mode panels is a palette nobody asked for.
 */
export function withMode(custom: CustomTheme, mode: ThemeMode): CustomTheme {
  if (mode === custom.mode) return custom;
  const from = custom.mode;
  const map = (hex: string, kind: "canvas" | "ink"): string => {
    const color: Oklch = hexToOklch(hex);
    return oklchToHex({ ...color, l: moveBand(color.l, BANDS[kind][from], BANDS[kind][mode]) });
  };

  const canvas = map(custom.canvas, "canvas");
  const ink = map(custom.ink, "ink");
  const stops = custom.gradient.stops.map((stop) => {
    const hex = normalizeHex(stop);
    if (hex === normalizeHex(custom.canvas)) return canvas;
    if (hex === normalizeHex(custom.ink)) return ink;
    return stop;
  });

  return { ...custom, mode, canvas, ink, gradient: { ...custom.gradient, stops } };
}

/** Total order used for the JSON round-trip check in themecheck. */
export function customKey(custom: CustomTheme): string {
  return JSON.stringify(custom);
}
