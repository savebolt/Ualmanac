/**
 * The token contract for the colour engine.
 *
 * A preset theme writes these 24 variables from a CSS file under
 * `lib/themes/*.css`. A generated theme writes the same 24 as inline custom
 * properties on <html>, which always win over the stylesheet.
 *
 * `--accent` must stay a plain colour: it is used in `color:`, `color-mix()`,
 * `border-color` and `outline`. Gradient belongs to `--accent-fill`, which only
 * ever lands in a `background`.
 */

export const TOKEN_NAMES = [
  "bg",
  "bg-elev",
  "panel",
  "panel-2",
  "panel-3",
  "border",
  "border-strong",
  "text",
  "text-strong",
  "muted",
  "faint",
  "accent",
  "accent-2",
  "accent-contrast",
  "success",
  "warn",
  "danger",
  "info",
  "purple",
  "shadow",
  "shadow-sm",
  "ring",
  "grain",
  "accent-fill",
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];

export type TokenGroup = "surface" | "line" | "text" | "accent" | "semantic" | "effect";

export type TokenMeta = {
  name: TokenName;
  group: TokenGroup;
  label: string;
  /** False for composite values (shadow, gradient) and the grain number. */
  color: boolean;
};

export const TOKENS: TokenMeta[] = [
  { name: "bg", group: "surface", label: "Canvas", color: true },
  { name: "bg-elev", group: "surface", label: "Canvas, recessed", color: true },
  { name: "panel", group: "surface", label: "Card", color: true },
  { name: "panel-2", group: "surface", label: "Card, raised", color: true },
  { name: "panel-3", group: "surface", label: "Card, pressed", color: true },
  { name: "border", group: "line", label: "Rule", color: true },
  { name: "border-strong", group: "line", label: "Rule, strong", color: true },
  { name: "text", group: "text", label: "Body text", color: true },
  { name: "text-strong", group: "text", label: "Heading", color: true },
  { name: "muted", group: "text", label: "Secondary text", color: true },
  { name: "faint", group: "text", label: "Metadata", color: true },
  { name: "accent", group: "accent", label: "Accent", color: true },
  { name: "accent-2", group: "accent", label: "Accent, second", color: true },
  { name: "accent-contrast", group: "accent", label: "Text on accent", color: true },
  { name: "success", group: "semantic", label: "Success", color: true },
  { name: "warn", group: "semantic", label: "Warning", color: true },
  { name: "danger", group: "semantic", label: "Danger", color: true },
  { name: "info", group: "semantic", label: "Info", color: true },
  { name: "purple", group: "semantic", label: "Purple", color: true },
  { name: "shadow", group: "effect", label: "Shadow", color: false },
  { name: "shadow-sm", group: "effect", label: "Shadow, small", color: false },
  { name: "ring", group: "effect", label: "Focus ring", color: true },
  { name: "grain", group: "effect", label: "Paper grain", color: false },
  { name: "accent-fill", group: "accent", label: "Accent fill", color: false },
];

export const TOKEN_GROUPS: Array<{ id: TokenGroup; label: string }> = [
  { id: "surface", label: "Surfaces" },
  { id: "line", label: "Rules" },
  { id: "text", label: "Text" },
  { id: "accent", label: "Accent" },
  { id: "semantic", label: "Status" },
  { id: "effect", label: "Effects" },
];

/** Tokens a colour picker may edit. Composite values are derived, not picked. */
export const COLOR_TOKENS: TokenName[] = TOKENS.filter((t) => t.color).map((t) => t.name);

export const TOKEN_META: Record<TokenName, TokenMeta> = Object.fromEntries(
  TOKENS.map((t) => [t.name, t]),
) as Record<TokenName, TokenMeta>;
