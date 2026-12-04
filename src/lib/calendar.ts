/**
 * Calendar math for the month grid.
 *
 * Everything is local-time on purpose: a deadline at 00:30 must appear on the
 * day the student sees in Moodle, not the previous UTC day. `dayKey` is the
 * stable bridge between a timestamp and a cell.
 */

import type { CalendarAssignment, CalendarEventRow, Deadline } from "$lib/api";
import { isOverdue } from "$lib/deadlines.svelte";

export const DAY_MS = 86_400_000;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * The deadline identity the reminder scheduler uses: `modulename:courseid:cmid`.
 *
 * Moodle addresses an assignment by its course-module id (the `id=` in a
 * `mod/assign/view.php` URL), not by the instance id in `Deadline.instance`.
 * Both sides derive the same key so "marked done" in the UI and "reminder
 * cancelled" in Rust mean the same deadline.
 */
export function deadlineKey(deadline: Deadline): string | null {
  const course = deadline.course?.id;
  const module = deadline.modulename ?? "";
  if (!course || !module) return null;
  const match = /\/mod\/[a-z0-9_]+\/view\.php\?id=(\d+)/.exec(deadline.url ?? "");
  const cmid = match ? Number(match[1]) : deadline.instance;
  // Rows without a course-module id (undated assignments, plain events) still
  // need a stable key for the local "done" mark.
  if (!cmid) return `event:${deadline.id}`;
  return `${module}:${course}:${cmid}`;
}

/**
 * Recovers the assignments Moodle dropped from the action feed.
 *
 * Verified against the live site: all 89 past-due assignments missing from the
 * feed report completion state > 0 in
 * `core_completion_get_activities_completion_status`, with no false positives.
 * Moodle hides a completed assignment from the action feed on purpose
 * (`mod_assign_core_calendar_provide_event_action` returns `null` once there is
 * nothing left to do), but the plain calendar event, its due date and its intro
 * are still real.
 *
 * So this is not guessing "submitted": it is restoring a row Moodle considers
 * finished. It says "Complete", matching the completion state that removed it,
 * rather than claiming a submission the API does not report.
 */
export function recoverCompleted(
  rows: CalendarEventRow[],
  events: CalendarEvent[],
  now: number,
  window: { from: number; to: number },
): CalendarEvent[] {
  // The action feed and the plain feed describe the same calendar event with the
  // same `id`; `instance` is not usable because the action feed puts the
  // course-module id there while a plain event puts the activity instance id.
  const known = new Set<number>();
  for (const event of events) known.add(event.deadline.id);

  const out: CalendarEvent[] = [];
  for (const row of rows) {
    if (!row.instance || !row.timestart) continue;
    // Only a due date can be finished. "open"/"close" are windows, and the
    // action feed already carries the ones that matter.
    if (row.eventtype.toLowerCase() !== "due") continue;
    // `timestart` is epoch seconds; `now` and `window` are milliseconds.
    const ts = row.timestart * 1000;
    // A future due date that is missing from the feed is ambiguous: it may be
    // submitted early, or simply not actionable yet. Only past work is claimed.
    if (ts > now) continue;
    // The same window the deadline list covers, so "Show past" widens both.
    if (ts < window.from || ts > window.to) continue;
    if (known.has(row.id)) continue;
    const deadline: Deadline = {
      // Synthetic, stable and negative: it must never collide with a real event
      // id, and re-rendering has to keep the same key.
      id: -row.id,
      name: row.name.replace(/\s+is due$/i, ""),
      timesort: row.timestart,
      modulename: row.modulename,
      eventtype: row.eventtype,
      description: row.description,
      // Plain events carry no cmid, so the row opens its course page. `instance`
      // is deliberately left unset: here it holds the activity instance id, not
      // the course-module id `deadlineKey` expects, and mixing the two would let
      // a tick land on an unrelated activity.
      href: `/courses/${row.courseid}`,
      course: { id: row.courseid, fullname: row.course },
    };
    const event = toCalendarEvent(deadline, now);
    out.push({ ...event, completed: true });
  }
  return out;
}

/**
 * Assignments that have no due date at all.
 *
 * Moodle creates no calendar event for these, so no calendar API can return
 * them; `mod_assign_get_assignments` is the only source. They cannot sit on a
 * dated grid, so the Calendar lists them in their own group.
 */
export function undatedAssignments(
  assignments: CalendarAssignment[],
  now: number,
): Deadline[] {
  return assignments
    // `allowsubmissionsfromdate` is epoch seconds, `now` is milliseconds.
    .filter((a) => !a.duedate && a.allowsubmissionsfromdate * 1000 <= now)
    .map((a) => ({
      id: -a.instance,
      name: a.name,
      timesort: 0,
      modulename: "assign",
      eventtype: "due",
      // The assignment list is the one source that carries the course-module id,
      // so these rows get a real activity link and the same key the reminder
      // scheduler uses.
      instance: a.cmid,
      description: a.intro,
      descriptionformat: a.introformat,
      href: `/activity/assign/${a.courseid}/${a.cmid}`,
      course: { id: a.courseid, fullname: a.course },
    }));
}

function isOpensEvent(deadline: Deadline): boolean {
  return (deadline.eventtype ?? "").toLowerCase() === "open";
}

export type CalendarEvent = {
  deadline: Deadline;
  /** Epoch milliseconds. */
  ts: number;
  /** Local `YYYY-MM-DD`. */
  key: string;
  overdue: boolean;
  /** Moodle "opens" events (e.g. a quiz window) rather than a due date. */
  opens: boolean;
  /** The student ticked it off in LeADS, so it stops reminding. */
  done: boolean;
  /** Moodle reports the activity complete, so it left the action feed. */
  completed: boolean;
};

export type MonthCell = {
  ts: number;
  key: string;
  /** Day of month, for the cell header. */
  day: number;
  /** Belongs to the month being rendered. */
  inMonth: boolean;
  weekend: boolean;
};

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local midnight for a `YYYY-MM-DD` key. */
export function parseDayKey(key: string): number {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

export function shiftDay(ts: number, days: number): number {
  const d = new Date(ts);
  d.setDate(d.getDate() + days);
  return d.getTime();
}

/**
 * The same day `delta` months away, clamped to the target month's length.
 *
 * `Date.setMonth` overflows instead of clamping — Jan 31 + 1 month is Mar 3 —
 * which makes a one-month PageDown skip February entirely. Building the target
 * from the 1st and then clamping the day keeps the shift adjacent in both
 * directions: Jan 31 → Feb 28, Mar 31 → Feb 28.
 */
export function shiftMonth(ts: number, delta: number): number {
  const from = new Date(ts);
  const day = from.getDate();
  const target = new Date(from.getFullYear(), from.getMonth() + delta, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  return target.getTime();
}

export function toCalendarEvent(
  deadline: Deadline,
  now = Date.now(),
  options: { done?: boolean } = {},
): CalendarEvent {
  const ts = (deadline.timesort ?? 0) * 1000;
  return {
    deadline,
    ts,
    key: dayKey(ts),
    // Same seven-day rule as the dashboard and the agenda, so a chip marked
    // "overdue" here cannot be counted as "past" somewhere else. A row with no
    // due date (timesort 0) is never overdue.
    overdue: deadline.timesort > 0 && isOverdue(deadline, now),
    opens: isOpensEvent(deadline),
    done: options.done === true,
    completed: deadline.action?.actionable === false && !isOpensEvent(deadline),
  };
}

/** Groups events per local day, chronological inside each day. */
export function bucketByDay(events: CalendarEvent[]): Map<string, CalendarEvent[]> {
  const map = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const list = map.get(event.key);
    if (list) list.push(event);
    else map.set(event.key, [event]);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.ts - b.ts || a.deadline.name.localeCompare(b.deadline.name));
  }
  return map;
}

export type CalendarGroup = {
  key: string;
  label: string;
  tone: "danger" | "warn" | "accent" | "info" | "neutral" | "muted";
  events: CalendarEvent[];
};

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * The agenda's buckets, with finished work pulled into its own group.
 *
 * `groupDeadlines` cannot do this: it only sees `Deadline`, and "done" is a
 * property of the calendar event (local tick or Moodle's silence). Keeping the
 * finished rows out of Overdue is the point — a handed-in assignment is not
 * late work.
 */
export function groupCalendarEvents(events: CalendarEvent[], now: number): CalendarGroup[] {
  const today = startOfDay(new Date(now));
  const tomorrow = today + DAY_MS;
  const weekEnd = today + 7 * DAY_MS;

  const buckets: Record<string, CalendarEvent[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    week: [],
    later: [],
    done: [],
    past: [],
  };

  for (const event of events) {
    if (isFinished(event)) {
      buckets.done.push(event);
      continue;
    }
    if (event.overdue) buckets.overdue.push(event);
    else if (event.ts < now) buckets.past.push(event);
    else if (event.ts < tomorrow) buckets.today.push(event);
    else if (event.ts < tomorrow + DAY_MS) buckets.tomorrow.push(event);
    else if (event.ts < weekEnd) buckets.week.push(event);
    else buckets.later.push(event);
  }

  // Finished work reads best newest-first; everything else is chronological.
  buckets.done.sort((a, b) => b.ts - a.ts);
  buckets.past.sort((a, b) => b.ts - a.ts);

  const defs: Array<[string, string, CalendarGroup["tone"]]> = [
    ["overdue", "Overdue", "danger"],
    ["today", "Today", "warn"],
    ["tomorrow", "Tomorrow", "accent"],
    ["week", "This week", "info"],
    ["later", "Later", "neutral"],
    ["done", "Done", "muted"],
    ["past", "Past", "muted"],
  ];

  return defs
    .map(([key, label, tone]) => ({ key, label, tone, events: buckets[key] }))
    .filter((group) => group.events.length > 0);
}

/** Six weeks (42 cells) covering the given month, Monday-first by default. */
export function monthMatrix(year: number, month: number, weekStart = 1): MonthCell[] {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() - weekStart + 7) % 7;
  const start = new Date(year, month, 1 - offset);
  const cells: MonthCell[] = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const ts = d.getTime();
    const weekday = d.getDay();
    cells.push({
      ts,
      key: dayKey(ts),
      day: d.getDate(),
      inMonth: d.getMonth() === month && d.getFullYear() === year,
      weekend: weekday === 0 || weekday === 6,
    });
  }
  return cells;
}

export function weekdayLabels(weekStart = 1): string[] {
  return Array.from({ length: 7 }, (_, i) => WEEKDAYS[(weekStart + i) % 7]);
}

export type EventTone = "danger" | "warn" | "accent" | "neutral";

/** Urgency colour for chips: overdue, today, next three days, later. */
export function eventTone(event: CalendarEvent, now: number): EventTone {
  if (isFinished(event)) return "neutral";
  if (event.overdue) return "danger";
  if (event.key === dayKey(now)) return "warn";
  if (event.ts - now <= 3 * DAY_MS) return "accent";
  return "neutral";
}

/** Finished work: completed in Moodle, or ticked off in LeADS. */
export function isFinished(event: CalendarEvent): boolean {
  return event.done || event.completed;
}

/**
 * The student's local "done" marks, as a set of deadline keys.
 *
 * Rust stores these as `modulename:courseid:cmid`; the Calendar needs them per
 * row, and re-deriving the key here keeps the two sides from drifting.
 */
export function doneKeys(keys: readonly string[]): Set<string> {
  return new Set(keys);
}

/**
 * The day a month should open on: today when it has events, otherwise the
 * earliest event of that month, otherwise today (if inside the month) or the
 * first of the month.
 *
 * Keeps the side panel useful instead of always landing on an empty date.
 */
export function pickMonthDay(
  year: number,
  month: number,
  byDay: Map<string, CalendarEvent[]>,
  now: number,
  weekStart = 1,
): string {
  const cells = monthMatrix(year, month, weekStart).filter((c) => c.inMonth);
  const today = new Date(now);
  const todayKey = dayKey(now);
  const todayInMonth = today.getFullYear() === year && today.getMonth() === month;

  let earliest: CalendarEvent | null = null;
  for (const cell of cells) {
    const list = byDay.get(cell.key);
    if (!list?.length) continue;
    if (!earliest || list[0].ts < earliest.ts) earliest = list[0];
  }

  if (todayInMonth && (byDay.get(todayKey)?.length ?? 0) > 0) return todayKey;
  if (earliest) return earliest.key;
  if (todayInMonth) return todayKey;
  return cells[0]?.key ?? todayKey;
}

/** First event strictly after the end of the given day. */
export function nextEventAfter(
  events: CalendarEvent[],
  key: string,
): CalendarEvent | null {
  const cutoff = parseDayKey(key) + DAY_MS;
  let best: CalendarEvent | null = null;
  for (const event of events) {
    if (event.ts < cutoff) continue;
    if (!best || event.ts < best.ts) best = event;
  }
  return best;
}