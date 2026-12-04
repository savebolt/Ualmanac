/**
 * Persisted user settings (theme, auto-refresh, tray).
 *
 * Persistence goes through the Tauri backend so it survives restarts and lives
 * next to the session token. On the web preview (no Tauri) it degrades to
 * localStorage so `vite dev` in a browser still works.
 */

import { DEFAULT_THEME, THEMES, isThemeId, type ThemeId } from "$lib/themes";
import { DEFAULT_SKIN, isSkinId, type SkinId } from "$lib/skins";
import {
  DEFAULT_CUSTOM,
  sanitizeCustom,
  seedFromTheme,
  type CustomTheme,
} from "$lib/theme/custom";
import { applyPalette, clearPalette, derivePalette } from "$lib/theme/derive";
import {
  DEFAULT_APPEARANCE,
  FADED_TOKENS,
  RADIUS_TOKENS,
  clearAppearance,
  paintAppearance,
  resolveLook,
  sanitizeAppearance,
  type Appearance,
} from "$lib/theme/appearance";
import type { TokenName } from "$lib/theme/tokens";

/** A preset id, or the generated theme. */
export type ThemeChoice = ThemeId | "custom";

/** Modifier used by the back/forward shortcuts; `off` disables them. */
export type NavHotkeys = "alt" | "ctrl" | "off";

/** Reminder tiers understood by the Rust scheduler. */
export type NotifyTier =
  | "week"
  | "day3"
  | "day1"
  | "h12"
  | "h6"
  | "h3"
  | "h1"
  | "m30"
  | "m15"
  | "m5";

export type NotifyEvents = {
  newDeadline: boolean;
  changedDeadline: boolean;
  moodleNotification: boolean;
  sessionExpired: boolean;
  syncFailed: boolean;
};

/** How the phone should interrupt: heads-up, sound only, or silence. */
export type NotifyDelivery = "popup" | "sound" | "silent";

export type NotifySettings = {
  enabled: boolean;
  tiers: NotifyTier[];
  /** Local `HH:MM` for the week/day digest. */
  digestAt: string;
  quietStart: string;
  quietEnd: string;
  events: NotifyEvents;
  /** Android notification channel: pop-up, sound, or silent. */
  delivery: NotifyDelivery;
  /** Keep the next deadline in the shade as an ongoing notification. */
  pinned: boolean;
  /** Closing the window keeps the app in the tray so reminders keep running. */
  keepInTray: boolean;
  /** Start with Windows; reminders work even if the window is never opened. */
  autostart: boolean;
};

export const NOTIFY_TIER_ORDER: NotifyTier[] = [
  "week",
  "day3",
  "day1",
  "h12",
  "h6",
  "h3",
  "h1",
  "m30",
  "m15",
  "m5",
];

export const NOTIFY_TIER_LABELS: Record<NotifyTier, string> = {
  week: "1 week before",
  day3: "3 days before",
  day1: "1 day before",
  h12: "12 hours before",
  h6: "6 hours before",
  h3: "3 hours before",
  h1: "1 hour before",
  m30: "30 minutes before",
  m15: "15 minutes before",
  m5: "5 minutes before",
};

export const DEFAULT_NOTIFY: NotifySettings = {
  enabled: true,
  tiers: ["week", "day1", "h3", "h1", "m15"],
  digestAt: "08:00",
  quietStart: "21:00",
  quietEnd: "07:00",
  events: {
    newDeadline: true,
    changedDeadline: true,
    moodleNotification: true,
    sessionExpired: true,
    syncFailed: false,
  },
  delivery: "sound",
  pinned: false,
  keepInTray: true,
  autostart: true,
};

export type Settings = {
  theme: ThemeChoice;
  /** Generated palette, kept even while a preset is active. */
  custom: CustomTheme;
  /** Structural look: fonts, radius, borders, motion. Orthogonal to `theme`. */
  skin: SkinId;
  /** Backdrop, surface transparency, density, window effect. Orthogonal to both. */
  appearance: Appearance;
  autoRefresh: boolean;
  /** Minutes between background refreshes. */
  refreshMinutes: number;
  reduceMotion: boolean;
  /** Include long-past deadlines in the calendar and dashboard. */
  showPastDeadlines: boolean;
  /** Alt+←/→, Ctrl+←/→, or no shortcut at all. */
  navHotkeys: NavHotkeys;
  /** Reopen the last page, scrolled where it was left, on the next launch. */
  rememberNav: boolean;
  /** Desktop reminders, tray behaviour and autostart. */
  notify: NotifySettings;
};

const DEFAULTS: Settings = {
  theme: DEFAULT_THEME,
  custom: seedFromTheme(DEFAULT_THEME),
  skin: DEFAULT_SKIN,
  appearance: sanitizeAppearance(DEFAULT_APPEARANCE),
  autoRefresh: true,
  refreshMinutes: 15,
  reduceMotion: false,
  showPastDeadlines: false,
  navHotkeys: "alt",
  rememberNav: true,
  notify: { ...DEFAULT_NOTIFY, events: { ...DEFAULT_NOTIFY.events } },
};

export function isNavHotkeys(value: unknown): value is NavHotkeys {
  return value === "alt" || value === "ctrl" || value === "off";
}

export function isNotifyTier(value: unknown): value is NotifyTier {
  return typeof value === "string" && (NOTIFY_TIER_ORDER as string[]).includes(value);
}

export function isNotifyDelivery(value: unknown): value is NotifyDelivery {
  return value === "popup" || value === "sound" || value === "silent";
}

function isClock(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * Keeps the nested notification block valid when a settings file predates it,
 * comes from another build, or was edited by hand.
 */
export function sanitizeNotify(raw: unknown): NotifySettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<NotifySettings>;
  const events = (value.events && typeof value.events === "object"
    ? value.events
    : {}) as Partial<NotifyEvents>;
  const tiers = Array.isArray(value.tiers)
    ? NOTIFY_TIER_ORDER.filter((tier) => value.tiers!.includes(tier))
    : DEFAULT_NOTIFY.tiers;
  return {
    enabled: value.enabled === undefined ? DEFAULT_NOTIFY.enabled : Boolean(value.enabled),
    tiers,
    digestAt: isClock(value.digestAt) ? value.digestAt : DEFAULT_NOTIFY.digestAt,
    quietStart: isClock(value.quietStart) ? value.quietStart : DEFAULT_NOTIFY.quietStart,
    quietEnd: isClock(value.quietEnd) ? value.quietEnd : DEFAULT_NOTIFY.quietEnd,
    events: {
      newDeadline: events.newDeadline ?? DEFAULT_NOTIFY.events.newDeadline,
      changedDeadline: events.changedDeadline ?? DEFAULT_NOTIFY.events.changedDeadline,
      moodleNotification: events.moodleNotification ?? DEFAULT_NOTIFY.events.moodleNotification,
      sessionExpired: events.sessionExpired ?? DEFAULT_NOTIFY.events.sessionExpired,
      syncFailed: events.syncFailed ?? DEFAULT_NOTIFY.events.syncFailed,
    },
    delivery: isNotifyDelivery(value.delivery) ? value.delivery : DEFAULT_NOTIFY.delivery,
    pinned: value.pinned === undefined ? DEFAULT_NOTIFY.pinned : Boolean(value.pinned),
    keepInTray:
      value.keepInTray === undefined ? DEFAULT_NOTIFY.keepInTray : Boolean(value.keepInTray),
    autostart: value.autostart === undefined ? DEFAULT_NOTIFY.autostart : Boolean(value.autostart),
  };
}

const LS_KEY = "leads.settings";

function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Applies a preset or the generated palette to <html>. */
export function applyTheme(
  choice: ThemeChoice,
  custom: CustomTheme = DEFAULT_CUSTOM,
  appearance: Appearance = DEFAULT_APPEARANCE,
  imageUrl: string | null = null,
) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;

  // Ours comes off first, so a preset can be read back from its stylesheet and
  // a custom palette is written on a clean slate.
  clearAppearance(root);

  const look = resolveLook(choice, appearance.mode, prefersDark(), THEMES, custom.mode === "dark");
  let solids: Partial<Record<TokenName, string>>;

  if (choice === "custom") {
    // A look mode re-derives the ramp direction without touching the saved
    // seeds, so switching Light/Dark in appearance is reversible.
    const painted = look.mode === custom.mode ? custom : { ...custom, mode: look.mode };
    const palette = derivePalette(painted);
    root.dataset.theme = "custom";
    applyPalette(palette, root);
    // Lets the shell show the gradient where a solid theme has none.
    root.dataset.fill = palette.gradient.active ? "gradient" : "solid";
    root.style.colorScheme = look.mode;
    solids = palette.tokens;
  } else {
    // Inline properties beat `[data-theme]`, so leaving custom must clear them.
    clearPalette(root);
    delete root.dataset.fill;
    root.dataset.theme = look.choice;
    root.style.colorScheme = look.mode;
    solids = readSolids(root);
  }

  paintAppearance(root, {
    appearance,
    solids,
    imageUrl,
    radiusBases: readRadiusBases(root),
  });
}

/** Solid token values a preset has in its stylesheet, read after clearing ours. */
function readSolids(root: HTMLElement): Partial<Record<TokenName, string>> {
  const style = getComputedStyle(root);
  const out: Partial<Record<TokenName, string>> = {};
  for (const name of [...FADED_TOKENS, "bg", "text"] as TokenName[]) {
    const value = style.getPropertyValue(`--${name}`).trim();
    if (value) out[name] = value;
  }
  return out;
}

/** The skin's radii, before the appearance layer scales them. */
function readRadiusBases(root: HTMLElement): Record<string, number> {
  const style = getComputedStyle(root);
  const out: Record<string, number> = { "--r-sm": 2, "--r-md": 3, "--r-lg": 4, "--r-xl": 6 };
  for (const name of RADIUS_TOKENS) {
    const px = Number.parseFloat(style.getPropertyValue(name));
    if (Number.isFinite(px)) out[name] = px;
  }
  return out;
}

function prefersDark(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return true;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Applies a skin id to <html data-skin>; `modern` is the token-free base. */
export function applySkin(id: SkinId) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.skin = id;
}

function sanitize(raw: Partial<Settings> | null | undefined): Settings {
  const s = { ...DEFAULTS, ...(raw ?? {}) };
  if (s.theme !== "custom" && !isThemeId(s.theme)) s.theme = DEFAULTS.theme;
  s.custom = sanitizeCustom(s.custom, DEFAULTS.custom);
  if (!isSkinId(s.skin)) s.skin = DEFAULTS.skin;
  // An old settings file has no `appearance`; that must load as today's look.
  s.appearance = sanitizeAppearance(s.appearance, DEFAULT_APPEARANCE);
  s.refreshMinutes = Math.min(120, Math.max(1, Number(s.refreshMinutes) || DEFAULTS.refreshMinutes));
  s.autoRefresh = Boolean(s.autoRefresh);
  s.reduceMotion = Boolean(s.reduceMotion);
  s.showPastDeadlines = Boolean(s.showPastDeadlines);
  if (!isNavHotkeys(s.navHotkeys)) s.navHotkeys = DEFAULTS.navHotkeys;
  s.rememberNav = Boolean(s.rememberNav);
  s.notify = sanitizeNotify(s.notify);
  return s;
}

export async function loadSettings(): Promise<Settings> {
  try {
    if (inTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      const raw = await invoke<Settings>("get_settings");
      return sanitize(raw);
    }
    const raw = localStorage.getItem(LS_KEY);
    return sanitize(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULTS };
  }
}

export async function saveSettings(settings: Settings): Promise<void> {
  const clean = sanitize(settings);
  try {
    if (inTauri()) {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("set_settings", { settings: clean });
      return;
    }
    localStorage.setItem(LS_KEY, JSON.stringify(clean));
  } catch (e) {
    console.warn("[leads] could not persist settings", e);
  }
}

export { DEFAULTS as DEFAULT_SETTINGS };
