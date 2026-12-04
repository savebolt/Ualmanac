/**
 * Background auto-refresh.
 *
 * Runs on the configured interval and refreshes whichever stores the pages
 * have registered. Uses a single timer so multiple pages never stack up
 * competing intervals.
 */

import { theme } from "$lib/theme.svelte";
import { coursesStore } from "$lib/courses.svelte";
import { deadlinesStore } from "$lib/deadlines.svelte";
import { profileStore } from "$lib/profile.svelte";

type Refresher = () => Promise<void>;

let timer: ReturnType<typeof setInterval> | null = null;
let running = $state(false);
const refreshers = new Set<Refresher>();

function stop() {
  if (timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function start() {
  stop();
  const { autoRefresh, refreshMinutes } = theme.settings;
  if (!autoRefresh) return;
  const ms = Math.max(1, refreshMinutes) * 60_000;
  timer = setInterval(() => {
    void run();
  }, ms);
}

async function run() {
  if (running) return;
  running = true;
  try {
    // Always refresh the cheap shared datasets; pages can add more.
    await Promise.allSettled([
      profileStore.load(true),
      coursesStore.load(true),
      deadlinesStore.load(true, deadlinesStore.includePast),
      ...[...refreshers].map((fn) => fn()),
    ]);
  } finally {
    running = false;
  }
}

export const autoRefresh = {
  get running() {
    return running;
  },

  /** Call once after settings load, and again whenever they change. */
  configure() {
    start();
  },

  /** Pages register their own extra refresh work (e.g. grade items). */
  register(fn: Refresher) {
    refreshers.add(fn);
    return () => refreshers.delete(fn);
  },

  /** Trigger an immediate refresh. */
  now: run,
};
