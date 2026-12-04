import { stripHtml } from "./format";
import type { AnswerState, AttemptQuestion } from "./quizAttempt";
import type { QuizReviewQuestion } from "./api";

/**
 * A quiz sheet: the questions of one attempt, plus the answers, as plain JSON.
 *
 * The point is to make a quiz readable and writable outside the app — read the
 * questions in any editor, fill in `answer`, load the file back. The same
 * document is therefore both the export and the import format, and
 * `answer_value` keeps the raw Moodle option id so an untouched export can be
 * loaded back with no loss.
 *
 * A sheet written from a *review* also carries `correct` and `mark`, which is
 * what makes the answer bank possible: the same document can teach the app the
 * key for a question it will meet again in another attempt.
 */
export const SHEET_FORMAT = "leads-quiz-sheet";
export const SHEET_VERSION = 1;

export type SheetOption = { key: string; value: string; text: string };
export type SheetAnswer = string | string[] | null;

export type SheetQuestion = {
  /**
   * The attempt's question number and slot. Absent on a bank sheet: the bank is
   * keyed on wording, and its entries have no position in the attempt they will
   * later be applied to.
   */
  number?: string;
  slot?: number;
  type: string;
  multiple?: boolean;
  /** Plain text, for reading and for matching. */
  stem: string;
  /** Normalised stem — lowercase, punctuation stripped. Used to match. */
  stem_key?: string;
  stem_html?: string;
  options?: SheetOption[];
  /** Edit this: an option letter such as "a", an array for multi, or essay text. */
  answer: SheetAnswer;
  /** The raw value submitted to Moodle, so an unedited export round-trips. */
  answer_value?: SheetAnswer;
  /**
   * The key, as letters into `options`. Only present when the sheet came from a
   * review, and only for question types that have one.
   */
  correct?: SheetAnswer;
  /** Mark earned in the reviewed attempt. Null while an essay waits. */
  mark?: number | null;
  maxmark?: number;
  flagged?: boolean;
};

export type QuizSheet = {
  format: string;
  version: number;
  exported_at: string;
  quiz: { id?: number; cmid?: number; name: string };
  course?: { id: number; name?: string };
  attempt?: { id: number; number?: number };
  question_count: number;
  questions: SheetQuestion[];
};

export type SheetSource = {
  quiz: { id?: number; cmid?: number; name: string };
  course?: { id: number; name?: string };
  attempt?: { id: number; number?: number };
  questions: AttemptQuestion[];
  answers: AnswerState;
};

/** The picked option's letter, which is what a human wants to edit. */
function choiceLetter(q: AttemptQuestion, value: string | undefined): string | null {
  if (!value || value === "-1") return null;
  return q.options.find((o) => o.value === value)?.key ?? null;
}

/* ------------------------------------------------------------- normalising */

/**
 * A stem, reduced to what actually identifies the question.
 *
 * Punctuation, capitals and spacing all change between one render and the next
 * — `…` versus `...`, a non-breaking space before `?` — so nothing that matches
 * stems may depend on them. Letters and digits stay, everything else becomes a
 * single space.
 */
export function normStem(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Dice coefficient over character bigrams, 0…1. */
export function stemSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;

  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }

  let hits = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const n = counts.get(g) ?? 0;
    if (n > 0) {
      counts.set(g, n - 1);
      hits++;
    }
  }
  return (2 * hits) / (a.length - 1 + (b.length - 1));
}

/** Anything at or above this is "the same question, reworded slightly". */
export const FUZZY_MIN = 0.9;
/** The winner must lead the runner-up by this much, or the match is a guess. */
export const FUZZY_LEAD = 0.03;

/* ------------------------------------------------------------------- build */

export function buildSheet(source: SheetSource): QuizSheet {
  const questions: SheetQuestion[] = source.questions.map((q) => {
    const stem = stripHtml(q.stemHtml);
    const entry: SheetQuestion = {
      number: q.number,
      slot: q.slot,
      type: q.type,
      stem,
      stem_key: normStem(stem),
      answer: null,
    };

    if (q.kind === "choice") {
      entry.multiple = q.multiple;
      if (q.stemHtml) entry.stem_html = q.stemHtml;
      entry.options = q.options.map((o) => ({ key: o.key, value: o.value, text: o.text }));

      if (q.multiple) {
        const picked = source.answers.multiple[q.slot] ?? [];
        entry.answer = picked
          .map((v) => choiceLetter(q, v))
          .filter((k): k is string => k !== null);
        if (entry.answer.length === 0) entry.answer = null;
        entry.answer_value = picked.length ? [...picked] : null;
      } else {
        const picked = source.answers.choice[q.slot];
        entry.answer = choiceLetter(q, picked);
        entry.answer_value = entry.answer ? picked ?? null : null;
      }
    } else if (q.kind === "essay") {
      const text = source.answers.text[q.slot] ?? "";
      entry.answer = text.trim() ? text : null;
      if (q.stemHtml) entry.stem_html = q.stemHtml;
    } else {
      if (q.stemHtml) entry.stem_html = q.stemHtml;
    }

    if (source.answers.flagged[q.slot]) entry.flagged = true;
    return entry;
  });

  return {
    format: SHEET_FORMAT,
    version: SHEET_VERSION,
    exported_at: new Date().toISOString(),
    quiz: source.quiz,
    ...(source.course ? { course: source.course } : {}),
    ...(source.attempt ? { attempt: source.attempt } : {}),
    question_count: questions.length,
    questions,
  };
}

/**
 * Builds a sheet from a reviewed attempt: questions, what was answered, the key
 * and the marks.
 *
 * This is the only place a correct answer ever reaches the app — Moodle hides
 * the key until an attempt is finished and review is released.
 */
export function buildReviewSheet(input: {
  quiz: { id?: number; cmid?: number; name: string };
  course?: { id: number; name?: string };
  attempt?: { id: number; number?: number };
  questions: QuizReviewQuestion[];
  /** Parsed bodies, keyed by slot — see `parseReviewQuestion`. */
  parsed: Map<number, ReviewParsed>;
}): QuizSheet {
  const sorted = [...input.questions].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));

  const questions: SheetQuestion[] = sorted.map((raw) => {
    const body = input.parsed.get(raw.slot);
    const stem = body?.stem ?? "";
    const type = raw.type ?? "";
    const entry: SheetQuestion = {
      number: raw.number ?? String(raw.slot ?? ""),
      slot: raw.slot ?? 0,
      type,
      stem,
      stem_key: normStem(stem),
      answer: null,
    };
    if (body?.stemHtml) entry.stem_html = body.stemHtml;

    if (raw.maxmark !== undefined) entry.maxmark = raw.maxmark;
    const mark = raw.mark === null || raw.mark === undefined ? NaN : Number(raw.mark);
    entry.mark = Number.isFinite(mark) ? mark : null;

    if (body && body.options.length > 0) {
      entry.multiple = body.multiple;
      entry.options = body.options.map((o, i) => ({
        key: LETTER_KEYS[i] ?? String(i + 1),
        value: String(i),
        text: o.text,
      }));

      const letterOf = (text: string): string | null => {
        const i = body.options.findIndex((o) => o.text === text);
        return i >= 0 ? LETTER_KEYS[i] ?? String(i + 1) : null;
      };

      const chosen = body.chosenText
        .map(letterOf)
        .filter((k): k is string => k !== null);
      if (chosen.length > 0) {
        entry.answer = body.multiple ? chosen : chosen[0];
      }
      if (body.multiple) entry.answer_value = null;

      const key = body.correctText
        .map(letterOf)
        .filter((k): k is string => k !== null);
      if (key.length > 0) {
        entry.correct = body.multiple ? key : key[0];
      }
    } else if (body && body.essayText.trim()) {
      entry.answer = body.essayText;
    }

    if (raw.flagged) entry.flagged = true;
    return entry;
  });

  return {
    format: SHEET_FORMAT,
    version: SHEET_VERSION,
    exported_at: new Date().toISOString(),
    quiz: input.quiz,
    ...(input.course ? { course: input.course } : {}),
    ...(input.attempt ? { attempt: input.attempt } : {}),
    question_count: questions.length,
    questions,
  };
}

const LETTER_KEYS = "abcdefghijklmnopqrstuvwxyz".split("");

export function serializeSheet(sheet: QuizSheet): string {
  return `${JSON.stringify(sheet, null, 2)}\n`;
}

/* ------------------------------------------------------------------ review */

export type ReviewOption = { text: string; correct: boolean; chosen: boolean };

export type ReviewParsed = {
  stemHtml: string;
  stem: string;
  options: ReviewOption[];
  multiple: boolean;
  /** Option texts carrying `.correct`, or the `div.rightanswer` fallback. */
  correctText: string[];
  /** Option texts the student picked, right or wrong. */
  chosenText: string[];
  essayText: string;
};

/** `The correct answer is: …` → `…`; also handles the `: ` variants. */
function stripRightAnswer(text: string): string {
  return text.replace(/^\s*(the\s+)?correct answer(s)? (is|are)\s*:\s*/i, "").trim();
}

/**
 * Reads one review fragment for what a sheet needs: the stem, the options, what
 * was picked and what was right.
 *
 * Review HTML is the same markup as a live attempt with the inputs disabled, so
 * the option rows are still `.answer > div.rN`; the difference is that Moodle
 * adds `correct` / `incorrect` to the rows and a `div.rightanswer` beneath. That
 * is the only answer key the site ever renders — the JSON `rightanswer` field is
 * always empty on 3.11.
 */
export function parseReviewQuestion(raw: QuizReviewQuestion): ReviewParsed {
  const empty: ReviewParsed = {
    stemHtml: "",
    stem: "",
    options: [],
    multiple: false,
    correctText: [],
    chosenText: [],
    essayText: "",
  };
  if (!raw.html || typeof DOMParser === "undefined") return empty;

  const doc = new DOMParser().parseFromString(raw.html, "text/html");
  const root = doc.querySelector(".que") ?? doc.body;

  const stemEl = root.querySelector(".qtext") ?? root.querySelector(".formulation");
  const stemHtml = stemEl?.innerHTML?.trim() ?? "";

  const rows = [...root.querySelectorAll(".answer > div")];
  const options: ReviewOption[] = [];
  for (const row of rows) {
    const label =
      row.querySelector(".flex-fill") ??
      row.querySelector("[data-region='answer-label']") ??
      row;
    const text = stripHtml(label.innerHTML ?? "");
    // The hidden "-1" clear control is a button, not an option.
    if (!text || /^clear (my )?choice$/i.test(text)) continue;
    const classes = (row.getAttribute("class") ?? "").split(/\s+/);
    const input = row.querySelector("input");
    const chosen =
      input?.hasAttribute("checked") === true || classes.includes("incorrect");
    options.push({ text, correct: classes.includes("correct"), chosen });
  }

  const multiple = [...root.querySelectorAll("input[name$='_answer']")].some(
    (el) => el.getAttribute("type") === "checkbox"
  );

  let correctText = options.filter((o) => o.correct).map((o) => o.text);
  if (correctText.length === 0) {
    const fallback = root.querySelector(".rightanswer")?.textContent ?? "";
    const plain = stripRightAnswer(fallback);
    // A multi-answer key is rendered separated by "; ".
    if (plain) correctText = plain.split(/\s*;\s*/).filter(Boolean);
  }

  const essayEl = root.querySelector(".qtype_essay_response");
  const essayText = essayEl ? stripHtml(essayEl.innerHTML ?? "") : "";

  return {
    stemHtml,
    stem: stripHtml(stemHtml),
    options,
    multiple,
    correctText,
    chosenText: options.filter((o) => o.chosen).map((o) => o.text),
    essayText,
  };
}

/* ------------------------------------------------------------------ import */

export type SheetMatch = {
  slot: number;
  number: string;
  via: "slot" | "stem" | "fuzzy";
  score: number;
  sheetStem: string;
  questionStem: string;
};

export type SheetMiss = {
  key: string;
  stem: string;
  reason: "missing" | "ambiguous";
  /** For an ambiguous stem: what it nearly matched. */
  near?: string;
  score?: number;
};

export type SheetApply = {
  /** State to adopt: the previous answers with the sheet merged in. */
  answers: AnswerState;
  /** Slots whose value actually differs from before. */
  changed: number[];
  applied: number;
  cleared: number;
  /** Human-readable notes about entries that could not be used. */
  problems: string[];
  /** Every sheet entry that landed on a question. */
  matches: SheetMatch[];
  /** The subset matched by wording rather than position. */
  fuzzy: SheetMatch[];
  /** Entries that found nothing, or found too much. */
  misses: SheetMiss[];
};

type Resolution = { value: string } | { clear: true } | { problem: string };

/** Option text, compared the way stems are compared. */
function optionIndex(q: AttemptQuestion, text: string): number {
  const t = normStem(text);
  if (!t) return -1;
  return q.options.findIndex((o) => normStem(o.text) === t);
}

/**
 * Resolves one answer token against the current question's options.
 *
 * Order matters, and it is the whole point of the format:
 *   1. the sheet's own option table, so a letter from a *different* attempt
 *      becomes that option's text and is then found again in this attempt —
 *      options are shown in a shuffled order, so a letter alone would be wrong;
 *   2. Moodle's option id, exact, which is stable for the same question;
 *   3. the option text;
 *   4. the letter, as a last resort for a hand-written file.
 */
function resolveOption(
  q: AttemptQuestion,
  token: string,
  sheetOptions?: SheetOption[]
): Resolution {
  const t = token.trim();
  if (!t || t === "-1") return { clear: true };

  if (sheetOptions?.length) {
    const own = sheetOptions.find((o) => o.key.toLowerCase() === t.toLowerCase());
    if (own) {
      const byText = optionIndex(q, own.text);
      if (byText >= 0) return { value: q.options[byText].value };
      const byValue = q.options.find((o) => o.value === own.value);
      if (byValue) return { value: byValue.value };
    }
  }

  const byValue = q.options.find((o) => o.value === t);
  if (byValue) return { value: byValue.value };

  const byText = optionIndex(q, t);
  if (byText >= 0) return { value: q.options[byText].value };

  const byKey = q.options.find((o) => o.key.toLowerCase() === t.toLowerCase());
  if (byKey) return { value: byKey.value };

  const keys = q.options.map((o) => o.key).join(", ");
  return { problem: `"${t}" is not one of the options (${keys})` };
}

function asToken(raw: unknown): string | null {
  if (typeof raw === "string") return raw;
  if (typeof raw === "number") return String(raw);
  return null;
}

function asOptionList(raw: unknown): SheetOption[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SheetOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const key = asToken(o.key);
    const text = asToken(o.text);
    if (key === null || text === null) continue;
    out.push({ key, value: asToken(o.value) ?? "", text });
  }
  return out.length ? out : undefined;
}

type Entry = {
  key: string;
  body: Record<string, unknown>;
  slot: number | null;
  stem: string;
  stemKey: string;
  options?: SheetOption[];
};

/** One question, ranked against a sheet entry's wording. */
type Candidate = { q: AttemptQuestion; score: number; sheetStem: string; questionStem: string };

function stemOf(q: AttemptQuestion): string {
  return stripHtml(q.stemHtml);
}

/**
 * Finds the question a sheet entry belongs to.
 *
 * Position first, but only when the wording agrees exactly — a sheet from
 * another quiz has the same slot numbers and completely different questions,
 * and silently filling those would be worse than refusing. Then exact
 * normalised wording, then a close match, which must also be clearly ahead of
 * its runner-up. An ambiguous match is reported, never guessed at.
 */
function matchEntry(
  entry: Entry,
  questions: AttemptQuestion[],
  taken: Set<number>
): { q: AttemptQuestion; via: SheetMatch["via"]; score: number } | { miss: SheetMiss } {
  const free = questions.filter((q) => !taken.has(q.slot));
  const wantKey = entry.stemKey;

  if (entry.slot !== null) {
    const bySlot =
      free.find((q) => q.slot === entry.slot) ??
      free.find((q) => q.number === String(entry.slot));
    if (bySlot) {
      // Exact wording only. An exact stem already matches on the wording path
      // below, so the slot path's real job is only to disambiguate *duplicate*
      // stems within one attempt. Anything short of exact agreement (a sheet
      // whose slots belong to a different quiz, or to the bank's alphabetical
      // order) means the slot is a different rendering and must not be used:
      // near-identical questions — "jaringan epitel" versus "jaringan ikat" —
      // score 0.898, and with a shared option set the wrong fill is invisible.
      const agree = wantKey ? stemSimilarity(wantKey, normStem(stemOf(bySlot))) : 1;
      if (!wantKey || agree === 1) {
        return { q: bySlot, via: "slot", score: 1 };
      }
    }
  }

  if (wantKey) {
    const exact = free.filter((q) => normStem(stemOf(q)) === wantKey);
    if (exact.length === 1) return { q: exact[0], via: "stem", score: 1 };
    if (exact.length > 1) {
      return {
        miss: {
          key: entry.key,
          stem: entry.stem,
          reason: "ambiguous",
          near: `${exact.length} questions share this wording`,
          score: 1,
        },
      };
    }

    const ranked: Candidate[] = free
      .map((q) => ({
        q,
        score: stemSimilarity(wantKey, normStem(stemOf(q))),
        sheetStem: entry.stem,
        questionStem: stemOf(q),
      }))
      .sort((a, b) => b.score - a.score);

    const best = ranked[0];
    const second = ranked[1]?.score ?? 0;
    if (best && best.score >= FUZZY_MIN && best.score - second >= FUZZY_LEAD) {
      return { q: best.q, via: "fuzzy", score: best.score };
    }
    if (best && best.score >= FUZZY_MIN) {
      return {
        miss: {
          key: entry.key,
          stem: entry.stem,
          reason: "ambiguous",
          near: `question ${best.q.number}`,
          score: best.score,
        },
      };
    }
    return {
      miss: {
        key: entry.key,
        stem: entry.stem,
        reason: "missing",
        near: best && best.score > 0.5 ? `closest was question ${best.q.number}` : undefined,
        score: best?.score,
      },
    };
  }

  return { miss: { key: entry.key, stem: entry.stem, reason: "missing" } };
}

/**
 * Merges a loaded sheet into the current answers.
 *
 * Anything the sheet does not mention is left alone, and anything that cannot
 * be matched to a real option is reported instead of guessed at.
 */
export function applySheet(input: {
  raw: unknown;
  questions: AttemptQuestion[];
  current: AnswerState;
}): SheetApply {
  const problems: string[] = [];
  const changed: number[] = [];
  const matches: SheetMatch[] = [];
  const fuzzy: SheetMatch[] = [];
  const misses: SheetMiss[] = [];
  const taken = new Set<number>();
  let applied = 0;
  let cleared = 0;

  const answers: AnswerState = {
    choice: { ...input.current.choice },
    multiple: Object.fromEntries(
      Object.entries(input.current.multiple).map(([k, v]) => [k, [...v]])
    ),
    text: { ...input.current.text },
    flagged: { ...input.current.flagged },
  };

  const done = (): SheetApply => ({
    answers,
    changed,
    applied,
    cleared,
    problems,
    matches,
    fuzzy,
    misses,
  });

  const raw = input.raw as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") {
    problems.push("The file is not a JSON object.");
    return done();
  }

  // Accept either the exported question list or a plain number → answer map.
  const entries: Entry[] = [];
  if (Array.isArray(raw.questions)) {
    for (const item of raw.questions) {
      if (!item || typeof item !== "object") continue;
      const body = item as Record<string, unknown>;
      const slotNum = Number(body.slot ?? body.number);
      const stem = asToken(body.stem) ?? stripHtml(asToken(body.stem_html) ?? "");
      entries.push({
        key:
          body.slot !== undefined
            ? String(body.slot)
            : body.number !== undefined
              ? String(body.number)
              : stem.slice(0, 40),
        body,
        slot: Number.isFinite(slotNum) && String(body.slot ?? body.number ?? "").trim() !== ""
          ? slotNum
          : null,
        stem,
        stemKey: asToken(body.stem_key) ?? normStem(stem),
        options: asOptionList(body.options),
      });
    }
  } else if (raw.answers && typeof raw.answers === "object" && !Array.isArray(raw.answers)) {
    for (const [key, value] of Object.entries(raw.answers as Record<string, unknown>)) {
      entries.push({
        key,
        body: { answer: value },
        slot: /^\d+$/.test(key.trim()) ? Number(key) : null,
        stem: "",
        stemKey: "",
      });
    }
  }

  if (entries.length === 0) {
    problems.push(
      "No questions found. Expected the exported file, or an \"answers\" object keyed by question number."
    );
    return done();
  }

  for (const entry of entries) {
    const found = matchEntry(entry, input.questions, taken);
    if ("miss" in found) {
      misses.push(found.miss);
      problems.push(
        found.miss.reason === "ambiguous"
          ? `"${found.miss.stem.slice(0, 60)}…" matches more than one question — skipped.`
          : `No question matches "${found.miss.stem.slice(0, 60) || entry.key}".`
      );
      continue;
    }

    const { q, via, score } = found;
    taken.add(q.slot);
    const match: SheetMatch = {
      slot: q.slot,
      number: q.number,
      via,
      score,
      sheetStem: entry.stem,
      questionStem: stemOf(q),
    };
    matches.push(match);
    if (via !== "slot") fuzzy.push(match);

    const body = entry.body;

    if (typeof body.flagged === "boolean") {
      if (Boolean(answers.flagged[q.slot]) !== body.flagged) {
        answers.flagged[q.slot] = body.flagged;
        if (!changed.includes(q.slot)) changed.push(q.slot);
      }
    }

    // `answer` is the editable field; `answer_value` is the lossless fallback
    // for a sheet nobody touched, and `correct` lets a filled bank sheet apply.
    const token = body.answer ?? body.answer_value ?? body.correct;
    if (token === undefined || token === null) continue;

    if (q.kind === "choice") {
      if (q.multiple) {
        const list = Array.isArray(token) ? token : [token];
        const picked: string[] = [];
        let bad = false;
        for (const item of list) {
          const t = asToken(item);
          if (t === null) continue;
          const res = resolveOption(q, t, entry.options);
          if ("problem" in res) {
            problems.push(`Question ${q.number}: ${res.problem}`);
            bad = true;
            break;
          }
          if ("value" in res && !picked.includes(res.value)) picked.push(res.value);
        }
        if (bad) continue;
        const before = answers.multiple[q.slot] ?? [];
        const same = before.length === picked.length && before.every((v) => picked.includes(v));
        if (same) continue;
        answers.multiple[q.slot] = picked;
        applied++;
        if (!changed.includes(q.slot)) changed.push(q.slot);
      } else {
        const t = asToken(token);
        if (t === null) {
          problems.push(`Question ${q.number}: the answer must be text.`);
          continue;
        }
        const res = resolveOption(q, t, entry.options);
        if ("problem" in res) {
          problems.push(`Question ${q.number}: ${res.problem}`);
          continue;
        }
        const next = "clear" in res ? "-1" : res.value;
        const before = answers.choice[q.slot] ?? "-1";
        if (before === next) continue;
        answers.choice[q.slot] = next;
        if ("clear" in res) cleared++;
        else applied++;
        if (!changed.includes(q.slot)) changed.push(q.slot);
      }
    } else if (q.kind === "essay") {
      const t = asToken(token);
      if (t === null) {
        problems.push(`Question ${q.number}: an essay answer must be text.`);
        continue;
      }
      const next = t.trim() ? t : "";
      const before = answers.text[q.slot] ?? "";
      if (before === next) continue;
      answers.text[q.slot] = next;
      if (next) applied++;
      else cleared++;
      if (!changed.includes(q.slot)) changed.push(q.slot);
    } else if (!entry.stemKey) {
      problems.push(`Question ${q.number}: this type can't be answered from a sheet.`);
    }
  }

  return done();
}

/** `32 matched · 5 by close match · 3 not found`, for a status line. */
export function describeApply(result: SheetApply): string {
  const bits: string[] = [];
  if (result.applied > 0) bits.push(`${result.applied} answered`);
  if (result.cleared > 0) bits.push(`${result.cleared} cleared`);
  if (result.applied === 0 && result.cleared === 0) bits.push("nothing changed");

  const close = result.fuzzy.filter((m) => m.via === "fuzzy").length;
  if (close > 0) bits.push(`${close} by close match`);
  if (result.misses.length > 0) bits.push(`${result.misses.length} not found`);
  return bits.join(" · ");
}

/* ---------------------------------------------------------------- filename */

/** `LeADS — Quiz pertemuan ke 13 kelas B — attempt 1.json`, made path-safe. */
export function sheetFilename(quizName: string, attemptNumber?: number): string {
  const base = `LeADS - ${quizName}${attemptNumber ? ` - attempt ${attemptNumber}` : ""}`
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `${base || "quiz sheet"}.json`;
}