#!/usr/bin/env node
// Checks the colour engine the same way statecheck checks page memory:
// a plain node script, no test runner, no dependency.
//
//   npm run themecheck
//
// It imports the TypeScript modules directly — node 24 strips the types — so
// the thing being tested is exactly what the app ships.

import { readFileSync } from "node:fs";
import { clampToGamut, hexToOklch, oklchToHex } from "../src/lib/theme/color.ts";
import { derivePalette } from "../src/lib/theme/derive.ts";
import { DEFAULT_CUSTOM, sanitizeCustom, seedFromTheme, withMode } from "../src/lib/theme/custom.ts";
import { THEMES } from "../src/lib/themes/index.ts";
import { COLOR_TOKENS, TOKEN_NAMES } from "../src/lib/theme/tokens.ts";
import {
  DEFAULT_APPEARANCE,
  FADED_TOKENS,
  SURFACE_TOKENS,
  backdropVars,
  clearAppearance,
  exportAppearance,
  importAppearance,
  mixToken,
  opacityFor,
  paintAppearance,
  resolveLook,
  sanitizeAppearance,
  scalePx,
  surfaceVars,
} from "../src/lib/theme/appearance.ts";

const problems = [];
let checks = 0;

function check(name, condition, detail = "") {
  checks++;
  if (!condition) problems.push(`${name}${detail ? ` — ${detail}` : ""}`);
}

const HEX = /^#[0-9a-f]{6}$/;

function assertPalette(label, palette) {
  for (const name of TOKEN_NAMES) {
    const value = palette.tokens[name];
    check(`${label}: ${name} present`, typeof value === "string" && value.length > 0);
    check(`${label}: ${name} finite`, !/NaN|undefined|null/.test(String(value)), String(value));
  }
  for (const name of COLOR_TOKENS) {
    // `ring` is deliberately rgba: it is a translucent halo, not a fill.
    const valid =
      name === "ring"
        ? /^rgba\(\d+, \d+, \d+, [0-9.]+\)$/.test(palette.tokens[name])
        : HEX.test(palette.tokens[name]);
    check(`${label}: ${name} is a colour`, valid, palette.tokens[name]);
  }
  check(`${label}: shadow`, palette.tokens.shadow.startsWith("0 "), palette.tokens.shadow);
  check(`${label}: shadow-sm`, palette.tokens["shadow-sm"].startsWith("0 "));
  const grain = Number(palette.tokens.grain);
  check(`${label}: grain numeric`, Number.isFinite(grain) && grain >= 0 && grain <= 1);
  check(
    `${label}: accent-fill`,
    HEX.test(palette.tokens["accent-fill"]) || palette.tokens["accent-fill"].startsWith("linear-gradient("),
  );
  check(`${label}: accent never gradient`, HEX.test(palette.tokens.accent));
  check(
    `${label}: gradient blur valid`,
    Number.isFinite(palette.gradient.blur) && palette.gradient.blur >= 0 && palette.gradient.blur <= 16,
  );
}

/* ------------------------------------------------------------- presets */

for (const theme of THEMES) {
  const seed = seedFromTheme(theme.id);
  const palette = derivePalette(seed);
  assertPalette(theme.id, palette);

  for (const c of palette.contrast) {
    check(`${theme.id}: ${c.pair} ≥ ${c.floor}`, c.pass, `${c.ratio}:1`);
  }
  check(
    `${theme.id}: no unreachable correction`,
    palette.corrections.every((c) => c.reachable),
    JSON.stringify(palette.corrections.filter((c) => !c.reachable)),
  );

  const again = derivePalette(seed);
  check(`${theme.id}: deterministic`, JSON.stringify(palette) === JSON.stringify(again));
}

/* --------------------------------------------------------------- ramps */

for (const theme of THEMES) {
  const seed = seedFromTheme(theme.id);
  const p = derivePalette(seed).tokens;
  const [elev, panel, p2, p3] = ["bg-elev", "panel", "panel-2", "panel-3"].map(
    (n) => hexToOklch(p[n]).l,
  );
  if (theme.dark) {
    check(`${theme.id}: elev < bg`, elev < hexToOklch(p.bg).l);
    check(`${theme.id}: panel-2 < panel-3`, p2 < p3);
  } else {
    check(`${theme.id}: elev < bg`, elev < hexToOklch(p.bg).l);
    check(`${theme.id}: panel-3 < panel-2`, p3 < p2);
  }
  check(`${theme.id}: panel differs from bg`, Math.abs(panel - hexToOklch(p.bg).l) > 0.005);
}

/* ------------------------------------------------------------ extremes */

const extremes = [
  ["canvas = ink", { ...DEFAULT_CUSTOM, canvas: "#808080", ink: "#808080" }],
  ["white on white", { ...DEFAULT_CUSTOM, mode: "light", canvas: "#ffffff", ink: "#ffffff" }],
  ["neon accent", { ...DEFAULT_CUSTOM, accent: "#00ff00", intensity: 100 }],
  [
    "five-stop gradient",
    {
      ...DEFAULT_CUSTOM,
      gradient: {
        enabled: true,
        angle: 270,
        stops: ["#2d353b", "#a7c080", "#83c092", "#dbbc7f", "#e67e80"],
      },
    },
  ],
];

for (const [label, seed] of extremes) {
  const safe = sanitizeCustom(seed);
  const palette = derivePalette(safe);
  assertPalette(label, palette);
}

const impossible = derivePalette(sanitizeCustom(extremes[0][1]));
check(
  "canvas = ink reports unreachable",
  impossible.corrections.some((c) => !c.reachable),
);

/* --------------------------------------------------- gradient controls */

const fullyFaded = derivePalette(
  sanitizeCustom({
    ...DEFAULT_CUSTOM,
    gradient: { enabled: true, angle: 135, stops: ["#000000", "#ffffff"], opacity: 0, blur: 0 },
  }),
);
check(
  "opacity 0 collapses the gradient to the accent",
  fullyFaded.tokens["accent-fill"] ===
    `linear-gradient(135deg, ${fullyFaded.tokens.accent}, ${fullyFaded.tokens.accent})`,
  fullyFaded.tokens["accent-fill"],
);

const blurred = derivePalette(
  sanitizeCustom({
    ...DEFAULT_CUSTOM,
    gradient: { enabled: true, angle: 90, stops: ["#000000", "#ffffff"], opacity: 100, blur: 12 },
  }),
);
check("blur is carried in the palette", blurred.gradient.blur === 12);
check("blur does not leak into tokens", blurred.tokens["accent-fill"].startsWith("linear-gradient("));

const halfFaded = derivePalette(
  sanitizeCustom({
    ...DEFAULT_CUSTOM,
    gradient: { enabled: true, angle: 0, stops: ["#000000", "#ffffff"], opacity: 50, blur: 4 },
  }),
);
check(
  "opacity 50 lands between stop and accent",
  halfFaded.tokens["accent-fill"] !== fullyFaded.tokens["accent-fill"] &&
    halfFaded.tokens["accent-fill"] !== blurred.tokens["accent-fill"],
);

/* -------------------------------------------------------------- random */

function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261030);
const hex = () =>
  "#" +
  Math.floor(rand() * 0xffffff)
    .toString(16)
    .padStart(6, "0");

for (let i = 0; i < 200; i++) {
  const seed = sanitizeCustom({
    mode: rand() > 0.5 ? "dark" : "light",
    canvas: hex(),
    accent: hex(),
    ink: hex(),
    shade: Math.round(rand() * 100),
    tint: Math.round(rand() * 100),
    intensity: Math.round(rand() * 100),
    gradient: { enabled: rand() > 0.5, angle: Math.round(rand() * 360), stops: [hex(), hex()] },
    overrides: {},
  });
  const palette = derivePalette(seed);
  assertPalette(`random ${i}`, palette);
  check(
    `random ${i}: deterministic`,
    JSON.stringify(palette) === JSON.stringify(derivePalette(seed)),
  );
}

/* -------------------------------------------------------------- gamut */

for (let i = 0; i < 120; i++) {
  const source = { l: rand(), c: rand() * 0.5, h: rand() * 360 };
  const value = oklchToHex(source);
  check(`gamut ${i}: valid hex`, HEX.test(value), value);

  // Test the algorithm, not 8-bit quantisation: the clamp itself must keep L
  // and H and only give up chroma.
  const safe = clampToGamut(source);
  check(`gamut ${i}: L preserved`, Math.abs(safe.l - source.l) < 1e-9);
  check(`gamut ${i}: H preserved`, source.c < 1e-4 || Math.abs(safe.h - source.h) < 1e-9);
  check(`gamut ${i}: C not increased`, safe.c <= source.c + 1e-9);
  check(`gamut ${i}: in gamut`, clampToGamut(safe).c === safe.c);
}

/* ------------------------------------------------------------ mode flip */

for (const theme of THEMES) {
  const base = seedFromTheme(theme.id);
  const other = base.mode === "dark" ? "light" : "dark";
  const flipped = withMode(base, other);
  const canvas = hexToOklch(flipped.canvas).l;
  const ink = hexToOklch(flipped.ink).l;
  check(`${theme.id}: flip changes mode`, flipped.mode === other);
  check(`${theme.id}: flipped canvas band`, other === "light" ? canvas > 0.9 : canvas < 0.36, String(canvas));
  check(`${theme.id}: flipped ink band`, other === "light" ? ink < 0.36 : ink > 0.76, String(ink));

  const back = withMode(flipped, base.mode);
  check(
    `${theme.id}: flip is stable`,
    Math.abs(hexToOklch(back.canvas).l - hexToOklch(base.canvas).l) < 0.01,
    `${hexToOklch(back.canvas).l} vs ${hexToOklch(base.canvas).l}`,
  );

  const flippedPalette = derivePalette(flipped);
  assertPalette(`${theme.id} flipped`, flippedPalette);
  check(
    `${theme.id} flipped: readable`,
    flippedPalette.contrast.every((c) => c.pass),
    JSON.stringify(flippedPalette.contrast.filter((c) => !c.pass)),
  );
}

/* ------------------------------------------------------------ sanitize */

const dirty = sanitizeCustom({
  mode: "nope",
  canvas: "javascript:alert(1)",
  accent: "#ABCDEF",
  ink: 42,
  shade: 500,
  tint: -20,
  intensity: "60",
  gradient: { enabled: true, angle: 999, stops: ["#fff", "bad"], opacity: 500, blur: -5 },
  overrides: { accent: "#123456", shadow: "red", nope: "#ffffff", text: "#zzzzzz" },
});
check("sanitize: mode fallback", dirty.mode === DEFAULT_CUSTOM.mode);
check("sanitize: canvas fallback", dirty.canvas === DEFAULT_CUSTOM.canvas);
check("sanitize: accent normalised", dirty.accent === "#abcdef");
check("sanitize: ink fallback", dirty.ink === DEFAULT_CUSTOM.ink);
check("sanitize: shade clamped", dirty.shade === 100);
check("sanitize: tint clamped", dirty.tint === 0);
check("sanitize: intensity coerced", dirty.intensity === 60);
check("sanitize: angle clamped", dirty.gradient.angle === 360);
check("sanitize: stops repaired", dirty.gradient.stops.length >= 2);
check("sanitize: opacity clamped", dirty.gradient.opacity === 100);
check("sanitize: blur clamped", dirty.gradient.blur === 0);
check("sanitize: override kept", dirty.overrides.accent === "#123456");
check("sanitize: non-colour override dropped", dirty.overrides.shadow === undefined);
check("sanitize: unknown override dropped", dirty.overrides.nope === undefined);
check("sanitize: invalid hex dropped", dirty.overrides.text === undefined);

/* ------------------------------------------------------------ appearance */

const defaultLook = sanitizeAppearance(DEFAULT_APPEARANCE);
check("appearance: default is opaque", defaultLook.surfaces.sidebar === 100);
check("appearance: default has no image", defaultLook.image.present === false);
check("appearance: default has no glass", defaultLook.surfaces.glassBlur === 0);
check("appearance: default density", defaultLook.density === "comfortable");
check("appearance: default radius is neutral", defaultLook.radius === 100);
check("appearance: default mode follows theme", defaultLook.mode === "theme");
check("appearance: default no pins", Object.keys(defaultLook.overrides).length === 0);

// An old settings file has no `appearance` key at all; it must load as today.
const legacy = sanitizeAppearance(undefined);
check("appearance: missing block matches default", JSON.stringify(legacy) === JSON.stringify(defaultLook));
check("appearance: null block matches default", JSON.stringify(sanitizeAppearance(null)) === JSON.stringify(defaultLook));

// Garbage of every shape lands on a valid value, never a thrown error.
const dirtyLook = sanitizeAppearance({
  backdrop: { colorMode: "nope", color: "red", opacity: 900 },
  image: { present: "yes", size: "stretch", position: "middle", blur: -3, overlayColor: "#fff", overlayOpacity: "50" },
  surfaces: { sidebar: 300, topbar: -5, panel: "60", card: null, modal: NaN, glassBlur: 999 },
  density: "cramped",
  radius: 500,
  windowEffect: "glass",
  mode: "sepia",
  overrides: { accent: "#ABCDEF", nope: "#123456", shadow: "0 0 1px red", text: "#zzzzzz" },
  presets: "not a list",
});
check("appearance: colour mode fallback", dirtyLook.backdrop.colorMode === "theme");
check("appearance: invalid colour fallback", dirtyLook.backdrop.color === DEFAULT_APPEARANCE.backdrop.color);
check("appearance: opacity clamped", dirtyLook.backdrop.opacity === 100);
check("appearance: present coerced", dirtyLook.image.present === true);
check("appearance: fit fallback", dirtyLook.image.size === DEFAULT_APPEARANCE.image.size);
check("appearance: anchor fallback", dirtyLook.image.position === DEFAULT_APPEARANCE.image.position);
check("appearance: negative blur clamped", dirtyLook.image.blur === 0);
check("appearance: shorthand hex expanded", dirtyLook.image.overlayColor === "#ffffff");
check("appearance: overlay opacity coerced", dirtyLook.image.overlayOpacity === 50);
check("appearance: surface clamped high", dirtyLook.surfaces.sidebar === 100);
check("appearance: surface clamped low", dirtyLook.surfaces.topbar === 0);
check("appearance: surface coerced", dirtyLook.surfaces.panel === 60);
check("appearance: NaN surface fallback", dirtyLook.surfaces.modal === DEFAULT_APPEARANCE.surfaces.modal);
check("appearance: glass clamped", dirtyLook.surfaces.glassBlur === 40);
check("appearance: density fallback", dirtyLook.density === "comfortable");
check("appearance: radius clamped", dirtyLook.radius === 200);
check("appearance: effect fallback", dirtyLook.windowEffect === "none");
check("appearance: mode fallback", dirtyLook.mode === "theme");
check("appearance: pin normalised", dirtyLook.overrides.accent === "#abcdef");
check("appearance: unknown pin dropped", dirtyLook.overrides.nope === undefined);
check("appearance: non-colour pin dropped", dirtyLook.overrides.shadow === undefined);
check("appearance: invalid pin dropped", dirtyLook.overrides.text === undefined);
check("appearance: bad presets becomes empty", Array.isArray(dirtyLook.presets) && dirtyLook.presets.length === 0);

// Unknown keys are dropped, not carried: a hand-edited file cannot smuggle
// a property the app never reads back into state.
const smuggled = sanitizeAppearance({ ...DEFAULT_APPEARANCE, backdoor: true });
check("appearance: unknown top-level key dropped", smuggled.backdoor === undefined);

// Export → import round-trips exactly, and survives being wrapped in a
// settings-shaped object.
const shaped = sanitizeAppearance({
  ...DEFAULT_APPEARANCE,
  backdrop: { colorMode: "custom", color: "#101418", opacity: 60 },
  surfaces: { sidebar: 70, topbar: 60, panel: 40, card: 30, modal: 80, glassBlur: 12 },
  density: "spacious",
  radius: 140,
  mode: "light",
  presets: [{ name: "Night", value: { ...DEFAULT_APPEARANCE, mode: "dark", radius: 0 } }],
});
const roundTrip = importAppearance(exportAppearance(shaped), DEFAULT_APPEARANCE);
check("appearance: export imports", roundTrip.ok === true);
check(
  "appearance: export is stable",
  roundTrip.ok && JSON.stringify(roundTrip.appearance) === JSON.stringify(shaped),
  roundTrip.ok ? "" : roundTrip.error,
);
const wrapped = importAppearance(JSON.stringify({ appearance: shaped }), DEFAULT_APPEARANCE);
check("appearance: settings-shaped import", wrapped.ok && JSON.stringify(wrapped.appearance) === JSON.stringify(shaped));

const badJson = importAppearance("{ not json", DEFAULT_APPEARANCE);
check("appearance: broken JSON rejected", badJson.ok === false && /JSON/.test(badJson.error));
const notObject = importAppearance("[1, 2, 3]", DEFAULT_APPEARANCE);
check("appearance: array rejected", notObject.ok === false);
const blank = importAppearance("   ", DEFAULT_APPEARANCE);
check("appearance: empty input rejected", blank.ok === false);

// Preset list: bad entries dropped, names trimmed, the list capped.
const many = sanitizeAppearance({
  ...DEFAULT_APPEARANCE,
  presets: Array.from({ length: 40 }, (_, i) => ({ name: `p${i}`, value: DEFAULT_APPEARANCE })),
});
check("appearance: preset list capped", many.presets.length === 24);
const unnamed = sanitizeAppearance({
  ...DEFAULT_APPEARANCE,
  presets: [{ name: "   ", value: DEFAULT_APPEARANCE }, { value: DEFAULT_APPEARANCE }, "junk"],
});
check("appearance: unnamed presets dropped", unnamed.presets.length === 0);

/* --------------------------------------------------------- apply order */

// The alpha is written into the surface tokens only. Text, icons, accents and
// the strong border must stay exactly as the palette painted them.
const faded = sanitizeAppearance({
  ...DEFAULT_APPEARANCE,
  surfaces: { sidebar: 50, topbar: 50, panel: 40, card: 30, modal: 20, glassBlur: 0 },
});
for (const [token, key] of Object.entries(SURFACE_TOKENS)) {
  check(`appearance: ${token} maps to ${key}`, typeof key === "string");
  check(`appearance: ${token} reads its slider`, opacityFor(faded, token) === faded.surfaces[key]);
}
check("appearance: unlisted token stays opaque", opacityFor(faded, "text") === 100);
check("appearance: accent stays opaque", opacityFor(faded, "accent") === 100);
check("appearance: border-strong stays opaque", opacityFor(faded, "border-strong") === 100);
check("appearance: card fades panel-3 too", opacityFor(faded, "panel-3") === 30);

check("appearance: 100% is the solid colour", mixToken("#123456", 100) === "#123456");
check(
  "appearance: partial uses color-mix",
  mixToken("#123456", 40) === "color-mix(in srgb, #123456 40%, transparent)",
);
check("appearance: zero is fully transparent", mixToken("#123456", 0) === "color-mix(in srgb, #123456 0%, transparent)");

// Every surface exposes an alpha variable, so a consumer never divides.
const vars = surfaceVars(faded);
for (const key of ["--a-sidebar", "--a-topbar", "--a-panel", "--a-card", "--a-modal"]) {
  // A percentage, so a consumer needs no calc() of its own.
  check(`appearance: ${key} written`, /^\d+%$/.test(String(vars[key])), String(vars[key]));
}
check("appearance: glass blur in px", vars["--glass-blur"] === "0px");

const defaultVars = backdropVars(sanitizeAppearance(DEFAULT_APPEARANCE), null);
check("appearance: backdrop follows --bg", defaultVars["--bd-color"] === "var(--bg)");
check("appearance: no image means none", defaultVars["--bd-image"] === "none");
check("appearance: no overlay when unset", defaultVars["--bd-overlay"] === "transparent");
const withImage = backdropVars(
  sanitizeAppearance({
    ...DEFAULT_APPEARANCE,
    image: { present: true, size: "contain", position: "ne", blur: 8, overlayColor: "#000000", overlayOpacity: 50 },
  }),
  "data:image/png;base64,AAAA",
);
check("appearance: image url quoted", withImage["--bd-image"] === 'url("data:image/png;base64,AAAA")');
check("appearance: anchor mapped", withImage["--bd-pos"] === "right top");
check("appearance: fit carried", withImage["--bd-size"] === "contain");
check("appearance: image blur in px", withImage["--bd-blur"] === "8px");
check("appearance: overlay mixed", withImage["--bd-overlay"].startsWith("color-mix(in srgb,"));
// A present flag with no file (deleted outside the app) must not paint a url.
const missingImage = backdropVars(
  sanitizeAppearance({ ...DEFAULT_APPEARANCE, image: { ...DEFAULT_APPEARANCE.image, present: true } }),
  null,
);
check("appearance: missing file paints none", missingImage["--bd-image"] === "none");

// Radius scaling: 100% is identity, and the rounding never produces junk.
const bases = { "--r-sm": 2, "--r-md": 3, "--r-lg": 4, "--r-xl": 6 };
const identity = scalePx(bases, 1);
check("appearance: radius identity", JSON.stringify(identity) === JSON.stringify({ "--r-sm": "2px", "--r-md": "3px", "--r-lg": "4px", "--r-xl": "6px" }));
const squared = scalePx(bases, 0);
check("appearance: radius 0 squares", Object.values(squared).every((v) => v === "0px"));
const doubled = scalePx(bases, 2);
check("appearance: radius 200 doubles", doubled["--r-lg"] === "8px");

/* --------------------------------------------------------- look resolve */

const catalog = [
  { id: "everforest-dark", dark: true },
  { id: "everforest-light", dark: false },
  { id: "nord", dark: true },
  { id: "light", dark: false },
  { id: "dark", dark: true },
];
check("look: theme follows the palette", resolveLook("nord", "theme", false, catalog).choice === "nord");
check("look: theme keeps a light palette light", resolveLook("light", "theme", true, catalog).dark === false);
check("look: dark pins dark", resolveLook("everforest-light", "dark", false, catalog).choice === "everforest-dark");
check("look: light pins light", resolveLook("nord", "light", true, catalog).choice === "light");
check("look: system follows the OS", resolveLook("nord", "system", false, catalog).dark === false);
check("look: system on a sibling", resolveLook("everforest-dark", "system", false, catalog).choice === "everforest-light");
check("look: system round-trip", resolveLook("everforest-light", "system", true, catalog).choice === "everforest-dark");
// A palette with no sibling falls back to the neutral theme of that mode.
check("look: no sibling falls back", resolveLook("nord", "light", true, catalog).choice === "light");
// Custom keeps the palette and only flips direction; it never swaps ids.
const customLight = resolveLook("custom", "light", true, catalog, false);
check("look: custom keeps its id", customLight.choice === "custom");
check("look: custom light flips", customLight.dark === false && customLight.mode === "light");
const customOwn = resolveLook("custom", "theme", false, catalog, true);
check("look: custom theme uses its own mode", customOwn.dark === true);
check("look: custom system follows OS", resolveLook("custom", "system", false, catalog, true).dark === false);

/* ------------------------------------------------------- paint: defaults */

// A tiny stand-in for <html>: the functions only need style + dataset.
function fakeRoot() {
  const props = new Map();
  // `setAttribute`/`removeAttribute` are needed because a real DOMStringMap
  // rejects dashed keys (`dataset["glass-blur"]` throws), so the glass marker is
  // written as an attribute. The fake has to expose the same surface.
  const attributes = new Map();
  // A plain object would accept `dataset["glass-blur"]`, but a real DOMStringMap
  // raises for a dashed key. That difference let the original bug (theme.init()
  // aborting on the assignment) pass this suite, so the fake enforces the same
  // rule: set/delete of a dashed key throws, exactly like a browser.
  const dataset = new Proxy(
    {},
    {
      set(target, key, value) {
        if (typeof key === "string" && key.includes("-")) {
          throw new SyntaxError(`'${key}' is not a valid property name`);
        }
        target[key] = value;
        return true;
      },
      deleteProperty(target, key) {
        if (typeof key === "string" && key.includes("-")) {
          throw new SyntaxError(`'${key}' is not a valid property name`);
        }
        delete target[key];
        return true;
      },
    },
  );
  return {
    props,
    attributes,
    dataset,
    style: {
      setProperty(name, value) {
        props.set(name, String(value));
      },
      removeProperty(name) {
        props.delete(name);
      },
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
  };
}

const solids = derivePalette(seedFromTheme("everforest-dark")).tokens;
const baseRadius = { "--r-sm": 2, "--r-md": 3, "--r-lg": 4, "--r-xl": 6 };

const plain = fakeRoot();
paintAppearance(plain, {
  appearance: sanitizeAppearance(DEFAULT_APPEARANCE),
  solids,
  imageUrl: null,
  radiusBases: baseRadius,
});
check("paint: backdrop marker set", plain.dataset.backdrop === "on");
check("paint: density attribute set", plain.dataset.density === "comfortable");
for (const token of FADED_TOKENS) {
  check(`paint: ${token} equals the palette at 100%`, plain.props.get(`--${token}`) === solids[token]);
  check(`paint: ${token}-solid kept`, plain.props.get(`--${token}-solid`) === solids[token]);
}
check("paint: default spacing is app.css spacing", plain.props.get("--sp-1") === "4px" && plain.props.get("--sp-7") === "44px");
check("paint: default radius unchanged", plain.props.get("--r-lg") === "4px");
check("paint: default glass off", plain.props.get("--glass-blur") === "0px");
// The attribute is what app.css keys on to drop `backdrop-filter` entirely.
// `blur(0px)` looks like a no-op but still forces an offscreen pass per card,
// which was the largest frame cost on the phone. A wrong value here silently
// brings the cost back, so it is asserted.
check("paint: glass marker says zero", plain.attributes.get("data-glass-blur") === "0");
check("paint: no image painted", plain.props.get("--bd-image") === "none");

// Appearance never writes text, icon or accent: those are the palette's job.
for (const name of ["text", "text-strong", "accent", "accent-contrast", "danger", "border-strong"]) {
  check(`paint: ${name} untouched`, plain.props.get(`--${name}`) === undefined);
}

/* ------------------------------------------------------ paint: overrides */

const translucent = fakeRoot();
paintAppearance(translucent, {
  appearance: sanitizeAppearance({
    ...DEFAULT_APPEARANCE,
    surfaces: { sidebar: 50, topbar: 50, panel: 40, card: 20, modal: 0, glassBlur: 16 },
    density: "compact",
    radius: 0,
  }),
  solids,
  imageUrl: null,
  radiusBases: baseRadius,
});
for (const token of FADED_TOKENS) {
  const expected = mixToken(solids[token], opacityFor({ surfaces: { sidebar: 50, topbar: 50, panel: 40, card: 20, modal: 0, glassBlur: 16 } }, token));
  check(`paint: ${token} uses the slider`, translucent.props.get(`--${token}`) === expected);
  check(`paint: ${token}-solid stays solid`, translucent.props.get(`--${token}-solid`) === solids[token]);
}
check("paint: compact shrinks spacing", translucent.props.get("--sp-4") === "13.1px");
check("paint: radius 0 squares all", ["--r-sm", "--r-md", "--r-lg", "--r-xl"].every((n) => translucent.props.get(n) === "0px"));
check("paint: glass blur applied", translucent.props.get("--glass-blur") === "16px");
// The marker must follow the slider, or a non-zero blur would be dropped by the
// app.css rule that exists to skip the zero case.
check("paint: glass marker follows the slider", translucent.attributes.get("data-glass-blur") === "16");
check("paint: density attribute tracks", translucent.dataset.density === "compact");

// A pin wins over the palette, and the alpha layer mixes the pinned colour.
const pinned = fakeRoot();
paintAppearance(pinned, {
  appearance: sanitizeAppearance({
    ...DEFAULT_APPEARANCE,
    surfaces: { ...DEFAULT_APPEARANCE.surfaces, panel: 50 },
    overrides: { panel: "#ff0000" },
  }),
  solids,
  imageUrl: null,
  radiusBases: baseRadius,
});
check("paint: pin overrides the token", pinned.props.get("--panel-solid") === "#ff0000");
check("paint: pin is mixed, not dropped", pinned.props.get("--panel") === "color-mix(in srgb, #ff0000 50%, transparent)");

/* ------------------------------------------------------- paint: teardown */

const recycled = fakeRoot();
paintAppearance(recycled, {
  appearance: sanitizeAppearance({
    ...DEFAULT_APPEARANCE,
    surfaces: { ...DEFAULT_APPEARANCE.surfaces, panel: 40 },
    density: "spacious",
    radius: 150,
    overrides: { accent: "#123456" },
  }),
  solids,
  imageUrl: "data:image/png;base64,AAAA",
  radiusBases: baseRadius,
});
clearAppearance(recycled);
for (const name of COLOR_TOKENS) {
  check(`clear: ${name} removed`, recycled.props.get(`--${name}`) === undefined);
  check(`clear: ${name}-solid removed`, recycled.props.get(`--${name}-solid`) === undefined);
}
for (const name of ["--bd-color", "--bd-image", "--bd-size", "--bd-pos", "--bd-blur", "--bd-overlay", "--glass-blur", "--a-sidebar", "--a-topbar", "--a-panel", "--a-card", "--a-modal", "--sp-1", "--sp-7", "--r-sm", "--r-xl"]) {
  check(`clear: ${name} removed`, recycled.props.get(name) === undefined);
}
check("clear: density attribute dropped", recycled.dataset.density === undefined);
// A stale marker would keep blur disabled after the user turns it back on, so
// it has to leave with the rest of the appearance.
check("clear: glass marker dropped", recycled.attributes.get("data-glass-blur") === undefined);
// Guards the bug this check was born from: `dataset["glass-blur"]` throws a
// SyntaxError in a real DOMStringMap, which aborted theme.init() and left the
// app on its boot spinner. A Node object accepts the key silently, so the fake
// root has to reject it the way the browser does.
let dashRejected = false;
try {
  const probe = fakeRoot();
  probe.dataset["glass-blur"] = "0";
  dashRejected = !("glass-blur" in probe.dataset);
} catch {
  dashRejected = true;
}
check("fake root rejects dashed dataset keys like a browser", dashRejected);

// Repainting after a clear is identical to painting on a fresh root: this is
// what keeps a preset swap from leaving a stale alpha behind.
const fresh = fakeRoot();
paintAppearance(fresh, {
  appearance: sanitizeAppearance({ ...DEFAULT_APPEARANCE, surfaces: { ...DEFAULT_APPEARANCE.surfaces, panel: 30 } }),
  solids,
  imageUrl: null,
  radiusBases: baseRadius,
});
const again = fakeRoot();
paintAppearance(again, {
  appearance: sanitizeAppearance({ ...DEFAULT_APPEARANCE, surfaces: { ...DEFAULT_APPEARANCE.surfaces, panel: 90 }, density: "spacious" }),
  solids,
  imageUrl: "data:image/png;base64,AAAA",
  radiusBases: baseRadius,
});
clearAppearance(again);
paintAppearance(again, {
  appearance: sanitizeAppearance({ ...DEFAULT_APPEARANCE, surfaces: { ...DEFAULT_APPEARANCE.surfaces, panel: 30 } }),
  solids,
  imageUrl: null,
  radiusBases: baseRadius,
});
check(
  "paint: clear then repaint matches a fresh root",
  JSON.stringify([...again.props.entries()].sort()) === JSON.stringify([...fresh.props.entries()].sort()),
);
/* ------------------------------------------------ window chrome (no TS) */

// The window is frameless and natively transparent, and the strip that replaces
// the OS titlebar is styled by hand. None of that is reachable from a TS import,
// so the files are read as text: the appearance can be perfectly configured and
// still be invisible if the OS bar comes back or the strip doubles in height.

const css = readFileSync(new URL("../src/app.css", import.meta.url), "utf8");
const shellHtml = readFileSync(new URL("../src/app.html", import.meta.url), "utf8");
const titlebar = readFileSync(new URL("../src/lib/components/Titlebar.svelte", import.meta.url), "utf8");
const layout = readFileSync(new URL("../src/routes/+layout.svelte", import.meta.url), "utf8");
const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));

const win = conf?.app?.windows?.[0] ?? {};
check("chrome: the window is transparent", win.transparent === true);
check("chrome: the window is frameless", win.decorations === false);
check("chrome: the window keeps its shadow", win.shadow === true);
// macOS refuses to composite a transparent window without this flag.
check("chrome: macOS transparency flag", conf?.app?.macOSPrivateApi === true);

const stripHeight = Number(/--titlebar-h:\s*(\d+)px/.exec(css)?.[1]);
check("chrome: titlebar height declared", Number.isFinite(stripHeight), String(stripHeight));
// Thinner than the 36px it replaced; a taller strip pushes the topbar down and
// looks like a second OS bar.
check("chrome: titlebar stays a thin strip", stripHeight > 0 && stripHeight <= 32, `${stripHeight}px`);
check("chrome: strip reads the same variable", /height:\s*var\(--titlebar-h\)/.test(titlebar));
// The shell must reserve the strip's height, or the first row slides under it.
check("chrome: shell reserves the strip", /--chrome-h:\s*var\(--titlebar-h\)/.test(layout));

const tintBase = Number(
  /--titlebar-tint:\s*color-mix\(in srgb,\s*var\(--accent\)\s*(\d+)%/.exec(css)?.[1],
);
check("chrome: tint mixes the accent into the raised surface", Number.isFinite(tintBase), `${tintBase}%`);

// `light-dark()` lets one declaration hold both weights, so the strip is a
// visible step on light themes without glowing on dark ones.
const lightDarkBlock = css.slice(css.indexOf("@supports (color: light-dark"));
check("chrome: light-dark is feature detected", lightDarkBlock.length > 0);
const weights = [...lightDarkBlock.matchAll(/var\(--accent\)\s*(\d+)%/g)].map((m) => Number(m[1]));
check("chrome: tint has a weight per direction", weights.length === 2, weights.join("/"));
check("chrome: dark tint is the heavier weight", weights[0] < weights[1], weights.join("/"));
check("chrome: both weights stay subtle", weights.every((n) => n > 0 && n <= 20), weights.join("/"));
// The plain mix is the fallback for engines without light-dark(); it has to sit
// between the two weights, or the strip jumps when the feature is missing.
check(
  "chrome: fallback sits between the weights",
  tintBase >= weights[0] && tintBase <= weights[1],
  `${tintBase}% of ${weights.join("-")}%`,
);
check("chrome: strip paints the tint at the topbar alpha", /var\(--titlebar-tint\)\s*var\(--a-topbar\)/.test(titlebar));

// Every alpha starts opaque, so a fresh install is the plain app.
const alphaDefaults = [...css.matchAll(/--a-([a-z-]+):\s*(\S+);/g)].map(([, name, value]) => [name, value]);
check("chrome: five alpha variables declared", alphaDefaults.length === 5, alphaDefaults.map(([n]) => n).join(","));
check(
  "chrome: alpha defaults are opaque",
  alphaDefaults.every(([, value]) => value === "100%"),
  alphaDefaults.map(([n, v]) => `${n}=${v}`).join(" "),
);

// The desktop may only show through after the appearance has been painted.
check("chrome: pre-paint background in app.html", /background:\s*#2d353b/i.test(shellHtml));
check("chrome: backdrop makes the root transparent", /html\[data-backdrop\][\s\S]{0,120}?background:\s*transparent/.test(css));

/* --------------------------------------------------------------- result */

if (problems.length) {
  console.error(`themecheck: ${problems.length} problem(s) of ${checks} checks`);
  for (const problem of problems.slice(0, 40)) console.error(`  - ${problem}`);
  if (problems.length > 40) console.error(`  … ${problems.length - 40} more`);
  process.exit(1);
}

console.log(
  `themecheck: ${THEMES.length} presets, 200 random seeds, 120 gamut samples, appearance layer, ${checks} checks, 0 problems`,
);

