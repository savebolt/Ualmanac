<script lang="ts">
  /**
   * Inline SVG icon set — dependency-free, Almanac visual theme.
   *
   * Colours are controlled via the `color` prop (or `currentColor` inheritance).
   * Themed variants: `accent`, `seafoam`, `botanical`, `muted`, `inverse`, `subtle`.
   * Default: `currentColor` inherits from the parent element.
   *
   * Colours defined per the Visual Design Language:
   *   --color-text-primary: #F2F0E8 (ivory on dark)
   *   --color-accent-primary: #007A9A (ocean teal)
   *   --color-seafoam: #50B0B0 (seafoam)
   *   --color-botanical: #008860 (botanical green)
   */

  type Variant = "default" | "accent" | "seafoam" | "botanical" | "muted" | "inverse" | "subtle";

  type IconName =
    | "dashboard"
    | "courses"
    | "grades"
    | "calendar"
    | "bell"
    | "settings"
    | "refresh"
    | "logout"
    | "search"
    | "external"
    | "check"
    | "alert"
    | "info"
    | "cloud"
    | "cloud-off"
    | "sync"
    | "chevron-right"
    | "chevron-down"
    | "arrow-left"
    | "arrow-right"
    | "clock"
    | "file"
    | "folder"
    | "link"
    | "book"
    | "chart"
    | "menu"
    | "close"
    | "palette"
    | "sparkles"
    | "inbox"
    | "user"
    | "assignment"
    | "quiz"
    | "forum"
    | "video"
    | "audio"
    | "pdf"
    | "archive"
    | "code"
    | "image"
    | "presentation"
    | "spreadsheet"
    | "check-circle"
    | "circle";

  let { name, size = 18, stroke = 1.75, color, variant = "default" as Variant, class: klass = "" }: {
    name: IconName;
    size?: number;
    stroke?: number;
    color?: string;
    variant?: Variant;
    class?: string;
  } = $props();

  /* ---------- colour resolution ---------- */
  let paint: string;
  if (color !== undefined) {
    paint = color;
  } else {
    switch (variant) {
      case "accent":
        paint = "var(--color-accent-primary, #007A9A)";
        break;
      case "seafoam":
        paint = "var(--color-seafoam, #50B0B0)";
        break;
      case "botanical":
        paint = "var(--color-botanical, #008860)";
        break;
      case "muted":
        paint = "var(--color-text-muted, #819EAA)";
        break;
      case "inverse":
        paint = "var(--color-text-inverse, #01143F)";
        break;
      case "subtle":
        paint = "var(--color-text-secondary, #B5C9CB)";
        break;
      default:
        paint = "currentColor";
    }
  }
</script>

<svg
  class="icon {klass}"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="{paint}"
  stroke-width={stroke}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <path d={paths[name]} />
</svg>

<style>
  .icon { flex: none; display: block; }
  svg { flex: none; display: block; }
</style>