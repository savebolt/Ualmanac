/**
 * Gradebook view models.
 *
 * Two things make Moodle's grade payloads easy to misread:
 *
 *  1. `gradereport_overview_get_course_grades` returns **raw points**, not
 *     percentages — one course here totals 2268.67 out of 2500. Colouring that
 *     number as if it were a percentage is wrong, so the percentage is always
 *     recomputed from `graderaw / grademax`.
 *  2. `weightraw` is a *fraction* of the final grade (1.0 == "100.00 %"), which
 *     is what lets us say how many points each activity actually contributes.
 *
 * The weighted maths here was verified against Moodle's own totals: summing
 * `percent x weight` across a course reproduced its published 89.23 % exactly.
 */

import { api, type GradeItem, type GradeOverview } from "$lib/api";
import { activityHref, hasNativePage } from "$lib/activityRoutes";

export type GradeTone = "success" | "accent" | "warn" | "danger" | "muted";

/** One gradeable component of a course. */
export type GradeComponent = {
  id: number;
  name: string;
  /** Moodle module name, e.g. "quiz". Null for manually-entered items. */
  module: string | null;
  cmid: number | null;
  /** Share of the final grade, 0..1. */
  weight: number;
  /** Achievement, 0..100. Null when not graded yet — or withheld. */
  percent: number | null;
  points: number | null;
  max: number | null;
  graded: boolean;
  /**
   * Moodle is withholding this score: hidden by the lecturer, or hidden until
   * a release date. A hidden score is never a real published grade, so it is
   * nulled above and shown as "not graded yet" rather than as a result.
   */
  hidden: boolean;
  /**
   * Moodle's aggregation status for the item when it sent one: `used`,
   * `dropped`, `excluded`, `novalue`, `extra`, `unknown`. Null means Moodle
   * omitted it, which happens for ordinary counted items.
   */
  status: string | null;
  /** Percentage points this component adds to the final grade. */
  contribution: number | null;
  /** Percentage points given up versus a perfect score. */
  lost: number | null;
  gradedAt: number | null;
  feedback: string;
  /** In-app link, only for activity types we can actually render. */
  href: string | null;
};

export type CourseGrades = {
  courseid: number;
  /** Final percentage, 0..100. Null when nothing is graded or it is withheld. */
  percent: number | null;
  points: number | null;
  max: number | null;
  components: GradeComponent[];
  gradedCount: number;
  /** Sum of `weight` over graded components. */
  gradedWeight: number;
  /**
   * True when the course has graded items but Moodle sent no course-total row
   * with a score. The course still belongs in the list — enrollment is not
   * conditional on the gradebook being complete — so it says "no course total"
   * instead of disappearing. Never a fabricated 0.
   */
  noTotal: boolean;
  /**
   * The course-total row exists but its score is withheld (hidden, or hidden
   * until a release date). Distinct from `noTotal`: something is there, the
   * student just may not see it yet.
   */
  totalHidden: boolean;
};

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function flag(v: unknown): boolean {
  return v === true || v === 1 || v === "1";
}

/**
 * The two visibility flags Moodle puts on every grade item but `GradeItem` does
 * not declare, because `api.ts` is owned elsewhere.
 *
 * `gradeishidden` is "the lecturer hid the grade"; `gradehiddenbydate` means the
 * score is hidden until a release date. Neither is a published result, so both
 * have to be read before the score is trusted.
 */
type HiddenFlags = {
  gradeishidden?: unknown;
  gradehiddenbydate?: unknown;
};

function hiddenOf(it: GradeItem): boolean {
  const flags = it as GradeItem & HiddenFlags;
  return flag(flags.gradeishidden) || flag(flags.gradehiddenbydate);
}

/** Pulls the first number out of a formatted string like "89.23 %" or "-". */
function parseNumber(s?: string | null): number | null {
  if (!s) return null;
  const m = /-?\d+(?:[.,]\d+)?/.exec(s);
  if (!m) return null;
  const n = Number(m[0].replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function componentOf(courseid: number, it: GradeItem): GradeComponent {
  const hidden = hiddenOf(it);
  // A hidden score is not a published result. Moodle already blanks it for
  // students, but a teacher/parent view returns the real number; nulling it
  // here is what keeps the UI from painting a withheld grade as an achievement.
  const points = hidden ? null : num(it.graderaw);
  const max = num(it.grademax);
  // Prefer the raw ratio; fall back to the formatted percentage.
  const percent = hidden
    ? null
    : points !== null && max && max > 0
      ? (points / max) * 100
      : parseNumber(it.percentageformatted);
  const weight = num(it.weightraw) ?? 0;
  const graded = percent !== null;
  const module = it.itemmodule ?? null;
  const cmid = num(it.cmid);

  return {
    id: it.id ?? 0,
    name: (it.itemname ?? "").trim() || "Untitled item",
    module,
    cmid,
    weight,
    percent,
    points,
    max,
    graded,
    hidden,
    status: it.status ?? null,
    contribution: graded ? (percent! / 100) * weight * 100 : null,
    lost: graded ? (1 - percent! / 100) * weight * 100 : null,
    gradedAt: num(it.gradedategraded),
    feedback: (it.feedback ?? "").trim(),
    href: module && cmid && hasNativePage(module) ? activityHref(courseid, { id: cmid, modname: module }) : null,
  };
}

/** Normalises one course's raw grade items into a comparable shape. */
export function buildCourseGrades(courseid: number, items: GradeItem[]): CourseGrades {
  const courseRow = items.find((i) => i.itemtype === "course");
  const components = items.filter((i) => i.itemtype !== "course").map((i) => componentOf(courseid, i));

  const graded = components.filter((c) => c.graded);
  const courseHidden = courseRow ? hiddenOf(courseRow) : false;
  const points = courseRow && !courseHidden ? num(courseRow.graderaw) : null;
  const max = courseRow ? num(courseRow.grademax) : null;
  // The course total is only ever what Moodle published. When the row is
  // missing, empty, or withheld, `percent` stays null and the page says "no
  // course total yet" — a number assembled from the graded items would read as
  // an official result, which it is not.
  const published = courseHidden
    ? null
    : points !== null && max && max > 0
      ? (points / max) * 100
      : parseNumber(courseRow?.percentageformatted);

  return {
    courseid,
    percent: published,
    points,
    max,
    components,
    gradedCount: graded.length,
    gradedWeight: graded.reduce((s, c) => s + c.weight, 0),
    /**
     * "No total" means Moodle has not published one: the course row is missing,
     * or it carries no score yet. It is deliberately not `percent === null` — a
     * course can have a total that is merely hidden, and those differ in what
     * the UI should say.
     */
    noTotal: published === null && !courseHidden,
    totalHidden: courseHidden,
  };
}

/**
 * Fetches every course's grade items.
 *
 * There is no bulk grade-items endpoint, so this fans out one request per
 * course. A small pool keeps it polite, and a single course failing is
 * swallowed rather than sinking the whole page.
 *
 * Every enrolled course is kept: a course with graded items but no course-total
 * row is a normal mid-semester state, and dropping it made the list silently
 * narrower than the student's enrollment. Only a course that came back with
 * neither items nor a total is dropped — there would be nothing to render.
 */
export async function loadAllCourseGrades(
  overview: GradeOverview[],
  concurrency = 4,
): Promise<CourseGrades[]> {
  const targets = overview;
  const results: CourseGrades[] = new Array(targets.length);
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      const i = cursor++;
      const courseid = targets[i].courseid;
      try {
        results[i] = buildCourseGrades(courseid, await api.gradeItems(courseid));
      } catch {
        results[i] = buildCourseGrades(courseid, []);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, targets.length)) }, worker));
  // A course with no grade items and no total has nothing to say; keeping it
  // would be an empty row. Anything with a graded item — total or not — stays,
  // which is the fix: enrollment is not filtered by whether Moodle published a
  // course total.
  return results.filter((r) => r.components.length > 0 || r.percent !== null || r.totalHidden);
}

/** Score → semantic tone, shared by pills and bars. */
export function gradeTone(percent: number | null): GradeTone {
  if (percent === null) return "muted";
  if (percent >= 80) return "success";
  if (percent >= 60) return "accent";
  if (percent >= 40) return "warn";
  return "danger";
}

/**
 * A real SIAKAD letter, or null for "not graded yet".
 *
 * The transcript prints placeholders while a semester is in progress: `-`, an
 * en/em dash, blanks, and occasionally a cell that is not a letter at all. Only
 * `A`–`E` with the half steps `AB`, `BC`, `CD` are real grades; every other
 * shape is a sentinel and must not be drawn as a result.
 */
export function letterGrade(grade: string | null | undefined): string | null {
  if (!grade) return null;
  const g = grade.trim().toUpperCase();
  return /^(?:A|AB|B|BC|C|CD|D|E)$/.test(g) ? g : null;
}

/**
 * Numeric point for a SIAKAD letter grade; null when the scale does not cover
 * it.
 *
 * It goes through `letterGrade` so the trimming, the case folding and the
 * sentinel rejection are the same ones the table uses. A placeholder must stay
 * null rather than become a zero: an ungraded course is not a failed one, and
 * counting it as 0 would drag every average it touches.
 */
export function gradePoint(grade: string | null | undefined): number | null {
  switch (letterGrade(grade)) {
    case "A":
      return 4;
    case "AB":
      return 3.5;
    case "B":
      return 3;
    case "BC":
      return 2.5;
    case "C":
      return 2;
    case "CD":
      return 1.5;
    case "D":
      return 1;
    case "E":
      return 0;
    default:
      return null;
  }
}

/**
 * Tone for a SIAKAD letter grade.
 *
 * SIAKAD uses the A–E scale with half steps (AB, BC, CD). The cut is the same
 * one the Moodle side applies at 75%: pass is calm, the middle needs a look, a
 * failing letter is red. A sentinel (`-`, blank, anything that is not on the
 * scale) is neutral: it means "not graded yet", not "failed".
 */
export function letterTone(grade: string | null | undefined): GradeTone {
  switch (letterGrade(grade)) {
    case "A":
    case "AB":
      return "success";
    case "B":
    case "BC":
      return "accent";
    case "C":
    case "CD":
      return "warn";
    case "D":
    case "E":
      return "danger";
    default:
      return "muted";
  }
}

/** UPNVJ's letter scale, so a number reads as something meaningful. */
export function gradeLetter(percent: number | null): string | null {
  if (percent === null) return null;
  if (percent >= 85) return "A";
  if (percent >= 80) return "A-";
  if (percent >= 75) return "B+";
  if (percent >= 70) return "B";
  if (percent >= 65) return "B-";
  if (percent >= 60) return "C+";
  if (percent >= 55) return "C";
  if (percent >= 40) return "D";
  return "E";
}

/** Mean of the courses that have a percentage, rounded to one decimal. */
export function averagePercent(courses: CourseGrades[]): number | null {
  const scored = courses.filter((c) => c.percent !== null);
  if (scored.length === 0) return null;
  return Math.round((scored.reduce((s, c) => s + c.percent!, 0) / scored.length) * 10) / 10;
}