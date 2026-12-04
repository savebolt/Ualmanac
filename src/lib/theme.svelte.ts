/**
 * Settings + theme state.
 *
 * Holds the reactive `Settings` object and applies the palette to <html>.
 * Generated colours are never stored — only the three seeds and the knobs.
 */

import {
  applySkin,
  applyTheme,
  loadSettings,
  saveSettings,
  DEFAULT_SETTINGS,
  type Settings,
  type ThemeChoice,
} from "$lib/settings";
import { sanitizeCustom, seedFromTheme, type CustomTheme } from "$lib/theme/custom";
import {
  DEFAULT_APPEARANCE,
  sanitizeAppearance,
  type Appearance,
  type AppearancePreset,
  type WindowEffect,
} from "$lib/theme/appearance";
import { api, isTauri } from "$lib/api";
import type { ThemeId } from "$lib/themes";
import type { SkinId } from "$lib/skins";

let settings = $state<Settings>(clone(DEFAULT_SETTINGS));
/** The wallpaper itself is never in settings; only a flag is. */
let wallpaper = $state<string | null>(null);
let loaded = $state(false);
let timer: ReturnType<typeof setTimeout> | undefined;
let dragTimer: ReturnType<typeof setTimeout> | undefined;
/** Repaint on OS light/dark change while mode is `system`. */
let schemeQuery: MediaQueryList | null = null;

/** Suppress colour transitions while a slider is being dragged. */
function markDragging() {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.dragging = "";
  clearTimeout(dragTimer);
  dragTimer = setTimeout(() => {
    delete root.dataset.dragging;
  }, 220);
}

/** Deep-enough copy: the nested blocks are what would otherwise be shared. */
function clone(value: Settings): Settings {
  return {
    ...value,
    custom: sanitizeCustom(value.custom),
    appearance: sanitizeAppearance(value.appearance),
    notify: { ...value.notify, events: { ...value.notify.events } },
  };
}

/** Palette first, appearance second — always, from one place. */
function paint() {
  applyTheme(settings.theme, settings.custom, settings.appearance, wallpaper);
}

async function persistNow() {
  clearTimeout(timer);
  timer = undefined;
  await saveSettings(settings);
}

/**
 * A drag fires dozens of input events. Painting is immediate; writing the
 * settings file waits until the hand stops. `flush()` is called on pointerup.
 */
function schedulePersist() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    void saveSettings(settings);
  }, 250);
}

/** Native window effect is Windows-only; a rejection is not worth a toast. */
async function pushWindowEffect(effect: WindowEffect) {
  if (!isTauri()) return;
  try {
    await api.setWindowEffect(effect);
  } catch (e) {
    console.warn("[leads] window effect not applied", e);
  }
}

export const theme = {
  get settings() {
    return settings;
  },
  get current(): ThemeChoice {
    return settings.theme;
  },
  get currentSkin(): SkinId {
    return settings.skin;
  },
  get custom(): CustomTheme {
    return settings.custom;
  },
  get appearance(): Appearance {
    return settings.appearance;
  },
  /** Data URL of the chosen wallpaper, or null. */
  get wallpaper() {
    return wallpaper;
  },
  get loaded() {
    return loaded;
  },
  markDragging,

  /** Load persisted settings and apply the theme. */
  async init() {
    settings = clone(await loadSettings());
    applySkin(settings.skin);
    if (isTauri() && settings.appearance.image.present) {
      try {
        wallpaper = await api.getBackgroundImage();
      } catch {
        wallpaper = null;
      }
      // The file may have been deleted outside the app; drop the stale flag.
      if (!wallpaper && settings.appearance.image.present) {
        settings = {
          ...settings,
          appearance: { ...settings.appearance, image: { ...settings.appearance.image, present: false } },
        };
      }
    }
    paint();
    await pushWindowEffect(settings.appearance.windowEffect);
    watchScheme();
    loaded = true;
    return settings;
  },

  async setTheme(id: ThemeChoice) {
    settings = { ...settings, theme: id };
    paint();
    await persistNow();
  },

  /**
   * Live edit. Applies to <html> synchronously so the slider never waits for
   * disk, then schedules the write.
   */
  setCustom(patch: Partial<CustomTheme>) {
    settings = {
      ...settings,
      theme: "custom",
      custom: sanitizeCustom({ ...settings.custom, ...patch }, settings.custom),
    };
    paint();
    markDragging();
    schedulePersist();
  },

  /** Fork a preset into custom mode. */
  async useCustomFrom(id: ThemeId) {
    settings = { ...settings, theme: "custom", custom: seedFromTheme(id) };
    paint();
    await persistNow();
  },

  /**
   * Appearance edit. Same contract as `setCustom`: paint now, persist later.
   * `patch` is merged one level deep — sections are replaced whole, which is
   * what the studio does when it spreads a block.
   */
  setAppearance(patch: Partial<Appearance>) {
    settings = {
      ...settings,
      appearance: sanitizeAppearance({ ...settings.appearance, ...patch }, settings.appearance),
    };
    paint();
    markDragging();
    schedulePersist();
  },

  /** Import and reset paths commit immediately; the user expects a save. */
  async replaceAppearance(next: Appearance) {
    const before = settings.appearance.windowEffect;
    settings = { ...settings, appearance: sanitizeAppearance(next, DEFAULT_APPEARANCE) };
    paint();
    if (settings.appearance.windowEffect !== before) {
      await pushWindowEffect(settings.appearance.windowEffect);
    }
    await persistNow();
  },

  /**
   * Commit any pending debounced write. Sliders paint immediately and save
   * late; this is the hand-stops / page-leaves hook.
   */
  async flush() {
    if (timer !== undefined) await persistNow();
  },

  async setSkin(id: SkinId) {
    settings = { ...settings, skin: id };
    applySkin(id);
    // Radii come from the skin, so the appearance scale is re-read.
    paint();
    await persistNow();
  },

  /** Opens the native picker. Returns false when the user cancelled. */
  async pickWallpaper(): Promise<boolean> {
    if (!isTauri()) return false;
    const url = await api.pickBackgroundImage();
    if (!url) return false;
    wallpaper = url;
    settings = {
      ...settings,
      appearance: {
        ...settings.appearance,
        image: { ...settings.appearance.image, present: true },
      },
    };
    paint();
    await persistNow();
    return true;
  },

  async clearWallpaper() {
    if (isTauri()) {
      try {
        await api.clearBackgroundImage();
      } catch (e) {
        console.warn("[leads] could not delete the background image", e);
      }
    }
    wallpaper = null;
    settings = {
      ...settings,
      appearance: {
        ...settings.appearance,
        image: { ...settings.appearance.image, present: false },
      },
    };
    paint();
    await persistNow();
  },

  async setWindowEffect(effect: WindowEffect) {
    settings = {
      ...settings,
      appearance: { ...settings.appearance, windowEffect: effect },
    };
    await pushWindowEffect(effect);
    await persistNow();
  },

  savePreset(name: string) {
    const label = name.trim().slice(0, 40) || `Preset ${settings.appearance.presets.length + 1}`;
    const { presets, ...value } = settings.appearance;
    const next: AppearancePreset[] = [
      ...presets.filter((p) => p.name !== label),
      { name: label, value: sanitizeAppearance({ ...value }, DEFAULT_APPEARANCE) },
    ];
    return this.setAppearance({ presets: next.slice(-24) });
  },

  async applyPreset(name: string) {
    const preset = settings.appearance.presets.find((p) => p.name === name);
    if (!preset) return;
    const before = settings.appearance.windowEffect;
    // Presets travel with the current list, never with their own copy of it.
    this.setAppearance({ ...preset.value, presets: settings.appearance.presets });
    if (settings.appearance.windowEffect !== before) {
      await pushWindowEffect(settings.appearance.windowEffect);
    }
  },

  deletePreset(name: string) {
    this.setAppearance({
      presets: settings.appearance.presets.filter((p) => p.name !== name),
    });
  },

  async update(patch: Partial<Settings>) {
    settings = { ...settings, ...patch };
    await persistNow();
  },
};

/** Repaint when the OS flips light/dark, but only if the user asked for it. */
function watchScheme() {
  if (typeof window === "undefined" || !window.matchMedia || schemeQuery) return;
  schemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
  schemeQuery.addEventListener("change", () => {
    if (settings.appearance.mode === "system") paint();
  });
}