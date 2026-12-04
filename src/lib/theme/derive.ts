/**
 * Turns three colours into the 24-token contract.
 *
 * Pure: same input, same output. No DOM, no clock, no randomness. The audit
 * step is the only place that changes a value, and every change it makes is
 * reported so the studio can show it.
 */

import {
  contrastRatio,
  ensureContrast,
  hexToOklch,
  mixOklch,
  mixHue,
  normalizeHex,
  oklchToHex,
  withAlpha,
  type Oklch,
} from "./color.ts";
import { COLOR_TOKENS, TOKEN_NAMES, type TokenName } from "./tokens.ts";
import type { CustomTheme } from "./custom.ts";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type Correction = {
  token: TokenName;
  from: string;
  to: string;
  reason: "contrast" | "gamut";
  ratioBefore?: number;
  ratioAfter?: number;
  reachable: boolean;
};

export type ContrastCheck = {
  pair: string;
  ratio: number;
  floor: number;
  pass: boolean;
};

export type Palette = {
  tokens: Record<TokenName, string>;
  corrections: Correction[];
  contrast: ContrastCheck[];
  /** Non-token knobs the shell needs for the gradient layers. */
  gradient: { active: boolean; blur: number };
};

const SEMANTIC_HUES: Array<[TokenName, number]> = [
  ["success", 145],
  ["warn", 80],
  ["danger", 27],
  ["info", 245],
  ["purple", 330],
];

const EFFECTS = {
  dark: {
    shadow: "0 18px 40px rgba(8, 10, 12, 0.55)",
    shadowSm: "0 6px 16px rgba(8, 10, 12, 0.4)",
    grain: "0.035",
  },
  light: {
    shadow: "0 16px 32px rgba(22, 24, 27, 0.1)",
    shadowSm: "0 4px 12px rgba(22, 24, 27, 0.08)",
    grain: "0",
  },
} as const;

export function derivePalette(custom: CustomTheme): Palette {
  const corrections: Correction[] = [];
  const dark = custom.mode === "dark";

  const canvas = hexToOklch(custom.canvas);
  const accentSeed = hexToOklch(custom.accent);
  const inkSeed = hexToOklch(custom.ink);

  const fix = (token: TokenName, hex: string, against: string, floor: number): string => {
    const result = ensureContrast(hex, against, floor);
    const before = contrastRatio(result.from, against);
    if (result.changed || !result.reachable) {
      corrections.push({
        token,
        from: result.from,
        to: result.hex,
        reason: "contrast",
        ratioBefore: Math.round(before * 100) / 100,
        ratioAfter: Math.round(result.ratio * 100) / 100,
        reachable: result.reachable,
      });
    }
    return result.hex;
  };

  /* ------------------------------------------------------------ surfaces */
  const step = 0.018 + (custom.shade / 100) * 0.03;
  const hue = mixHue(canvas.h, accentSeed.h, (custom.tint / 100) * 0.5);
  const chroma = Math.min(0.035, canvas.c + (custom.tint / 100) * 0.012);
  const surface = (l: number): string => oklchToHex({ l: clamp(l, 0.05, 0.995), c: chroma, h: hue });

  const bg = normalizeHex(custom.canvas) ?? "#2d353b";
  const bgElev = surface(canvas.l - 0.8 * step);
  const panel = surface(canvas.l + (dark ? 1.2 : 0.4) * step);
  const panel2 = surface(canvas.l + (dark ? 2.6 : -0.9) * step);
  const panel3 = surface(canvas.l + (dark ? 4.0 : -1.6) * step);

  /* -------------------------------------------------------------- rules */
  const panel2Oklch = hexToOklch(panel2);
  let borderOklch: Oklch = mixOklch(hexToOklch(panel3), inkSeed, 0.1);
  if (Math.abs(borderOklch.l - panel2Oklch.l) < 0.035) {
    const dir = borderOklch.l >= panel2Oklch.l ? 1 : -1;
    borderOklch = { ...borderOklch, l: clamp(panel2Oklch.l + dir * 0.035, 0.02, 0.98) };
  }
  const border = oklchToHex(borderOklch);
  const borderStrong = oklchToHex(mixOklch(borderOklch, inkSeed, 0.18));

  /* --------------------------------------------------------------- text */
  const away = inkSeed.l >= canvas.l ? 1 : -1;
  const text = fix("text", normalizeHex(custom.ink) ?? "#d3c6aa", panel2, 4.5);
  const textStrong = fix(
    "text-strong",
    oklchToHex({ ...inkSeed, l: clamp(inkSeed.l + away * 0.07, 0.02, 0.995) }),
    panel2,
    4.5,
  );
  const muted = fix("muted", oklchToHex(mixOklch(inkSeed, canvas, 0.38)), panel2, 4.5);
  const faint = fix("faint", oklchToHex(mixOklch(inkSeed, canvas, 0.55)), panel2, 3.0);

  /* ------------------------------------------------------------- accent */
  const chromaFactor = 0.4 + (custom.intensity / 100) * 0.6;
  const accentBase: Oklch = {
    l: accentSeed.l,
    c: clamp(accentSeed.c * chromaFactor, 0, 0.4),
    h: accentSeed.h,
  };

  const WHITE = "#f7f7f5";
  const BLACK = "#121316";
  const pickContrast = (backgrounds: string[]): string => {
    const worst = (candidate: string) =>
      Math.min(...backgrounds.map((background) => contrastRatio(candidate, background)));
    return worst(WHITE) >= worst(BLACK) ? WHITE : BLACK;
  };

  let accent = oklchToHex(accentBase);
  const accentSeedHex = accent;
  accent = fix("accent", accent, bg, 4.5);

  // A mid-tone accent can fail both white and near-black text (max ≈ 4.2:1).
  // Move it further away from the canvas until one side clears 4.5, keeping
  // the hue. This also keeps the link contrast, which only improves.
  let accentOklch = hexToOklch(accent);
  const canvasOklch = hexToOklch(bg);
  let accentContrast = pickContrast([accent]);
  let fillRatio = contrastRatio(accent, accentContrast);
  if (fillRatio < 4.5) {
    const fillBefore = fillRatio;
    const dir = accentOklch.l >= canvasOklch.l ? 1 : -1;
    for (let i = 0; i < 80 && fillRatio < 4.5; i++) {
      accentOklch = { ...accentOklch, l: clamp(accentOklch.l + dir * 0.005, 0.03, 0.985) };
      accent = oklchToHex(accentOklch);
      accentContrast = pickContrast([accent]);
      fillRatio = contrastRatio(accent, accentContrast);
    }
    // One row per token: `fix()` may already have logged the link correction.
    const index = corrections.findIndex((c) => c.token === "accent");
    if (index >= 0) {
      corrections[index] = {
        ...corrections[index],
        to: accent,
        ratioAfter: Math.round(contrastRatio(accent, bg) * 100) / 100,
        reachable: true,
      };
    } else {
      corrections.push({
        token: "accent",
        from: accentSeedHex,
        to: accent,
        reason: "contrast",
        ratioBefore: Math.round(fillBefore * 100) / 100,
        ratioAfter: Math.round(fillRatio * 100) / 100,
        reachable: fillRatio >= 4.5,
      });
    }
  }
  const accent2 = fix(
    "accent-2",
    oklchToHex({
      l: clamp(accentBase.l + 0.05, 0.05, 0.99),
      c: accentBase.c,
      h: (accentBase.h + 18) % 360,
    }),
    bg,
    3.0,
  );
  const ring = withAlpha(accent, 0.45);

  /* ----------------------------------------------------------- semantic */
  const semanticL = dark
    ? clamp(accentBase.l, 0.55, 0.82)
    : clamp(accentBase.l, 0.4, 0.62);
  const semanticC = clamp(accentBase.c, 0.06, 0.16) * (0.6 + (custom.intensity / 100) * 0.4);
  const semantic = Object.fromEntries(
    SEMANTIC_HUES.map(([name, h]) => [
      name,
      fix(name, oklchToHex({ l: semanticL, c: semanticC, h }), bg, 4.5),
    ]),
  ) as Record<"success" | "warn" | "danger" | "info" | "purple", string>;

  /* ------------------------------------------------------------ gradient */
  const rawStops = custom.gradient.stops
    .map((s) => normalizeHex(s))
    .filter((s): s is string => Boolean(s))
    .slice(0, 5);
  const gradientOn = custom.gradient.enabled && rawStops.length >= 2;
  const gradientOpacity = clamp(custom.gradient.opacity, 0, 100) / 100;
  const gradientBlur = clamp(custom.gradient.blur, 0, 16);
  // Fade toward the corrected accent, not toward transparency: the text on a
  // filled button keeps the same contrast at every opacity.
  const stops = rawStops.map((stop) =>
    oklchToHex(mixOklch(hexToOklch(stop), hexToOklch(accent), 1 - gradientOpacity)),
  );
  // With a gradient, the text sits on every stop: pick the colour that is
  // readable on the worst one.
  if (gradientOn) accentContrast = pickContrast(stops);
  const accentFill = gradientOn
    ? `linear-gradient(${Math.round(custom.gradient.angle)}deg, ${stops.join(", ")})`
    : accent;

  /* --------------------------------------------------------------- paint */
  const tokens: Record<TokenName, string> = {
    bg,
    "bg-elev": bgElev,
    panel,
    "panel-2": panel2,
    "panel-3": panel3,
    border,
    "border-strong": borderStrong,
    text,
    "text-strong": textStrong,
    muted,
    faint,
    accent,
    "accent-2": accent2,
    "accent-contrast": accentContrast,
    success: semantic.success,
    warn: semantic.warn,
    danger: semantic.danger,
    info: semantic.info,
    purple: semantic.purple,
    shadow: EFFECTS[custom.mode].shadow,
    "shadow-sm": EFFECTS[custom.mode].shadowSm,
    ring,
    grain: EFFECTS[custom.mode].grain,
    "accent-fill": accentFill,
  };

  /* ------------------------------------------------------------ overrides */
  for (const name of COLOR_TOKENS) {
    const override = custom.overrides[name];
    const hex = override ? normalizeHex(override) : null;
    if (hex) tokens[name] = hex;
  }

  /* ---------------------------------------------------------------- audit */
  const checks: Array<[string, TokenName, TokenName, number]> = [
    ["text / canvas", "text", "bg", 4.5],
    ["text / card", "text", "panel-2", 4.5],
    ["heading / canvas", "text-strong", "bg", 4.5],
    ["secondary / canvas", "muted", "bg", 4.5],
    ["metadata / canvas", "faint", "bg", 3.0],
    ["accent / canvas", "accent", "bg", 4.5],
    ["text on accent", "accent-contrast", "accent", 4.5],
    ...SEMANTIC_HUES.map(
      ([name]) => [String(name) + " / canvas", name, "bg" as TokenName, 4.5] as [string, TokenName, TokenName, number],
    ),
  ];
  const contrast: ContrastCheck[] = checks.map(([pair, a, b, floor]) => {
    const ratio = contrastRatio(tokens[a], tokens[b]);
    return { pair, ratio: Math.round(ratio * 100) / 100, floor, pass: ratio >= floor };
  });

  if (gradientOn) {
    const ratio = Math.min(...stops.map((stop) => contrastRatio(tokens["accent-contrast"], stop)));
    contrast.push({
      pair: "text on gradient",
      ratio: Math.round(ratio * 100) / 100,
      floor: 4.5,
      pass: ratio >= 4.5,
    });
  }

  // Guard against a typo in the token table: every name must be present.
  for (const name of TOKEN_NAMES) {
    if (!(name in tokens)) tokens[name] = bg;
  }

  return { tokens, corrections, contrast, gradient: { active: gradientOn, blur: gradientBlur } };
}

export function applyPalette(palette: Palette, root: HTMLElement): void {
  for (const name of TOKEN_NAMES) {
    root.style.setProperty(`--${name}`, palette.tokens[name]);
  }
  root.style.setProperty("--grad-blur", `${palette.gradient.blur}px`);
}

export function clearPalette(root: HTMLElement): void {
  for (const name of TOKEN_NAMES) root.style.removeProperty(`--${name}`);
  root.style.removeProperty("--grad-blur");
}
