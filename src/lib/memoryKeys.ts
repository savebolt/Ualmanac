/**
 * Every key that `uiState` persists.
 *
 * Values live in one place so the vault contract
 * (`Architecture/Page memory.md`) and `scripts/statecheck.mjs` can compare the
 * document against the code. A page must not pass a raw string to `readUi` /
 * `writeUi`; it imports a builder from here instead.
 *
 * The patterns use `<id>`, `<course>` and `<cmid>` for parts that vary at
 * runtime. They are documentation-shaped on purpose: the note lists the same
 * strings, and the checker rejects a key that only exists in one of them.
 */

export const KEY_PATTERNS = [
  "calendar.filter",
  "calendar.view",
  "courses.query",
  "courses.sort",
  "courses.onlyActive",
  "courses.groupByTerm",
  "course.<id>.filter",
  "course.<id>.query",
  "grades.query",
  "grades.sort",
  "grades.onlyWeak",
  "forum.<course>.<cmid>.open",
] as const;

export type KeyPattern = (typeof KEY_PATTERNS)[number];

export const keys = {
  calendarFilter: "calendar.filter",
  calendarView: "calendar.view",

  coursesQuery: "courses.query",
  coursesSort: "courses.sort",
  coursesOnlyActive: "courses.onlyActive",
  coursesGroupByTerm: "courses.groupByTerm",

  courseFilter: (courseid: number) => `course.${courseid}.filter`,
  courseQuery: (courseid: number) => `course.${courseid}.query`,

  gradesQuery: "grades.query",
  gradesSort: "grades.sort",
  gradesOnlyWeak: "grades.onlyWeak",

  forumOpen: (courseid: number, cmid: number) => `forum.${courseid}.${cmid}.open`,
} as const;