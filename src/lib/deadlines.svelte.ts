/**
 * Deadlines, plus the grouping logic the dashboard and calendar share.
 */

import {
  api,
  cached,
  TTL,
  type CalendarAssignment,
  type CalendarEventRow,
  type Deadline,
} from "$lib/api";

let list = $state<Deadline[]>([]);
let assignments = $state<CalendarAssignment[]>([]);
let calendarEvents = $state<CalendarEventRow[]>([]);
let loading = $state(false);
let loadedOnce = $state(false);
let includePast = $state(false);
/** Guards against a slower, older window overwriting a newer one. */
let loadToken = 0;

export const deadlinesStore = {
  get list() {
    return list;
  },
  /**
   * Every assignment in the caller's courses, submitted or not.
   *
   * The deadline list comes from Moodle's action feed, which drops an
   * assignment once it is handed in. This is the only bulk source that still
   * knows those rows existed, so the Calendar diffs the two.
   */
  get assignments() {
    return assignments;
  },
  /**
   * Plain calendar events, including the ones the action feed dropped.
   *
   * This is the cheap source for completed rows: one request for the whole
   * window instead of one per course.
   */
  get calendarEvents() {
    return calendarEvents;
  },
  get loading() {
    return loading;
  },
  get loadedOnce() {
    return loadedOnce;
  },
  get includePast() {
    return includePast;
  },

  /**
   * Loads deadlines. When `withPast` differs from the current window the cache
   * key changes too, so the two views never clobber each other.
   */
  async load(force = false, withPast = includePast) {
    const token = ++loadToken;
    includePast = withPast;
    loading = true;
    try {
      const data = await cached<Deadline[]>({
        key: withPast ? "deadlines:past" : "deadlines",
        ttl: TTL.deadlines,
        force,
        label: withPast ? "Loading history…" : "Loading deadlines…",
        fetcher: () => api.deadlines(withPast),
        onUpdate: (d) => {
          if (token === loadToken) list = d;
        },
      });
      // A newer load (e.g. the user flipped "Show past" twice) owns the state.
      if (token !== loadToken) return;
      list = data;
      loadedOnce = true;
    } finally {
      if (token === loadToken) loading = false;
    }
  },

  clear() {
    list = [];
    assignments = [];
    calendarEvents = [];
    loadedOnce = false;
  },

  /**
   * Loads plain calendar events, which is what recovers completed rows.
   *
   * One request, so it is cheap enough to run alongside the deadline fetch.
   * Best-effort: a failure leaves the calendar with the action feed only.
   */
  async loadCalendarEvents(force = false, withPast = includePast) {
    try {
      calendarEvents = await cached<CalendarEventRow[]>({
        key: withPast ? "calendar-events:past" : "calendar-events",
        ttl: TTL.deadlines,
        force,
        fetcher: () => api.calendarEvents(withPast),
        // A stale entry returns immediately and refreshes behind the scenes;
        // without this the recovered rows would only appear on the next mount.
        onUpdate: (rows) => {
          calendarEvents = rows;
        },
      });
    } catch (e) {
      console.warn("[leads] calendar events failed", e);
      calendarEvents = [];
    }
  },

  /**
   * Loads the full assignment list, which is the only source for assignments
   * that have no due date at all.
   *
   * Slow on a large account, so it runs in the background with a long TTL and
   * only feeds the "No due date" group.
   */
  async loadAssignments(force = false) {
    try {
      assignments = await cached<CalendarAssignment[]>({
        key: "assignments",
        ttl: TTL.siakad,
        force,
        fetcher: () => api.assignments(),
      });
    } catch {
      assignments = [];
    }
  },
};

export type GroupTone = "danger" | "warn" | "accent" | "info" | "neutral" | "muted";

export type DeadlineGroup = {
  key: string;
  label: string;
  tone: GroupTone;
  items: Deadline[];
};

const DAY_MS = 86_400_000;
/** How far back "overdue" reaches before a deadline becomes history. */
export const OVERDUE_WINDOW_MS = 7 * DAY_MS;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * The one "overdue" rule: past due, but only within the last seven days, so the
 * bucket stays actionable. Anything older is history and belongs to "Past".
 *
 * Every surface — dashboard counts, the calendar's Overdue filter and the day
 * panel — goes through this predicate, so "overdue" cannot mean two things.
 */
export function isOverdue(deadline: Deadline, now: number = Date.now()): boolean {
  const t = deadline.timesort * 1000;
  return t < now && t >= now - OVERDUE_WINDOW_MS;
}

/**
 * Buckets deadlines into overdue / today / tomorrow / this week / later / past.
 *
 * "Overdue" follows `isOverdue`, so the group and every counter agree on what
 * counts; anything older falls into "Past" (only populated when history is on).
 * `now` is injectable so tests and previews can pin the clock.
 */
export function groupDeadlines(items: Deadline[], now: number = Date.now()): DeadlineGroup[] {
  const today = startOfDay(new Date(now));
  const tomorrow = today + DAY_MS;
  const weekEnd = today + 7 * DAY_MS;

  const buckets: Record<string, Deadline[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    week: [],
    later: [],
    past: [],
  };

  for (const d of items) {
    const t = d.timesort * 1000;
    if (isOverdue(d, now)) buckets.overdue.push(d);
    else if (t < now) buckets.past.push(d);
    else if (t < tomorrow) buckets.today.push(d);
    else if (t < tomorrow + DAY_MS) buckets.tomorrow.push(d);
    else if (t < weekEnd) buckets.week.push(d);
    else buckets.later.push(d);
  }

  // Past reads best newest-first; everything else is chronological.
  buckets.past.sort((a, b) => b.timesort - a.timesort);

  const defs: Array<[string, string, GroupTone]> = [
    ["overdue", "Overdue", "danger"],
    ["today", "Today", "warn"],
    ["tomorrow", "Tomorrow", "accent"],
    ["week", "This week", "info"],
    ["later", "Later", "neutral"],
    ["past", "Past", "muted"],
  ];

  return defs
    .map(([key, label, tone]) => ({ key, label, tone, items: buckets[key] }))
    .filter((g) => g.items.length > 0);
}

/** The soonest deadline that is still in the future. */
export function nextDeadline(items: Deadline[], now: number = Date.now()): Deadline | null {
  const upcoming = items
    .filter((d) => d.timesort * 1000 >= now)
    .sort((a, b) => a.timesort - b.timesort);
  return upcoming[0] ?? null;
}

export function countOverdue(items: Deadline[], now: number = Date.now()): number {
  return items.filter((d) => isOverdue(d, now)).length;
}

/**
 * The "due this week" window: from now to the end of the seventh day, matching
 * the Today / Tomorrow / This week groups in `groupDeadlines`. The dashboard
 * counts what this returns and the Calendar lists it, so the number a student
 * clicks and the list it opens cannot drift apart.
 */
export function weekWindow(now: number = Date.now()): { from: number; to: number } {
  return { from: now, to: startOfDay(new Date(now)) + 7 * DAY_MS };
}

export function dueThisWeek(items: Deadline[], now: number = Date.now()): Deadline[] {
  const { from, to } = weekWindow(now);
  return items
    .filter((d) => {
      const t = d.timesort * 1000;
      return t >= from && t < to;
    })
    .sort((a, b) => a.timesort - b.timesort);
}

export function countDueThisWeek(items: Deadline[], now: number = Date.now()): number {
  return dueThisWeek(items, now).length;
}

/** "in 3h 20m" / "2d overdue" style countdown. */
export function countdown(timesort: number, now: number = Date.now()): string {
  const diff = timesort * 1000 - now;
  const abs = Math.abs(diff);
  const mins = Math.floor(abs / 60_000);
  const hours = Math.floor(abs / 3_600_000);
  const days = Math.floor(abs / DAY_MS);

  let value: string;
  if (mins < 1) value = "moments";
  else if (mins < 60) value = `${mins}m`;
  else if (hours < 24) value = `${hours}h ${mins % 60}m`;
  else if (days < 7) value = `${days}d ${hours % 24}h`;
  else value = `${days}d`;

  return diff >= 0 ? `in ${value}` : `${value} overdue`;
}
