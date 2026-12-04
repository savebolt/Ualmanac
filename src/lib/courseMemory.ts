/**
 * Small per-course view memory.
 *
 * Moodle serves sections collapsed-server-side, but which ones the student
 * opened is a UI choice, not data: it must survive leaving the course page,
 * going back to it, and restarting the app. Kept in localStorage next to the
 * other client-side state, keyed by course id, and capped so the vault of
 * visited courses cannot grow forever.
 *
 * `null` means "never opened this course before" — the page then picks its
 * default. An empty array means "the student collapsed everything" and must be
 * kept distinct from null.
 */

const KEY = "leads.course.sections.v1";
const MAX_COURSES = 60;

type Store = Record<string, number[]>;

function read(): Store {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Store | null;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

/** Section ids the student left expanded, or null when the course is new. */
export function loadOpenSections(courseid: number): number[] | null {
  const entry = read()[String(courseid)];
  if (!Array.isArray(entry)) return null;
  return entry.filter((n) => Number.isInteger(n));
}

export function saveOpenSections(courseid: number, ids: Iterable<number>): void {
  const store = read();
  const key = String(courseid);
  // Re-insert at the end so the trim below drops the least recently touched.
  delete store[key];
  store[key] = [...ids];

  const keys = Object.keys(store);
  for (const stale of keys.slice(0, Math.max(0, keys.length - MAX_COURSES))) {
    delete store[stale];
  }

  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* storage full or disabled — sections still toggle for this session */
  }
}

/** Forgets which sections were open in every course. */
export function clearCourseMemory(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}