/**
 * The appearance layer: what sits *under* and *behind* the palette.
 *
 * A palette decides which colours the app uses; appearance decides how much of
 * the desktop shows through them, how much air the layout gets, and which
 * native window effect runs. Both are painted as inline custom properties on
 * <html>, palette first, appearance second, so a preset change can never leave
 * a stale alpha behind.
 *
 * Everything here is pure: no DOM, no clock, no randomness. The painting half
 * lives at the bottom and receives an `HTMLElement`, so `themecheck` can import
 * the module in node.
 */

import { normalizeHex } from "./color.ts";
import { COLOR_TOKENS, type TokenName } from "./tokens.ts";

/* ------------------------------------------------------------------ types */

/** Where the backdrop colour comes from: the theme's `--bg`, or the user. */
export type BackdropColorMode = "theme" | "custom";
export type ImageFit = "cover" | "contain" | "auto";
/** Nine anchors, stored as a key and mapped to a CSS `background-position`. */
export type ImageAnchor = "nw" | "n" | "ne" | "w" | "c" | "e" | "sw" | "s" | "se";
/** Drives the `--sp-*` scale. `comfortable` is today's spacing. */
export type Density = "compact" | "comfortable" | "spacious";
/** Light/dark. `theme` follows the active theme; `system` follows the OS. */
export type LookMode = "theme" | "light" | "dark" | "system";
/** Names accepted by the Rust `set_window_effect` command. */
export type WindowEffect = "none" | "mica" | "acrylic" | "tabbed" | "blur";

export const SURFACE_KEYS = ["sidebar", "topbar", "panel", "card", "modal"] as const;
export type SurfaceKey = (typeof SURFACE_KEYS)[number];

export type Surfaces = {
  /** 0..100 — 100 is fully opaque, today's look. */
  sidebar: number;
  topbar: number;
  panel: number;
  card: number;
  modal: number;
  /** 0..40 px — `backdrop-filter` behind translucent surfaces. */
  glassBlur: number;
};

export type BackdropSettings = {
  colorMode: BackdropColorMode;
  color: string;
  /** 0..100 — alpha of the backdrop colour layer. */
  opacity: number;
};

export type ImageSettings = {
  /** Mirrors whether the native side holds a file; never the image itself. */
  present: boolean;
  size: ImageFit;
  position: ImageAnchor;
  /** 0..40 px — blur of the wallpaper layer only. */
  blur: number;
  overlayColor: string;
  overlayOpacity: number;
};

export type AppearancePreset = {
  name: string;
  value: AppearanceValues;
};

/** Everything that can be applied without touching the palette. */
export type AppearanceValues = {
  backdrop: BackdropSettings;
  image: ImageSettings;
  surfaces: Surfaces;
  density: Density;
  /** 0..200 % — a scale on the skin's own radii. 100 changes nothing. */
  radius: number;
  windowEffect: WindowEffect;
  /** Light/dark. `theme` follows the active palette; `system` follows the OS. */
  mode: LookMode;
  /** Colour pins layered over the palette tokens, same shape as a custom theme. */
  overrides: Partial<Record<TokenName, string>>;
};

export type Appearance = AppearanceValues & {
  /** Saved combinations, stored inside appearance so export/import carries them. */
  presets: AppearancePreset[];
};

/* --------------------------------------------------------------- defaults */

export const ANCHORS: ImageAnchor[] = ["nw", "n", "ne", "w", "c", "e", "sw", "s", "se"];

export const ANCHOR_CSS: Record<ImageAnchor, string> = {
  nw: "left top",
  n: "center top",
  ne: "right top",
  w: "left center",
  c: "center",
  e: "right center",
  sw: "left bottom",
  s: "center bottom",
  se: "right bottom",
};

export const DENSITY_SCALE: Record<Density, number> = {
  compact: 0.82,
  comfortable: 1,
  spacious: 1.18,
};

/**
 * The default is the pre-appearance app: every surface opaque, no wallpaper,
 * no glass, comfortable spacing, no window effect. An old settings file that
 * has no `appearance` block loads into exactly this.
 */
export const DEFAULT_APPEARANCE: Appearance = {
  backdrop: { colorMode: "theme", color: "#1b1d20", opacity: 100 },
  image: {
    present: false,
    size: "cover",
    position: "c",
    blur: 0,
    overlayColor: "#000000",
    overlayOpacity: 0,
  },
  surfaces: { sidebar: 100, topbar: 100, panel: 100, card: 100, modal: 100, glassBlur: 0 },
  density: "comfortable",
  radius: 100,
  windowEffect: "none",
  mode: "theme",
  overrides: {},
  presets: [],
};

/**
 * Token → the surface slider that fades it. Text, accent and rules never fade.
 *
 * Only the four content tokens are mixed into a colour-mix value. Sidebar,
 * topbar and dialogs are not tokens: they are containers that read
 * `--bg-elev-solid` / `--panel-solid` together with `--a-sidebar`,
 * `--a-topbar` and `--a-modal` in their own CSS, so the same slider can fade
 * the rail and the header independently of the page behind them.
 */
export const SURFACE_TOKENS: Partial<Record<TokenName, SurfaceKey>> = {
  "bg-elev": "panel",
  panel: "panel",
  "panel-2": "card",
  "panel-3": "card",
};

/* ---------------------------------------------------------------- guards */

const DENSITIES: Density[] = ["compact", "comfortable", "spacious"];
const MODES: LookMode[] = ["theme", "light", "dark", "system"];
const FITS: ImageFit[] = ["cover", "contain", "auto"];
const EFFECTS: WindowEffect[] = ["none", "mica", "acrylic", "tabbed", "blur"];

export function isDensity(value: unknown): value is Density {
  return typeof value === "string" && (DENSITIES as string[]).includes(value);
}

export function isLookMode(value: unknown): value is LookMode {
  return typeof value === "string" && (MODES as string[]).includes(value);
}

export function isWindowEffect(value: unknown): value is WindowEffect {
  return typeof value === "string" && (EFFECTS as string[]).includes(value);
}

export function isImageAnchor(value: unknown): value is ImageAnchor {
  return typeof value === "string" && (ANCHORS as string[]).includes(value);
}

/* --------------------------------------------------------------- sanitize */

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};

const hex = (value: unknown, fallback: string): string =>
  (typeof value === "string" ? normalizeHex(value) : null) ?? fallback;

function cleanBackdrop(raw: unknown, fallback: BackdropSettings): BackdropSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<BackdropSettings>;
  return {
    colorMode: value.colorMode === "custom" ? "custom" : "theme",
    color: hex(value.color, fallback.color),
    opacity: clampInt(value.opacity, 0, 100, fallback.opacity),
  };
}

function cleanImage(raw: unknown, fallback: ImageSettings): ImageSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<ImageSettings>;
  return {
    present: Boolean(value.present),
    size: FITS.includes(value.size as ImageFit) ? (value.size as ImageFit) : fallback.size,
    position: isImageAnchor(value.position) ? value.position : fallback.position,
    blur: clampInt(value.blur, 0, 40, fallback.blur),
    overlayColor: hex(value.overlayColor, fallback.overlayColor),
    overlayOpacity: clampInt(value.overlayOpacity, 0, 100, fallback.overlayOpacity),
  };
}

function cleanSurfaces(raw: unknown, fallback: Surfaces): Surfaces {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<Surfaces>;
  return {
    sidebar: clampInt(value.sidebar, 0, 100, fallback.sidebar),
    topbar: clampInt(value.topbar, 0, 100, fallback.topbar),
    panel: clampInt(value.panel, 0, 100, fallback.panel),
    card: clampInt(value.card, 0, 100, fallback.card),
    modal: clampInt(value.modal, 0, 100, fallback.modal),
    glassBlur: clampInt(value.glassBlur, 0, 40, fallback.glassBlur),
  };
}

/** Same contract as `cleanOverrides` in custom.ts: known colour tokens only. */
function cleanOverrides(raw: unknown): Partial<Record<TokenName, string>> {
  if (!raw || typeof raw !== "object") return {};
  const out: Partial<Record<TokenName, string>> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!(COLOR_TOKENS as string[]).includes(key)) continue;
    const clean = typeof value === "string" ? normalizeHex(value) : null;
    if (clean) out[key as TokenName] = clean;
  }
  return out;
}

/**
 * A fallback of any shape, resolved against the app default. A partial preset
 * or a hand-edited file can be passed as the fallback, so every block is
 * sanitized before it is read: nothing here may dereference undefined.
 */
function baseValues(fallback: unknown): AppearanceValues {
  const value = (fallback && typeof fallback === "object" ? fallback : {}) as Partial<AppearanceValues>;
  return {
    backdrop: cleanBackdrop(value.backdrop, DEFAULT_APPEARANCE.backdrop),
    image: cleanImage(value.image, DEFAULT_APPEARANCE.image),
    surfaces: cleanSurfaces(value.surfaces, DEFAULT_APPEARANCE.surfaces),
    density: isDensity(value.density) ? value.density : DEFAULT_APPEARANCE.density,
    radius: clampInt(value.radius, 0, 200, DEFAULT_APPEARANCE.radius),
    windowEffect: isWindowEffect(value.windowEffect) ? value.windowEffect : DEFAULT_APPEARANCE.windowEffect,
    mode: isLookMode(value.mode) ? value.mode : DEFAULT_APPEARANCE.mode,
    overrides: cleanOverrides(value.overrides),
  };
}

function cleanValues(raw: unknown, fallback: AppearanceValues): AppearanceValues {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<AppearanceValues>;
  return {
    backdrop: cleanBackdrop(value.backdrop, fallback.backdrop),
    image: cleanImage(value.image, fallback.image),
    surfaces: cleanSurfaces(value.surfaces, fallback.surfaces),
    density: isDensity(value.density) ? value.density : fallback.density,
    radius: clampInt(value.radius, 0, 200, fallback.radius),
    windowEffect: isWindowEffect(value.windowEffect) ? value.windowEffect : fallback.windowEffect,
    mode: isLookMode(value.mode) ? value.mode : fallback.mode,
    overrides: cleanOverrides(value.overrides),
  };
}

/** Preset entries: named, sanitized, capped. Garbage in the list is dropped. */
function cleanPresets(raw: unknown, fallback: AppearanceValues): AppearancePreset[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is AppearancePreset => Boolean(p) && typeof p === "object")
    .map((p) => ({
      name: typeof p.name === "string" ? p.name.trim().slice(0, 40) : "",
      value: cleanValues(p.value, fallback),
    }))
    .filter((p) => p.name.length > 0)
    .slice(0, 24);
}

/**
 * Never throws. Unknown keys are dropped rather than carried into state, so a
 * hand-edited or imported file cannot smuggle a property the app never reads.
 * A missing, partial or garbage `raw` lands on `fallback`, and a partial
 * `fallback` itself lands on `DEFAULT_APPEARANCE` for the fields it lacks.
 */
export function sanitizeAppearance(raw: unknown, fallback: Appearance = DEFAULT_APPEARANCE): Appearance {
  // The fallback may be a partial preset, so normalise it before reading it.
  const base = baseValues(fallback);
  const fallbackPresets = cleanPresets((fallback as Partial<Appearance> | null)?.presets, base);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...base, presets: fallbackPresets };
  }
  const value = raw as Partial<Appearance>;
  const values = cleanValues(value, base);
  return { ...values, presets: cleanPresets(value.presets, base) };
}

/* -------------------------------------------------------------- resolve */

/**
 * Turns a stored theme choice + a look mode into the theme that actually paints.
 *
 * `custom` keeps its palette and only flips its mode; `ownDark` is that
 * palette's own mode, since it has no catalog entry to read. A preset switches
 * to a sibling of the same family (`everforest-dark` ↔ `everforest-light`) when
 * one exists, so "System" is a real choice rather than a label.
 */
export type LookTheme = { id: string; dark: boolean };

export function resolveLook(
  choice: string,
  mode: LookMode,
  prefersDark: boolean,
  catalog: LookTheme[],
  ownDark = true,
): { choice: string; dark: boolean; mode: "dark" | "light" } {
  const current = catalog.find((t) => t.id === choice);
  const themeDark = choice === "custom" ? ownDark : current?.dark ?? true;
  const dark = mode === "theme" ? themeDark : mode === "system" ? prefersDark : mode === "dark";
  if (mode === "theme" || choice === "custom" || themeDark === dark) {
    return { choice, dark, mode: dark ? "dark" : "light" };
  }
  const family = choice.replace(/-(dark|light)$/, "");
  const sibling = catalog.find(
    (t) => t.id.replace(/-(dark|light)$/, "") === family && t.dark === dark,
  );
  return {
    choice: sibling?.id ?? (dark ? "dark" : "light"),
    dark,
    mode: dark ? "dark" : "light",
  };
}

/* --------------------------------------------------------------- painting */

/** Which slider fades a token; 100 means "leave it alone". */
export function opacityFor(appearance: AppearanceValues, token: TokenName): number {
  const key = SURFACE_TOKENS[token];
  return key ? appearance.surfaces[key] : 100;
}

/** A token with `alpha` per cent left opaque, or the solid colour at 100. */
export function mixToken(solid: string, alpha: number): string {
  if (alpha >= 100) return solid;
  return `color-mix(in srgb, ${solid} ${Math.max(0, Math.round(alpha))}%, transparent)`;
}

/**
 * Per-surface alphas other files can consume. Always written, always a
 * percentage, so a consumer writes `color-mix(in srgb, <solid> var(--a-panel),
 * transparent)` with no arithmetic of its own.
 *
 * The rail, the header and dialogs are not token-faded: `--a-sidebar`,
 * `--a-topbar` and `--a-modal` are meant to be mixed against
 * `--bg-elev-solid` / `--panel-solid` in their own CSS.
 */
export function surfaceVars(appearance: AppearanceValues): Record<string, string> {
  const s = appearance.surfaces;
  return {
    "--a-sidebar": `${s.sidebar}%`,
    "--a-topbar": `${s.topbar}%`,
    "--a-panel": `${s.panel}%`,
    "--a-card": `${s.card}%`,
    "--a-modal": `${s.modal}%`,
    "--glass-blur": `${s.glassBlur}px`,
  };
}

/**
 * The `--bd-*` contract in app.css. `imageUrl` is the data URL from Rust, or
 * null when there is none (also in the browser preview).
 */
export function backdropVars(
  appearance: AppearanceValues,
  imageUrl: string | null,
): Record<string, string> {
  const { backdrop, image } = appearance;
  const hasImage = image.present && Boolean(imageUrl);
  const colour = backdrop.colorMode === "custom" ? backdrop.color : "var(--bg)";
  const overlay =
    image.overlayOpacity > 0 && hasImage
      ? `color-mix(in srgb, ${image.overlayColor} ${image.overlayOpacity}%, transparent)`
      : "transparent";
  return {
    "--bd-color":
      backdrop.colorMode === "custom" || backdrop.opacity < 100
        ? `color-mix(in srgb, ${colour} ${backdrop.opacity}%, transparent)`
        : colour,
    "--bd-image": hasImage && imageUrl ? `url("${imageUrl}")` : "none",
    "--bd-size": image.size,
    "--bd-pos": ANCHOR_CSS[image.position],
    "--bd-blur": `${image.blur}px`,
    "--bd-overlay": overlay,
  };
}

/** Rounded pixel scale for a set of base values (read from the live skin). */
export function scalePx(bases: Record<string, number>, factor: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, base] of Object.entries(bases)) {
    out[name] = `${Math.round(base * factor * 10) / 10}px`;
  }
  return out;
}

/** Every token the appearance layer may write an alpha into. */
export const FADED_TOKENS: TokenName[] = ["bg-elev", "panel", "panel-2", "panel-3"];

/** Base radii from app.css; a skin may replace them, so they are re-read live. */
export const RADIUS_TOKENS = ["--r-sm", "--r-md", "--r-lg", "--r-xl"] as const;

/** Base step sizes from app.css :root. Skins never replace the spacing scale. */
export const SPACING_BASE: Record<string, number> = {
  "--sp-1": 4,
  "--sp-2": 8,
  "--sp-3": 12,
  "--sp-4": 16,
  "--sp-5": 22,
  "--sp-6": 30,
  "--sp-7": 44,
};

/* ----------------------------------------------------------------- import */

export type ImportResult = { ok: true; appearance: Appearance } | { ok: false; error: string };

/** Top-level keys that make a JSON object an appearance block, not just "any object". */
export const APPEARANCE_KEYS = [
  "backdrop",
  "image",
  "surfaces",
  "density",
  "radius",
  "windowEffect",
  "mode",
  "overrides",
  "presets",
] as const;

/**
 * Import is sanitize plus a clear error, so the UI can say *why* nothing
 * happened instead of silently dropping the file.
 */
export function importAppearance(text: string, fallback: Appearance = DEFAULT_APPEARANCE): ImportResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: "The input is empty." };
  let raw: unknown;
  try {
    raw = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "That is not valid JSON." };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Expected a JSON object." };
  }
  const wrapped = (raw as { appearance?: unknown }).appearance;
  // Accept both the bare block and a settings-shaped `{ "appearance": … }`.
  const inside =
    wrapped && typeof wrapped === "object" && !Array.isArray(wrapped) ? wrapped : raw;
  const recognised = APPEARANCE_KEYS.some((key) => key in (inside as Record<string, unknown>));
  if (!recognised) return { ok: false, error: "No appearance settings found in this JSON." };
  const appearance = sanitizeAppearance(inside, fallback);
  return { ok: true, appearance };
}

/** Stable text for export; key order is fixed by the sanitizer. */
export function exportAppearance(appearance: Appearance): string {
  return JSON.stringify(sanitizeAppearance(appearance), null, 2);
}

/* ------------------------------------------------------------------ paint */

/** What the caller has to hand to `paintAppearance`. */
export type PaintInput = {
  appearance: AppearanceValues;
  /** Solid token values: the derived palette, or the preset's computed style. */
  solids: Partial<Record<TokenName, string>>;
  /** Data URL of the wallpaper, or null (none stored / browser preview). */
  imageUrl: string | null;
  /** The skin's own radii in px, read before any inline override. */
  radiusBases: Record<string, number>;
};

/**
 * Writes the appearance layer on top of whatever palette is already painted.
 *
 * Order matters: `applyTheme` runs first and owns `--bg`, `--panel*`, `--text`
 * and the rest. This only replaces the surface tokens with a colour-mix version
 * of the same colour, so text keeps sitting on the same hue at 100 % opacity.
 * At 100 % every value written here is byte-identical to the palette value.
 */
export function paintAppearance(root: HTMLElement, input: PaintInput): void {
  const { appearance, solids, imageUrl, radiusBases } = input;

  // Appearance pins win over the palette for the tokens they name, so the
  // alpha layer has to mix the pinned colour, not the palette one.
  const effective: Partial<Record<TokenName, string>> = { ...solids };
  for (const [name, value] of Object.entries(appearance.overrides)) {
    effective[name as TokenName] = value as string;
    root.style.setProperty(`--${name}`, value as string);
  }

  // Containers that fade themselves (rail, header, dialogs) read
  // `--bg-elev-solid` / `--panel-solid` plus one of the `--a-*` alphas. Both
  // tokens are in FADED_TOKENS, so the solids are stashed at every opacity,
  // including 100.
  const solidHex = (value: unknown): string | null =>
    typeof value === "string" ? normalizeHex(value) : null;

  for (const name of Object.keys(effective) as TokenName[]) {
    const solid = solidHex(effective[name]);
    // Anything that is not a 3- or 6-digit hex is left fully opaque: the theme
    // may legitimately use `rgb()`, `oklch()` or `var()` for a token.
    if (!solid) continue;
    if ((FADED_TOKENS as string[]).includes(name)) {
      root.style.setProperty(`--${name}-solid`, solid);
      root.style.setProperty(`--${name}`, mixToken(solid, opacityFor(appearance, name)));
    }
  }

  for (const [name, value] of Object.entries(backdropVars(appearance, imageUrl))) {
    root.style.setProperty(name, value);
  }
  for (const [name, value] of Object.entries(surfaceVars(appearance))) {
    root.style.setProperty(name, value);
  }

  const density = DENSITY_SCALE[appearance.density] ?? 1;
  for (const [name, base] of Object.entries(SPACING_BASE)) {
    root.style.setProperty(name, `${Math.round(base * density * 10) / 10}px`);
  }

  const radius = scalePx(radiusBases, appearance.radius / 100);
  for (const [name, value] of Object.entries(radius)) root.style.setProperty(name, value);

  root.dataset.backdrop = "on";
  // Not `dataset["glass-blur"]`: DOMStringMap keys may not contain a dash, and
  // assigning one throws a SyntaxError. The app.css rule keys on the attribute
  // spelling, so it is written directly.
  root.setAttribute("data-glass-blur", `${appearance.surfaces.glassBlur}`);
  root.dataset.density = appearance.density;
}

/**
 * Undo everything `paintAppearance` wrote. Called before `applyTheme`, which
 * repaints the colours, so removing every token name is safe and exact: there
 * is no per-appearance state to remember.
 */
export function clearAppearance(root: HTMLElement): void {
  for (const name of COLOR_TOKENS) {
    root.style.removeProperty(`--${name}`);
    root.style.removeProperty(`--${name}-solid`);
  }
  for (const name of [
    "--bd-color",
    "--bd-image",
    "--bd-size",
    "--bd-pos",
    "--bd-blur",
    "--bd-overlay",
    "--glass-blur",
    "--a-sidebar",
    "--a-topbar",
    "--a-panel",
    "--a-card",
    "--a-modal",
  ]) {
    root.style.removeProperty(name);
  }
  for (const name of Object.keys(SPACING_BASE)) root.style.removeProperty(name);
  for (const name of RADIUS_TOKENS) root.style.removeProperty(name);
  delete root.dataset.density;
  root.removeAttribute("data-glass-blur");
}
