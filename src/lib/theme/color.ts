/**
 * Colour math for the theme engine.
 *
 * Everything happens in OKLCH: uniform perceptual lightness, so "50% shade"
 * means the same thing for yellow and for blue. HSL lies about lightness, and
 * a lightness slider built on it drifts per hue.
 *
 * No dependency: the sRGB ↔ OKLab matrices are Björn Ottosson's published
 * constants, and the gamut clamp is a chroma bisection at fixed L and H.
 */

export type Oklch = { l: number; c: number; h: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** `#abc` or `#aabbcc`, with or without `#`, to lower-case `#aabbcc`. */
export function normalizeHex(value: string): string | null {
  const raw = value.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return (
      "#" +
      raw
        .split("")
        .map((c) => c + c)
        .join("")
        .toLowerCase()
    );
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) return "#" + raw.toLowerCase();
  return null;
}

export function isHex(value: unknown): value is string {
  return typeof value === "string" && normalizeHex(value) !== null;
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(channel: number): number {
  const c = channel <= 0.0031308 ? channel * 12.92 : 1.055 * Math.pow(channel, 1 / 2.4) - 0.055;
  return clamp(c, 0, 1) * 255;
}

export function hexToOklch(hex: string): Oklch {
  const value = normalizeHex(hex) ?? "#000000";
  const r = srgbToLinear(parseInt(value.slice(1, 3), 16));
  const g = srgbToLinear(parseInt(value.slice(3, 5), 16));
  const b = srgbToLinear(parseInt(value.slice(5, 7), 16));

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const c = Math.hypot(A, B);
  let h = (Math.atan2(B, A) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h: c < 1e-4 ? 0 : h };
}

type LinearRgb = { r: number; g: number; b: number };

function oklchToLinearRgb(color: Oklch): LinearRgb {
  const { l: L, c: C } = color;
  const h = (color.h * Math.PI) / 180;
  const A = C * Math.cos(h);
  const B = C * Math.sin(h);

  const l = Math.pow(L + 0.3963377774 * A + 0.2158037573 * B, 3);
  const m = Math.pow(L - 0.1055613458 * A - 0.0638541728 * B, 3);
  const s = Math.pow(L - 0.0894841775 * A - 1.291485548 * B, 3);

  return {
    r: 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  };
}

const EPS = 0.0002;

export function inGamut(color: Oklch): boolean {
  const { r, g, b } = oklchToLinearRgb(color);
  return [r, g, b].every((v) => v >= -EPS && v <= 1 + EPS);
}

/**
 * Keeps L and H, gives up chroma. Clamping RGB channels instead would shift the
 * hue and turn a vivid yellow into a muddy olive.
 */
export function clampToGamut(color: Oklch): Oklch {
  if (inGamut(color)) return color;
  let lo = 0;
  let hi = Math.max(0, color.c);
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut({ ...color, c: mid })) lo = mid;
    else hi = mid;
  }
  return { ...color, c: lo };
}

function channelHex(channel: number): string {
  return Math.round(clamp(channel, 0, 255)).toString(16).padStart(2, "0");
}

export function oklchToHex(color: Oklch): string {
  const safe = clampToGamut({ ...color, l: clamp(color.l, 0, 1), c: Math.max(0, color.c) });
  const { r, g, b } = oklchToLinearRgb(safe);
  return "#" + channelHex(linearToSrgb(r)) + channelHex(linearToSrgb(g)) + channelHex(linearToSrgb(b));
}

/** Circular hue interpolation: 350° and 10° are 20° apart, not 340°. */
export function mixHue(a: number, b: number, t: number): number {
  const diff = ((b - a + 540) % 360) - 180;
  return (a + diff * clamp(t, 0, 1) + 360) % 360;
}

export function mixOklch(a: Oklch, b: Oklch, t: number): Oklch {
  const k = clamp(t, 0, 1);
  const hue =
    a.c < 1e-4 && b.c < 1e-4 ? 0 : a.c < 1e-4 ? b.h : b.c < 1e-4 ? a.h : mixHue(a.h, b.h, k);
  return { l: a.l + (b.l - a.l) * k, c: a.c + (b.c - a.c) * k, h: hue };
}

/** Shift L away from `against`, keeping hue and chroma. */
export function shiftAway(color: Oklch, against: Oklch, delta: number): Oklch {
  const dir = color.l >= against.l ? 1 : -1;
  return { ...color, l: clamp(color.l + dir * delta, 0.02, 0.995) };
}

export function relativeLuminance(hex: string): number {
  const value = normalizeHex(hex) ?? "#000000";
  const r = srgbToLinear(parseInt(value.slice(1, 3), 16));
  const g = srgbToLinear(parseInt(value.slice(3, 5), 16));
  const b = srgbToLinear(parseInt(value.slice(5, 7), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio, 1..21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

export function withAlpha(hex: string, alpha: number): string {
  const value = normalizeHex(hex) ?? "#000000";
  const r = parseInt(value.slice(1, 3), 16);
  const g = parseInt(value.slice(3, 5), 16);
  const b = parseInt(value.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(clamp(alpha, 0, 1) * 100) / 100})`;
}

export type ContrastFix = {
  hex: string;
  ratio: number;
  changed: boolean;
  reachable: boolean;
  from: string;
};

/**
 * Nudges `hex` away from `against` in L until the ratio clears `floor`.
 * Hue and chroma are untouched — the user picked the colour, not the
 * lightness. 60 steps of 0.005 is the full useful range.
 */
export function ensureContrast(hex: string, against: string, floor: number): ContrastFix {
  const original = normalizeHex(hex) ?? "#000000";
  const target = hexToOklch(original);
  const other = hexToOklch(against);
  const dir = target.l >= other.l ? 1 : -1;

  let current = target;
  let best = oklchToHex(current);
  let ratio = contrastRatio(best, against);

  for (let i = 0; i < 60 && ratio < floor; i++) {
    const next = { ...current, l: clamp(current.l + dir * 0.005, 0.02, 0.995) };
    if (next.l === current.l) break;
    current = next;
    best = oklchToHex(current);
    ratio = contrastRatio(best, against);
  }

  return {
    hex: best,
    ratio,
    changed: best !== original,
    reachable: ratio >= floor,
    from: original,
  };
}
