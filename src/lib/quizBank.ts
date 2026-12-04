/**
 * The answer bank: what the app has learned about questions it has already seen.
 *
 * Moodle only reveals an answer key in a finished attempt's review, so a bank is
 * the only way that knowledge survives the quiz it came from. Entries are keyed
 * by the *wording* of the question, not by quiz id, because the same question
 * turns up in the next pertemuan and the next class under a new quiz id.
 *
 * The key is stored as option **text**, never as a letter: options are shuffled
 * between attempts, so a letter means a different answer each time. `quizBank.ts`
 * therefore hands a sheet of text answers to `applySheet`, which resolves them
 * against the options the current attempt is actually showing.
 */

import { cachePeek, cacheStore } from "./api";
import {
  SHEET_FORMAT,
  SHEET_VERSION,
  FUZZY_MIN,
  normStem,
  stemSimilarity,
  type QuizSheet,
  type SheetQuestion,
  type SheetAnswer,
} from "./quizExport";

export const BANK_KEY = "quiz-bank";
export const BANK_VERSION = 1;

export type BankEntry = {
  /** Normalised stem — the identity of the question. */
  key: string;
  /** The stem as last seen, for display. */
  stem: string;
  type: string;
  multiple: boolean;
  /** Option texts, in the order the source attempt showed them. */
  options: string[];
  /** Correct option texts. Never letters. */
  correct: string[];
  /** Which quiz taught it, for the "where did this come from" line. */
  quiz?: string;
  /** Last time this entry was confirmed by a review. */
  seen: number;
};

export type Bank = {
  version: number;
  updated: number;
  entries: Record<string, BankEntry>;
};

export function emptyBank(): Bank {
  return { version: BANK_VERSION, updated: Date.now(), entries: {} };
}

export async function loadBank(): Promise<Bank> {
  const raw = await cachePeek<Bank>(BANK_KEY);
  if (!raw || typeof raw !== "object" || !raw.entries) return emptyBank();
  return { version: BANK_VERSION, updated: raw.updated ?? 0, entries: raw.entries };
}

export async function saveBank(bank: Bank): Promise<void> {
  bank.updated = Date.now();
  await cacheStore<Bank>(BANK_KEY, bank);
}

/** How many questions the bank can answer, at a glance. */
export function bankSize(bank: Bank): number {
  return Object.keys(bank.entries).length;
}

/* ------------------------------------------------------------------- absorb */

/** Letters ("a", "b") → the option text they pointed at in that sheet. */
function keyTexts(question: SheetQuestion, value: SheetAnswer | undefined): string[] {
  if (value === null || value === undefined) return [];
  const tokens = Array.isArray(value) ? value : [value];
  const options = question.options ?? [];
  const out: string[] = [];
  for (const token of tokens) {
    const text = String(token);
    const byKey = options.find((o) => o.key.toLowerCase() === text.toLowerCase());
    const byText = options.find((o) => normStem(o.text) === normStem(text));
    const hit = byKey ?? byText;
    const resolved = hit ? hit.text : byText ? byText.text : text;
    if (resolved && !out.includes(resolved)) out.push(resolved);
  }
  return out;
}

/**
 * The entries a sheet can teach.
 *
 * Only reviewed sheets carry `correct`, so an export taken mid-attempt teaches
 * nothing — which is right: the app should never record a guess as a key.
 */
export function entriesFromSheet(sheet: QuizSheet): BankEntry[] {
  const out: BankEntry[] = [];
  for (const q of sheet.questions) {
    if (!q.correct) continue;
    const options = (q.options ?? []).map((o) => o.text);
    const correct = keyTexts(q, q.correct);
    if (!correct.length || options.length === 0) continue;
    // The key must actually name options in this sheet, or it is unusable.
    if (!correct.every((c) => options.some((o) => normStem(o) === normStem(c)))) continue;

    out.push({
      key: q.stem_key ?? normStem(q.stem),
      stem: q.stem,
      type: q.type,
      multiple: q.multiple === true,
      options,
      correct,
      quiz: sheet.quiz?.name,
      seen: Date.now(),
    });
  }
  return out;
}

export type AbsorbResult = { added: number; updated: number; skipped: number };

/** Merges a reviewed sheet into the bank and writes it back. */
export async function absorbSheet(sheet: QuizSheet): Promise<AbsorbResult> {
  const learned = entriesFromSheet(sheet);
  const result: AbsorbResult = { added: 0, updated: 0, skipped: sheet.questions.length - learned.length };
  if (learned.length === 0) return result;

  const bank = await loadBank();
  for (const entry of learned) {
    const before = bank.entries[entry.key];
    if (before) {
      // Keep the freshest wording, but never let a key get dropped for a blank.
      bank.entries[entry.key] = { ...before, ...entry };
      result.updated++;
    } else {
      bank.entries[entry.key] = entry;
      result.added++;
    }
  }
  await saveBank(bank);
  return result;
}

/* --------------------------------------------------------------------- fill */

/**
 * Turns the bank into a sheet of text answers.
 *
 * Only `stem` + `answer` + `options` matter: `applySheet` matches the wording and
 * then resolves each text against the live options, so shuffled order does not
 * matter and options that no longer exist are reported rather than picked.
 *
 * The sheet carries no `slot` and no `number`. Those are positions in the
 * attempt the sheet came from, and the bank's whole purpose is the same
 * question turning up in a later quiz under a new id and a new order — so any
 * position written here would be invented, and `applySheet` would be tempted to
 * trust it. Matching by wording is the only honest answer.
 *
 * `currentStems` narrows the list to questions this attempt actually asks. The
 * bank is shared across every quiz, so without it a 40-question attempt would be
 * told about 300 unrelated questions it never asked.
 */
export function bankToSheet(
  bank: Bank,
  quizName = "Answer bank",
  currentStems?: string[]
): QuizSheet {
  const keys = (currentStems ?? []).map(normStem).filter(Boolean);
  const all = Object.values(bank.entries);
  const usable = keys.length
    ? all.filter(
        (e) => keys.includes(e.key) || keys.some((k) => stemSimilarity(k, e.key) >= FUZZY_MIN)
      )
    : all;

  // Sorted only so the file is stable to read and diff; the order is not a slot.
  const questions: SheetQuestion[] = usable
    .sort((a, b) => a.stem.localeCompare(b.stem))
    .map((entry) => ({
      type: entry.type,
      ...(entry.multiple ? { multiple: true } : {}),
      stem: entry.stem,
      stem_key: entry.key,
      options: entry.options.map((text, n) => ({
        key: "abcdefghijklmnopqrstuvwxyz"[n] ?? String(n + 1),
        value: String(n),
        text,
      })),
      answer: entry.multiple ? entry.correct : entry.correct[0],
    }));

  return {
    format: SHEET_FORMAT,
    version: SHEET_VERSION,
    exported_at: new Date().toISOString(),
    quiz: { name: quizName },
    question_count: questions.length,
    questions,
  };
}