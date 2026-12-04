/**
 * Shell store — lets the active page drive the topbar.
 *
 * Pages set their title and register a refresh handler; the Topbar renders
 * those. This keeps the topbar generic without prop-drilling through routes.
 */

type Handler = () => void | Promise<void>;

/**
 * The window title in `tauri.conf.json`. Used when a page sets nothing, so the
 * OS window is never left with an empty title.
 */
const APP_TITLE = "LeADS — Courses & Deadlines";

let title = $state("Dashboard");
let handler: Handler | null = null;
let refreshing = $state(false);
let lastRefresh = $state<number | null>(null);

/** Last string sent to the OS window, so a repeated page title costs no IPC. */
let osTitle = "";

/**
 * Mirrors the in-app title onto the real window, which is what the taskbar and
 * the tray read. `tauri.conf.json` can only hardcode one string, so every route
 * change has to come through here.
 *
 * App name first, like the configured title itself ("LeADS — Courses &
 * Deadlines"), so the taskbar reads the same way on every page.
 *
 * Needs `core:window:allow-set-title`, which the capability file does not grant
 * yet; the promise rejects, the warning is logged and the in-app topbar still
 * has the right title. Best-effort on purpose: a missing permission must not
 * take a page down.
 */
function applyOsTitle(value: string) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  const next = value.trim() ? `LeADS — ${value}` : APP_TITLE;
  if (next === osTitle) return;
  osTitle = next;
  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(next))
    .catch((e) => console.warn("[leads] window title unavailable", e));
}

export const shell = {
  get title() {
    return title;
  },
  get refreshing() {
    return refreshing;
  },
  get lastRefresh() {
    return lastRefresh;
  },

  setTitle(value: string) {
    title = value;
    applyOsTitle(value);
  },

  register(fn: Handler) {
    handler = fn;
  },

  unregister() {
    handler = null;
  },

  async refresh() {
    if (!handler) return;
    refreshing = true;
    try {
      await handler();
      lastRefresh = Date.now();
    } finally {
      refreshing = false;
    }
  },
};
