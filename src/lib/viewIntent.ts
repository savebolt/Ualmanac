/**
 * One-shot hand-off from the dashboard into a page's view options.
 *
 * A dashboard statistic is only useful if it opens the slice it counts:
 * clicking **Overdue** lands on Calendar with its Overdue filter, clicking
 * **Avg progress** lands on Courses sorted by progress. Passing that in the URL
 * (`/calendar?filter=overdue`) would be wrong: the layout records every URL in
 * the back/forward stack, so a later visit to the same entry would keep
 * re-applying a filter the student had since changed.
 *
 * So the intent is handed over in memory instead: the dashboard drops it right
 * before navigating, the target page takes it once while it is created, and
 * from then on the page behaves as if the student had picked the option by
 * hand — including writing it to `uiState`, which is the long-term memory.
 *
 * Nothing here is persisted. An intent that is never taken (the navigation was
 * refused, the app was closed) expires after `TTL_MS` so it cannot surprise a
 * much later visit.
 */

const TTL_MS = 10_000;

export type CalendarIntent = { filter?: "upcoming" | "week" | "overdue" | "all"; view?: "month" | "agenda" };
export type CoursesIntent = { sort?: "name" | "progress" | "recent" };

type Intents = {
  calendar: CalendarIntent;
  courses: CoursesIntent;
};

let pending: { calendar?: { at: number; value: CalendarIntent }; courses?: { at: number; value: CoursesIntent } } = {};

/** Queues a view for the next navigation to `page`. */
export function setIntent<K extends keyof Intents>(page: K, value: Intents[K]): void {
  pending[page] = { at: Date.now(), value } as never;
}

/** Takes and clears the queued view; null when nothing (recent) is pending. */
export function takeIntent<K extends keyof Intents>(page: K): Intents[K] | null {
  const entry = pending[page] as { at: number; value: Intents[K] } | undefined;
  if (!entry) return null;
  delete pending[page];
  if (Date.now() - entry.at > TTL_MS) return null;
  return entry.value;
}
