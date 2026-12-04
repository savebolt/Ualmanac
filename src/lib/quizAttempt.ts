/**
 * Turns `mod_quiz_get_attempt_data` markup into something the app can drive.
 *
 * Moodle renders each question as HTML whose form field names *are* the save
 * protocol. Those names are not guessable — the prefix is the question-usage id,
 * `_answer` carries no colon while `:sequencecheck` and `:flagged` do:
 *
 *   q1081804:9_answer            value="2"
 *   q1081804:9_:sequencecheck    value="3"
 *   q1081804:9_:flagged          value="0"
 *
 * So every name is harvested from the markup rather than reconstructed. The
 * parsed options keep their Moodle `value` ids, which is what makes saving —
 * and later the JSON import — exact even when answers are shuffled.
 */

import type { QuizAttemptQuestion } from "./api";
import { sanitizeQuestionHtml } from "./quizReview";

export type AttemptOption = {
  /** Display letter, e.g. "a". */
  key: string;
  /** Moodle's option id — this is what gets submitted. */
  value: string;
  /** Option text, sanitised for rendering. */
  html: string;
  /** Plain text, for search and JSON export. */
  text: string;
  /** The "Clear my choice" radio Moodle adds once an answer is selected. */
  isClear: boolean;
};

export type AttemptKind = "choice" | "essay" | "unsupported";

export type AttemptQuestion = {
  slot: number;
  number: string;
  type: string;
  kind: AttemptKind;
  page: number;
  stemHtml: string;
  options: AttemptOption[];
  /** Radio group (single answer) or checkbox group (multiple answers). */
  multiple: boolean;
  selectName: string;
  essayName: string;
  /** Current value of the answer-format field, when the question sends one. */
  essayFormatName: string;
  essayFormatValue: string;
  sequenceCheckName: string;
  sequenceCheck: number;
  flaggedName: string;
  blockedByPrevious: boolean;
};

export type SaveField = { name: string; value: string };

export type AnswerState = {
  /** slot → option value, for single-answer questions. */
  choice: Record<number, string>;
  /** slot → option values, for checkbox questions. */
  multiple: Record<number, string[]>;
  /** slot → essay text. */
  text: Record<number, string>;
  /** slot → flagged. */
  flagged: Record<number, boolean>;
};

export function emptyAnswers(): AnswerState {
  return { choice: {}, multiple: {}, text: {}, flagged: {} };
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

function splitClassNames(el: Element): string[] {
  return (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function plainText(html: string): string {
  return sanitizeQuestionHtml(html)
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Moodle hides a helper radio at the end of a single-answer group — value `-1`,
 * `class="sr-only"`, `aria-hidden="true"` — that its own JS uses to clear the
 * selection. It is a control, not a choice, so it must not become an option row.
 */
function isHiddenControl(el: Element): boolean {
  if (el.getAttribute("aria-hidden") === "true") return true;
  const classes = splitClassNames(el);
  return classes.includes("sr-only") || classes.includes("accesshide");
}

/** Locates the element that labels an input, whatever wrapper Moodle used. */
function labelFor(doc: Document, input: Element): Element | null {
  const labelledBy = input.getAttribute("aria-labelledby");
  if (labelledBy) {
    const hit = doc.getElementById(labelledBy);
    if (hit) return hit;
  }
  const wrapper = input.closest("label");
  if (wrapper) return wrapper;
  const next = input.nextElementSibling;
  if (next && next.matches("[data-region='answer-label'], .answer-label")) return next;
  return next;
}

function readOption(doc: Document, input: Element, index: number): AttemptOption {
  const label = labelFor(doc, input);
  const body = label?.querySelector(".flex-fill, .ml-1, .answer-label-text") ?? label;
  const html = sanitizeQuestionHtml(body?.innerHTML ?? "");
  const rawKey = label?.querySelector(".answernumber")?.textContent?.trim() ?? "";
  const key = rawKey.replace(/[.\s]+$/, "") || LETTERS[index] || String(index + 1);
  const text = plainText(html);
  const value = input.getAttribute("value") ?? "";
  return {
    key,
    value,
    html,
    text,
    isClear: value === "-1" || /^clear (my )?choice$/i.test(text),
  };
}

/** Parses one question record from the web service. */
export function parseAttemptQuestion(raw: QuizAttemptQuestion): AttemptQuestion {
  const doc = new DOMParser().parseFromString(raw.html ?? "", "text/html");
  const root = doc.querySelector(".que") ?? doc.body;

  const inputs = [...root.querySelectorAll("input[name]")];
  const textareas = [...root.querySelectorAll("textarea[name]")];

  const seqInput = inputs.find((i) => (i.getAttribute("name") ?? "").endsWith(":sequencecheck"));
  const seqName = seqInput?.getAttribute("name") ?? "";
  /** `q<usageid>:<slot>_` — the prefix every field of this question shares. */
  const prefix = seqName.endsWith(":sequencecheck")
    ? seqName.slice(0, -":sequencecheck".length)
    : "";
  const flagInput = inputs.find(
    (i) => (i.getAttribute("name") ?? "").endsWith(":flagged") && i.getAttribute("type") === "hidden"
  );

  const stemEl = root.querySelector(".qtext") ?? root.querySelector(".formulation");
  const stemHtml = sanitizeQuestionHtml(stemEl?.innerHTML ?? "");

  // One radio/checkbox group per question on this site; group by name so a
  // multi-answer question still collapses onto a single select name.
  const selectable = inputs.filter((i) => {
    const name = i.getAttribute("name") ?? "";
    if (!name.endsWith("_answer")) return false;
    if (isHiddenControl(i)) return false;
    const type = i.getAttribute("type");
    return type === "radio" || type === "checkbox";
  });
  const selectName = selectable[0]?.getAttribute("name") ?? "";
  const multiple = selectable.some((i) => i.getAttribute("type") === "checkbox");
  const options = selectable.map((input, index) => readOption(doc, input, index));

  const essayField =
    textareas.find((t) => (t.getAttribute("name") ?? "").endsWith("_answer")) ?? null;
  // A review render swaps the textarea for a read-only div, so an essay in
  // history has no field to harvest. The name still follows from the sequence
  // check's prefix, which is the one part present in every rendering.
  const essayName =
    essayField?.getAttribute("name") ??
    (raw.type === "essay" && prefix ? `${prefix}answer` : "");
  const essayFormat =
    [...root.querySelectorAll("input[name], select[name]")].find((el) =>
      (el.getAttribute("name") ?? "").endsWith("_answerformat")
    ) ?? null;

  const declaredType = raw.type ?? "";
  let kind: AttemptKind = "unsupported";
  if (options.length > 0 && selectName) kind = "choice";
  else if (essayName) kind = "essay";

  return {
    slot: raw.slot ?? 0,
    number: raw.number ?? String(raw.slot ?? ""),
    type: declaredType,
    kind,
    page: raw.page ?? 0,
    stemHtml,
    options,
    multiple,
    selectName,
    essayName,
    essayFormatName: essayFormat?.getAttribute("name") ?? "",
    essayFormatValue: essayFormat
      ? essayFormat.getAttribute("value") ??
        (essayFormat as HTMLSelectElement).value ??
        "1"
      : "",
    sequenceCheckName: seqInput?.getAttribute("name") ?? "",
    sequenceCheck: Number(seqInput?.getAttribute("value") ?? 0) || 0,
    flaggedName: flagInput?.getAttribute("name") ?? "",
    blockedByPrevious: raw.blockedbyprevious === true,
  };
}

/** Seeds answer state from what the server already has saved. */
export function seedAnswers(parsed: Array<{ raw: QuizAttemptQuestion; q: AttemptQuestion }>): AnswerState {
  const answers = emptyAnswers();

  for (const { raw, q } of parsed) {
    if (raw.flagged) answers.flagged[q.slot] = true;

    if (q.kind === "choice") {
      const html = raw.html ?? "";
      const doc = new DOMParser().parseFromString(html, "text/html");
      const checked = [
        ...doc.querySelectorAll("input[type=radio][checked], input[type=checkbox][checked]"),
      ]
        .filter((el) => el.getAttribute("name") === q.selectName && !isHiddenControl(el))
        .map((el) => el.getAttribute("value") ?? "");

      if (q.multiple) {
        if (checked.length) answers.multiple[q.slot] = checked;
      } else if (checked.length) {
        answers.choice[q.slot] = checked[0];
      } else if (typeof raw.state === "string" && raw.state !== "") {
        // no selection recorded
      }
    }

    if (q.kind === "essay" && q.essayName) {
      const doc = new DOMParser().parseFromString(raw.html ?? "", "text/html");
      const field = [...doc.querySelectorAll("textarea[name]")].find(
        (t) => t.getAttribute("name") === q.essayName
      );
      const value = field?.textContent ?? field?.getAttribute("value") ?? "";
      if (value.trim()) answers.text[q.slot] = value;
    }
  }

  return answers;
}

/** True when the question has an answer the student would call an answer. */
export function isAnswered(q: AttemptQuestion, answers: AnswerState): boolean {
  if (q.kind === "choice") {
    if (q.multiple) {
      const picked = answers.multiple[q.slot] ?? [];
      return picked.some((v) => v !== "-1");
    }
    const picked = answers.choice[q.slot];
    return picked !== undefined && picked !== "" && picked !== "-1";
  }
  if (q.kind === "essay") {
    return (answers.text[q.slot] ?? "").trim().length > 0;
  }
  return false;
}

/**
 * Builds the `data` array for `mod_quiz_process_attempt`.
 *
 * Every question contributes its sequence check, because Moodle rejects a save
 * whose check no longer matches the server — that is what stops two windows
 * from silently clobbering each other. Pass `only` to send just the questions
 * that were edited; untouched ones then keep their saved state untouched too.
 */
export function buildSaveData(
  questions: AttemptQuestion[],
  answers: AnswerState,
  only?: Set<number>
): SaveField[] {
  const data: SaveField[] = [];

  for (const q of questions) {
    if (only && !only.has(q.slot)) continue;

    if (q.sequenceCheckName) {
      data.push({ name: q.sequenceCheckName, value: String(q.sequenceCheck) });
    }
    if (q.flaggedName) {
      data.push({ name: q.flaggedName, value: answers.flagged[q.slot] ? "1" : "0" });
    }

    if (q.kind === "choice" && q.selectName) {
      if (q.multiple) {
        const picked = answers.multiple[q.slot] ?? [];
        for (const option of q.options) {
          if (picked.includes(option.value)) {
            data.push({ name: q.selectName, value: option.value });
          }
        }
      } else {
        // -1 is the value Moodle's own "Clear my choice" radio submits.
        data.push({ name: q.selectName, value: answers.choice[q.slot] ?? "-1" });
      }
    } else if (q.kind === "essay" && q.essayName) {
      data.push({ name: q.essayName, value: answers.text[q.slot] ?? "" });
      if (q.essayFormatName && q.essayFormatValue) {
        data.push({ name: q.essayFormatName, value: q.essayFormatValue });
      }
    }
  }

  return data;
}

/** mm:ss for the attempt clock; hours only when a limit really is that long. */
export function clock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}