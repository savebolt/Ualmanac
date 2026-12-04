/** Small formatting helpers shared across pages. */

export function fmtDate(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function fmtDateShort(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function fmtTime(ts?: number): string {
  if (!ts) return "";
  return new Date(ts * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function fmtDateTime(ts?: number): string {
  if (!ts) return "—";
  return `${fmtDate(ts)} · ${fmtTime(ts)}`;
}

/**
 * A Moodle display name that is safe to print.
 *
 * Moodle assembles names from its `fullnamedisplay` language string. When that
 * string is missing — as it is on this site — the web service answers with the
 * literal placeholder as the name: the tag `[[fullnamedisplay]]`, brackets and
 * all. It reaches us through the profile call, comment threads and forum posts,
 * and it is never a name a person should see, so it counts as no value and the
 * caller's fallback takes over. Placeholder does not mean the account is
 * nameless: `firstname`/`lastname` still arrive intact.
 */
export function personName(value?: string | null, fallback = ""): string {
  const name = (value ?? "").trim();
  if (!name || /^\[\[.*\]\]$/.test(name)) return fallback;
  return name;
}

/**
 * Turns an unknown rejection into readable text.
 *
 * A Tauri `invoke` rejection is a serialised error object, not an `Error`, so
 * `String(e)` renders `[object Object]`. This reads the fields it actually
 * carries, and falls back to JSON rather than to that useless string.
 */
export function errorText(e: unknown): string {
  if (typeof e === "string") return e || "Something went wrong.";
  if (e instanceof Error) return e.message || "Something went wrong.";
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    if (typeof o.message === "string" && o.message) return o.message;
    if (typeof o.error === "string" && o.error) return o.error;
    try {
      const json = JSON.stringify(e);
      if (json && json !== "{}") return json;
    } catch {
      /* cyclic or otherwise unserialisable — fall through */
    }
  }
  if (e === null || e === undefined) return "Something went wrong.";
  const raw = String(e);
  return raw === "[object Object]" ? "Something went wrong." : raw;
}

/** Epoch seconds → value for <input type="datetime-local">. */
export function toLocalInput(ts: number): string {
  const d = new Date(ts * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Compact "how long ago" label, for recency-ordered lists. */
export function fmtRelative(ts?: number, now = Date.now()): string {
  if (!ts) return "";
  const secs = Math.max(0, Math.floor(now / 1000) - ts);
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return fmtDateShort(ts);
}

export function fmtBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n < 10 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

/** Strips HTML tags + entities from Moodle summary fields. */
export function stripHtml(html?: string): string {
  if (!html) return "";
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Turns a Moodle modname into a human label + tone. */
export type ModuleTone = "accent" | "info" | "warn" | "success" | "neutral" | "danger";

export function moduleMeta(modname: string): { label: string; tone: ModuleTone } {
  switch (modname) {
    case "assign":
      return { label: "Assignment", tone: "warn" };
    case "quiz":
      return { label: "Quiz", tone: "danger" };
    case "resource":
      return { label: "File", tone: "info" };
    case "folder":
      return { label: "Folder", tone: "info" };
    case "url":
      return { label: "Link", tone: "accent" };
    case "forum":
      return { label: "Forum", tone: "success" };
    case "page":
      return { label: "Page", tone: "neutral" };
    case "book":
      return { label: "Book", tone: "accent" };
    case "label":
      return { label: "Note", tone: "neutral" };
    case "attendance":
      return { label: "Attendance", tone: "accent" };
    case "choice":
      return { label: "Choice", tone: "warn" };
    case "feedback":
      return { label: "Feedback", tone: "warn" };
    case "lesson":
      return { label: "Lesson", tone: "accent" };
    case "scorm":
      return { label: "SCORM", tone: "info" };
    case "h5pactivity":
      return { label: "H5P", tone: "info" };
    case "wiki":
      return { label: "Wiki", tone: "neutral" };
    case "glossary":
      return { label: "Glossary", tone: "neutral" };
    default:
      return { label: modname, tone: "neutral" };
  }
}

/* ------------------------------------------------------- course naming */

export type ParsedCourse = {
  year: number | null;
  term: "Ganjil" | "Genap" | null;
  /** Stable key for grouping, e.g. "2024-Ganjil". */
  termKey: string;
  /** Display label, e.g. "2024 Ganjil". */
  termLabel: string;
  /** Course name with the term prefix stripped. */
  name: string;
};

/**
 * UPNVJ Moodle prefixes every course with its term:
 *   "2024 Ganjil | Konsep Basis Data"
 * Splitting it out lets the UI group by semester and show a clean title.
 */
export function parseCourse(fullname: string): ParsedCourse {
  const m = /^(\d{4})\s+(Ganjil|Genap)\s*\|\s*(.+)$/.exec(fullname ?? "");
  if (!m) {
    return {
      year: null,
      term: null,
      termKey: "other",
      termLabel: "Other",
      name: (fullname ?? "").trim(),
    };
  }
  return {
    year: Number(m[1]),
    term: m[2] as "Ganjil" | "Genap",
    termKey: `${m[1]}-${m[2]}`,
    termLabel: `${m[1]} ${m[2]}`,
    name: m[3].trim(),
  };
}

/**
 * Sort weight for a term. Newer years first; within a year, Genap (even
 * semester) comes after Ganjil (odd), so it sorts higher when descending.
 */
export function termSortValue(parsed: ParsedCourse): number {
  if (parsed.year === null) return -1;
  return parsed.year * 10 + (parsed.term === "Genap" ? 2 : 1);
}

/* --------------------------------------------------------- completion */

export type CompletionState = "none" | "incomplete" | "complete" | "failed";

/** Reads Moodle's `completiondata.state` (0 incomplete, 1 complete, 2/3 pass/fail). */
export function completionState(module: {
  completion?: number;
  completiondata?: { state?: number; hascompletion?: boolean } | null;
}): CompletionState {
  const cd = module.completiondata;
  if (!cd?.hascompletion) return "none";
  switch (cd.state) {
    case 1:
    case 2:
      return "complete";
    case 3:
      return "failed";
    default:
      return "incomplete";
  }
}

/** Pulls a labelled date (e.g. "Due:") out of a module's `dates` array. */
export function moduleDate(
  module: { dates?: Array<{ label?: string; timestamp?: number }> } | null | undefined,
  label: string,
): number | undefined {
  const hit = module?.dates?.find((d) => (d.label ?? "").toLowerCase().startsWith(label.toLowerCase()));
  return hit?.timestamp;
}
