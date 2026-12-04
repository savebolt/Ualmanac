/**
 * Reading SIAKAD's `Jadwal Pertemuan` text.
 *
 * SIAKAD prints one meeting as free text, in Indonesian, with no structure to
 * rely on: `Senin, 08:00-09:40, Lab 2` on one account, `Rabu 10.00 - 11.40
 * Ruang 302` on another. There is no schema to parse against, so this module
 * extracts only what it can prove (a day name and a time range) and keeps the
 * original line for everything else. Guessing a room out of a sentence that
 * does not have one would be worse than showing the sentence.
 */

export type ClassMeeting = {
  /** 0 = Sunday … 6 = Saturday, or `null` when no day name was found. */
  day: number | null;
  /** The day as SIAKAD wrote it, e.g. `Senin`. */
  dayLabel: string;
  /** `HH:MM`, empty when the line has no parsable range. */
  start: string;
  end: string;
  /** Everything after the day and time, with separators trimmed. */
  room: string;
  /** The line exactly as SIAKAD printed it. */
  raw: string;
};

const DAYS: Array<[RegExp, number, string]> = [
  [/\b(minggu|ahad)\b/i, 0, "Sunday"],
  [/\bsenin\b/i, 1, "Monday"],
  [/\bselasa\b/i, 2, "Tuesday"],
  [/\brabu\b/i, 3, "Wednesday"],
  [/\bkamis\b/i, 4, "Thursday"],
  [/\bjum'?at\b/i, 5, "Friday"],
  [/\bsabtu\b/i, 6, "Saturday"],
];

/** `08.00` and `8:00` both mean eight in the morning. */
function clock(hour: string, minute: string): string {
  return `${hour.padStart(2, "0")}:${minute}`;
}

/** Strips the punctuation SIAKAD leaves behind once a piece is removed. */
function trimRoom(text: string): string {
  return text
    .replace(/^[\s,;·|/\\-–—]+/, "")
    .replace(/[\s,;·|/\\-–—]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function parseMeeting(raw: string): ClassMeeting {
  const line = raw.trim();
  const meeting: ClassMeeting = {
    day: null,
    dayLabel: "",
    start: "",
    end: "",
    room: "",
    raw: line,
  };
  if (!line) return meeting;

  let rest = line;
  for (const [pattern, day, label] of DAYS) {
    const match = rest.match(pattern);
    if (!match) continue;
    meeting.day = day;
    meeting.dayLabel = label;
    // Remove only the matched word, so `Senin, …` keeps its separator until
    // the final trim instead of losing the text after it.
    rest = rest.slice(0, match.index) + " " + rest.slice((match.index ?? 0) + match[0].length);
    break;
  }

  const time = rest.match(/(\d{1,2})[.:](\d{2})\s*[-–—]\s*(\d{1,2})[.:](\d{2})/);
  if (time) {
    meeting.start = clock(time[1], time[2]);
    meeting.end = clock(time[3], time[4]);
    rest = rest.slice(0, time.index) + " " + rest.slice((time.index ?? 0) + time[0].length);
  }

  meeting.room = trimRoom(rest);
  return meeting;
}

/** `Senin, 08:00-09:40, Lab 2` → three meetings ready for a weekly view. */
export function parseMeetings(lines: string[]): ClassMeeting[] {
  return lines.map(parseMeeting).filter((m) => m.raw.length > 0);
}

const ORDER = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/**
 * Groups meetings by weekday, Monday first.
 *
 * Lines with no day name are dropped from the week: they cannot be placed on a
 * calendar honestly, and the caller still has `raw` to show elsewhere.
 */
export function byWeekday(meetings: ClassMeeting[]): Array<{ day: string; items: ClassMeeting[] }> {
  const buckets = new Map<string, ClassMeeting[]>();
  for (const meeting of meetings) {
    if (!meeting.dayLabel) continue;
    const list = buckets.get(meeting.dayLabel);
    if (list) list.push(meeting);
    else buckets.set(meeting.dayLabel, [meeting]);
  }
  return ORDER.filter((day) => buckets.has(day)).map((day) => ({
    day,
    items: (buckets.get(day) ?? []).sort((a, b) => a.start.localeCompare(b.start)),
  }));
}

/** `08:00` + `09:40` → `08:00–09:40`, or the raw line when no time parsed. */
export function meetingTime(meeting: ClassMeeting): string {
  if (!meeting.start) return "";
  return meeting.end ? `${meeting.start}–${meeting.end}` : meeting.start;
}
