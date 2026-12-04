/**
 * Helpers for the quiz attempt-review page.
 *
 * `mod_quiz_get_attempt_review` hands back a full Moodle page fragment per
 * question: the question itself, but also a requirejs bootstrap, a MathJax
 * loader and the flag widget. None of that belongs in the app — the review page
 * renders its own question number, state and marks — so the fragment is parsed
 * (parsing executes nothing) and the scaffolding is removed before insertion.
 *
 * What survives is exactly what a student opens a review for: the question
 * text, the answer rows, and `.outcome`, which on this site is where the answer
 * key lives. Moodle never fills the `rightanswer` JSON field here, but it does
 * render `div.rightanswer` and `.correct` rows into the markup.
 */

import type { QuizReviewQuestion } from "./api";

/** Elements that carry no meaning in a review, only page furniture. */
const DROP_SELECTORS = [
  "script",
  "style",
  "noscript",
  "link",
  "meta",
  ".accesshide", // visually-hidden labels such as "Question text"
  ".questionflag", // flag widget (and its theme sprite)
  ".im-controls", // inline teacher controls
  ".editquestion",
  ".info", // "Question 1 / Correct / Mark 2.00" — the page renders this itself
  ".history", // response-history panel
];

/**
 * Rewrites one question fragment into safe, app-renderable HTML.
 *
 * Returns an empty string when there is nothing to show, and also when the DOM
 * parser is unavailable (never in this app — it runs client-side only).
 */
export function sanitizeQuestionHtml(raw?: string): string {
  if (!raw || typeof DOMParser === "undefined") return "";

  const doc = new DOMParser().parseFromString(raw, "text/html");
  for (const selector of DROP_SELECTORS) {
    doc.querySelectorAll(selector).forEach((el) => el.remove());
  }

  // Review is read-only: strip every control the question still carries.
  doc.querySelectorAll("input, select, textarea, button").forEach((el) => el.remove());

  // Theme sprites and FontAwesome glyphs have no stylesheet behind them here.
  // The `.correct` / `.incorrect` row classes carry that meaning instead.
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") ?? "";
    if (!src || /theme\/image\.php|\/pix\//.test(src)) img.remove();
  });
  doc.querySelectorAll("i.fa, i.icon, .icon.fa").forEach((el) => el.remove());

  // Nothing in a question fragment should be able to run on load.
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of [...el.attributes]) {
      if (attr.name.startsWith("on")) el.removeAttribute(attr.name);
    }
  });

  // A stray link must never navigate the webview off the app.
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") ?? "";
    if (!/^https?:/i.test(href)) {
      a.removeAttribute("href");
      return;
    }
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noreferrer");
  });

  // Any label left without its input would only be clickable-to-nothing.
  doc.querySelectorAll("label[for]").forEach((label) => label.removeAttribute("for"));

  return doc.body.innerHTML;
}

/* ----------------------------------------------------------- state labels */

export type ReviewTone = "success" | "danger" | "warn" | "muted";

/** Moodle's grading state, in the wording a student expects. */
export function stateMeta(state?: string): { label: string; tone: ReviewTone } {
  switch (state) {
    case "gradedright":
      return { label: "Correct", tone: "success" };
    case "gradedwrong":
      return { label: "Incorrect", tone: "danger" };
    case "needsgrading":
      return { label: "Needs grading", tone: "warn" };
    case "notanswered":
      return { label: "No answer", tone: "muted" };
    case "gaveup":
      return { label: "Given up", tone: "muted" };
    default:
      return { label: state || "Unknown", tone: "muted" };
  }
}

/* -------------------------------------------------------------- numbers */

/** `mark` arrives as a string ("2.00") and is empty while ungraded. */
export function parseMark(mark?: string | number | null): number | null {
  if (mark === null || mark === undefined || mark === "") return null;
  const n = Number(mark);
  return Number.isFinite(n) ? n : null;
}

/** Trims a mark to the shortest honest form: 2 rather than 2.00, 0.5 as-is. */
export function fmtMark(n: number): string {
  const r = Math.round(n * 100) / 100;
  if (Number.isInteger(r)) return String(r);
  return r.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/** "2 / 2" or "— / 2" while an essay waits for a person. */
export function markLabel(mark?: string | number | null, maxmark?: number): string {
  const earned = parseMark(mark);
  if (maxmark === undefined || maxmark === null) {
    return earned === null ? "" : fmtMark(earned);
  }
  return `${earned === null ? "—" : fmtMark(earned)} / ${fmtMark(maxmark)}`;
}

/* -------------------------------------------------------------- summary */

export type ReviewStats = {
  total: number;
  correct: number;
  incorrect: number;
  ungraded: number;
  unanswered: number;
  /** Marks visible right now; essays awaiting grading are excluded. */
  earned: number;
  /** Marks on offer across every question in the review. */
  possible: number;
};

export function summarize(questions: QuizReviewQuestion[]): ReviewStats {
  const stats: ReviewStats = {
    total: questions.length,
    correct: 0,
    incorrect: 0,
    ungraded: 0,
    unanswered: 0,
    earned: 0,
    possible: 0,
  };

  for (const q of questions) {
    switch (q.state) {
      case "gradedright":
        stats.correct++;
        break;
      case "gradedwrong":
        stats.incorrect++;
        break;
      case "needsgrading":
        stats.ungraded++;
        break;
      case "notanswered":
      case "gaveup":
        stats.unanswered++;
        break;
    }
    const earned = parseMark(q.mark);
    if (earned !== null) stats.earned += earned;
    if (typeof q.maxmark === "number") stats.possible += q.maxmark;
  }

  return stats;
}

/** Elapsed time for a finished attempt, in minutes (0 when still open). */
export function attemptMinutes(timestart?: number, timefinish?: number): number | null {
  if (!timestart || !timefinish || timefinish < timestart) return null;
  return Math.max(1, Math.round((timefinish - timestart) / 60));
}