/**
 * Skin registry — the *shape* axis, independent of colour.
 *
 * Themes (`lib/themes/*.css`) only set colour variables. Skins set the
 * structural ones: font family, corner radius, border weight, shadow, motion
 * and page width. The two combine: 5 themes × 4 skins.
 *
 * `modern` is the base spec in `app.css` (`:root`), so it needs no CSS file —
 * selecting it simply means "no skin overrides are active". The other three
 * live in `lib/skins/*.css` and are imported (with `overrides.css`) from the
 * root layout.
 */

export type SkinId = "modern" | "terminal" | "print" | "card" | "journal";

export type SkinMeta = {
  id: SkinId;
  name: string;
  /** One line, shown under the name in Settings. */
  hint: string;
  /** Preview glyphs: [family, corner radius in px, border width in px]. */
  sample: { family: "ui" | "mono" | "serif"; radius: number; border: number };
};

export const SKINS: SkinMeta[] = [
  {
    id: "modern",
    name: "Modern",
    hint: "The original: sans, soft corners, quiet shadows.",
    sample: { family: "ui", radius: 3, border: 1 },
  },
  {
    id: "terminal",
    name: "Terminal",
    hint: "Monospace, square, no motion. Rows read like a console.",
    sample: { family: "mono", radius: 0, border: 1 },
  },
  {
    id: "print",
    name: "Print",
    hint: "Serif, hairlines, small caps. Reads like a course report.",
    sample: { family: "serif", radius: 0, border: 1 },
  },
  {
    id: "card",
    name: "Card",
    hint: "Heavy borders, hard offset shadow, filing-card labels.",
    sample: { family: "ui", radius: 0, border: 2 },
  },
  {
    id: "journal",
    name: "Journal",
    hint: "Serif headings, humanist body, thin ink rules, weathered paper.",
    sample: { family: "serif", radius: 5, border: 1 },
  },
];

export const DEFAULT_SKIN: SkinId = "modern";

export function isSkinId(value: unknown): value is SkinId {
  return typeof value === "string" && SKINS.some((s) => s.id === value);
}

export function skinMeta(id: SkinId): SkinMeta {
  return SKINS.find((s) => s.id === id) ?? SKINS[0];
}