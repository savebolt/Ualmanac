/**
 * Navigation memory — back/forward stack plus the scroll offset of every page.
 *
 * SvelteKit's own browser history is deliberately not used for the back and
 * forward buttons: each in-app navigation replaces the current history entry
 * (`goto(..., { replaceState: true })`), so the WebView stays one entry deep
 * and the store below is the single source of truth. That also keeps the
 * close button from reopening a stale page and makes a relaunch predictable.
 *
 * The stack and the scroll offsets are mirrored into localStorage, so closing
 * the app and opening it again lands on the page you left, scrolled where you
 * left it. Turning "Reopen where you left off" off clears the mirror.
 */

import { goto } from "$app/navigation";

type ScrollMark = {
  /** Exact pixel offset when the page had the same height it has now. */
  y: number;
  /** y / (scrollHeight - clientHeight); -1 when inherited from v2. */
  r: number;
  /** The scrollable height the mark was taken at. */
  h: number;
  /** Skin that was active; a different skin makes pixels meaningless. */
  s: string;
};

type Saved = {
  entries: string[];
  index: number;
  scrolls: Record<string, ScrollMark>;
};

const KEY = "leads.nav.v3";
const LEGACY_KEY = "leads.nav.v2";
const MAX_ENTRIES = 60;
const MAX_SCROLLS = 240;
const SAVE_DELAY = 250;

let entries = $state<string[]>([]);
let index = $state(0);

/** Plain (non-reactive) map: scroll offsets must never trigger a re-render. */
let scrolls: Record<string, ScrollMark> = {};
let remember = true;
/** The entry a traversal is heading to; consumed by `takeTraversal`. */
let expected: string | null = null;
let travelling = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function cleanEntries(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.filter((u): u is string => typeof u === "string" && u.startsWith("/"));
}

/** v2 stored bare pixel offsets. Keep the pixels, the ratio is unknown (-1). */
function fromLegacy(): Saved | null {
  try {
    const raw = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? "null") as {
      entries?: unknown;
      index?: unknown;
      scrolls?: unknown;
    } | null;
    if (!raw) return null;
    const entries = cleanEntries(raw.entries);
    if (!entries.length) return null;
    const scrolls: Record<string, ScrollMark> = {};
    if (raw.scrolls && typeof raw.scrolls === "object") {
      for (const [url, value] of Object.entries(raw.scrolls as Record<string, unknown>)) {
        if (typeof value !== "number" || !Number.isFinite(value)) continue;
        scrolls[url] = { y: Math.max(0, Math.round(value)), r: -1, h: 0, s: "" };
      }
    }
    return {
      entries: entries.slice(-MAX_ENTRIES),
      index: Number.isFinite(Number(raw.index)) ? Number(raw.index) : entries.length - 1,
      scrolls,
    };
  } catch {
    return null;
  }
}

function load(): Saved | null {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as {
      entries?: unknown;
      index?: unknown;
      scrolls?: unknown;
    } | null;
    if (raw) {
      const entries = cleanEntries(raw.entries);
      if (!entries.length) return null;
      const scrolls: Record<string, ScrollMark> = {};
      if (raw.scrolls && typeof raw.scrolls === "object") {
        for (const [url, mark] of Object.entries(raw.scrolls as Record<string, unknown>)) {
          if (!mark || typeof mark !== "object") continue;
          const m = mark as Partial<ScrollMark>;
          if (typeof m.y !== "number" || !Number.isFinite(m.y)) continue;
          scrolls[url] = {
            y: Math.max(0, Math.round(m.y)),
            r: typeof m.r === "number" && m.r >= 0 && m.r <= 1 ? m.r : -1,
            h: typeof m.h === "number" && m.h >= 0 ? Math.round(m.h) : 0,
            s: typeof m.s === "string" ? m.s : "",
          };
        }
      }
      return {
        entries: entries.slice(-MAX_ENTRIES),
        index: Number.isFinite(Number(raw.index)) ? Number(raw.index) : entries.length - 1,
        scrolls,
      };
    }
  } catch {
    /* fall through to the legacy mirror */
  }
  return fromLegacy();
}

function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!remember) return;
  try {
    const payload: Saved = { entries, index, scrolls };
    localStorage.setItem(KEY, JSON.stringify(payload));
  } catch {
    /* storage full or disabled — history still works for this session */
  }
}

function schedule() {
  if (!remember || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flush();
  }, SAVE_DELAY);
}

export const nav = {
  get entries() {
    return entries;
  },
  get index() {
    return index;
  },
  get current(): string {
    return entries[index] ?? "/";
  },
  get canBack(): boolean {
    return index > 0;
  },
  get canForward(): boolean {
    return index < entries.length - 1;
  },
  /** True while a back/forward jump is in flight. */
  get travelling() {
    return travelling;
  },

  /** Forgets everything — used on logout so the next login starts clean. */
  reset() {
    entries = [];
    index = 0;
    scrolls = {};
    expected = null;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  },

  setRemember(value: boolean) {
    if (remember === value) return;
    remember = value;
    if (!remember) {
      try {
        localStorage.removeItem(KEY);
      } catch {
        /* ignore */
      }
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
    } else {
      flush();
    }
  },

  /**
   * Seeds the stack from disk. Returns the URL the app should open instead of
   * the one the WebView started at, or null when nothing has to move.
   */
  boot(current: string): string | null {
    const saved = remember ? load() : null;
    if (saved) {
      entries = saved.entries;
      index = Math.min(Math.max(0, Math.round(saved.index)), entries.length - 1);
      scrolls = { ...saved.scrolls };
      flush();
      // v2 has been folded into v3; do not read it again.
      try {
        localStorage.removeItem(LEGACY_KEY);
      } catch {
        /* ignore */
      }
      if (entries[index] === current) return null;
      // The layout navigates here next; mark it so the scrollbar is restored
      // instead of treating the jump as a fresh visit.
      expected = entries[index];
      return entries[index];
    }
    entries = [current];
    index = 0;
    scrolls = {};
    flush();
    return null;
  },

  /**
   * Records a visit. Called from the layout whenever `page.url` changes to a
   * URL the stack does not point at — covers links, `goto()` calls and the
   * initial load with one code path.
   */
  push(url: string) {
    if (!entries.length) {
      entries = [url];
      index = 0;
      flush();
      return;
    }
    if (entries[index] === url) return;

    const next = entries.slice(0, index + 1);
    next.push(url);
    entries = next.length > MAX_ENTRIES ? next.slice(-MAX_ENTRIES) : next;
    index = entries.length - 1;
    // The scroll offset of this URL is kept on purpose: coming back to a page
    // — through the sidebar, a link, or Back — lands where it was left.
    schedule();
  },

  /** True once, when the incoming URL is the one back/forward asked for. */
  takeTraversal(url: string): boolean {
    if (expected === url) {
      expected = null;
      return true;
    }
    return false;
  },

  async go(url: string) {
    if (entries[index] === url) return;
    await goto(url, { replaceState: true, noScroll: true });
  },

  async back() {
    await travel(-1);
  },

  async forward() {
    await travel(1);
  },

  /** Scroll mark remembered for a URL, or null when it was never visited. */
  markFor(url: string): ScrollMark | null {
    return scrolls[url] ?? null;
  },

  /**
   * Stores where the page was left.
   *
   * Both the pixel offset and the ratio are kept: the pixels give an exact
   * restore while the layout is unchanged, the ratio survives a skin switch
   * (different fonts, padding and page width all change the document height).
   */
  setScroll(url: string, y: number, scrollHeight: number, clientHeight: number, skin: string) {
    if (!remember) return;
    const cleanY = Math.max(0, Math.round(y));
    const max = Math.max(0, Math.round(scrollHeight) - Math.round(clientHeight));
    const ratio = max > 0 ? Math.min(1, cleanY / max) : 0;
    const prev = scrolls[url];
    if (prev && prev.y === cleanY && prev.h === max && prev.s === skin) return;
    scrolls[url] = { y: cleanY, r: ratio, h: max, s: skin };
    const keys = Object.keys(scrolls);
    if (keys.length > MAX_SCROLLS) {
      for (const k of keys.slice(0, keys.length - MAX_SCROLLS)) delete scrolls[k];
    }
    schedule();
  },

  /** Writes the pending scroll position immediately (window close). */
  flush() {
    flush();
  },
};

async function travel(delta: number) {
  if (travelling) return;
  const target = index + delta;
  if (target < 0 || target >= entries.length) return;

  const url = entries[target];
  travelling = true;
  expected = url;
  index = target;
  flush();
  try {
    await goto(url, { replaceState: true, noScroll: true });
  } catch {
    /* the page may have refused to load; the stack stays where it is */
  } finally {
    travelling = false;
  }
}