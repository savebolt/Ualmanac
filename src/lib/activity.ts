/**
 * Moodle activity + file metadata.
 *
 * Moodle exposes ~15 activity types and a wide mimetype range. A single
 * generic "file" glyph for all of them is the fastest way to make a materials
 * browser useless — you can't scan for "the PDF" if everything looks alike.
 * This maps each to a distinct glyph, tone, and human label.
 */

export type IconName =
  | "assignment"
  | "quiz"
  | "forum"
  | "video"
  | "audio"
  | "pdf"
  | "archive"
  | "code"
  | "image"
  | "presentation"
  | "spreadsheet"
  | "file"
  | "folder"
  | "link"
  | "book"
  | "check-circle"
  | "circle"
  | "alert";

export type Tone = "accent" | "info" | "warn" | "success" | "danger" | "neutral" | "muted";

export type ActivityMeta = {
  label: string;
  icon: IconName;
  tone: Tone;
};

const ACTIVITY: Record<string, ActivityMeta> = {
  assign: { label: "Assignment", icon: "assignment", tone: "warn" },
  quiz: { label: "Quiz", icon: "quiz", tone: "danger" },
  forum: { label: "Forum", icon: "forum", tone: "success" },
  resource: { label: "File", icon: "file", tone: "info" },
  folder: { label: "Folder", icon: "folder", tone: "info" },
  url: { label: "Link", icon: "link", tone: "accent" },
  page: { label: "Page", icon: "file", tone: "neutral" },
  book: { label: "Book", icon: "book", tone: "accent" },
  label: { label: "Note", icon: "file", tone: "muted" },
  lesson: { label: "Lesson", icon: "book", tone: "accent" },
  scorm: { label: "SCORM", icon: "presentation", tone: "info" },
  h5pactivity: { label: "H5P", icon: "presentation", tone: "info" },
  choice: { label: "Choice", icon: "check-circle", tone: "success" },
  feedback: { label: "Feedback", icon: "check-circle", tone: "success" },
  survey: { label: "Survey", icon: "check-circle", tone: "success" },
  workshop: { label: "Workshop", icon: "assignment", tone: "warn" },
  wiki: { label: "Wiki", icon: "book", tone: "accent" },
  glossary: { label: "Glossary", icon: "book", tone: "accent" },
  data: { label: "Database", icon: "spreadsheet", tone: "info" },
  chat: { label: "Chat", icon: "forum", tone: "success" },
  zoom: { label: "Zoom", icon: "video", tone: "accent" },
  msteams: { label: "Teams", icon: "video", tone: "accent" },
  lti: { label: "External tool", icon: "link", tone: "accent" },
  imscp: { label: "Package", icon: "archive", tone: "info" },
  attendance: { label: "Attendance", icon: "check-circle", tone: "success" },
  customcert: { label: "Certificate", icon: "check-circle", tone: "success" },
};

export function activityMeta(modname: string): ActivityMeta {
  return ACTIVITY[modname] ?? { label: modname, icon: "file", tone: "neutral" };
}

/** Picks a glyph from a mimetype or filename extension. */
export function fileMeta(mimetype?: string, filename?: string): { icon: IconName; tone: Tone } {
  const mime = (mimetype ?? "").toLowerCase();
  const ext = (filename ?? "").split(".").pop()?.toLowerCase() ?? "";

  if (mime.includes("pdf") || ext === "pdf") return { icon: "pdf", tone: "danger" };
  if (mime.startsWith("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext))
    return { icon: "image", tone: "accent" };
  if (mime.startsWith("video/") || ["mp4", "mkv", "mov", "webm"].includes(ext))
    return { icon: "video", tone: "accent" };
  if (mime.startsWith("audio/") || ["mp3", "wav", "m4a", "ogg"].includes(ext))
    return { icon: "audio", tone: "accent" };
  if (
    mime.includes("presentation") ||
    mime.includes("powerpoint") ||
    ["ppt", "pptx", "odp"].includes(ext)
  )
    return { icon: "presentation", tone: "warn" };
  if (
    mime.includes("spreadsheet") ||
    mime.includes("excel") ||
    ["xls", "xlsx", "csv", "ods"].includes(ext)
  )
    return { icon: "spreadsheet", tone: "success" };
  if (mime.includes("zip") || mime.includes("compressed") || ["zip", "rar", "7z", "tar", "gz"].includes(ext))
    return { icon: "archive", tone: "info" };
  if (
    mime.includes("javascript") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    ["js", "ts", "json", "xml", "html", "css", "py", "java", "c", "cpp", "rs", "sql"].includes(ext)
  )
    return { icon: "code", tone: "info" };
  if (mime.startsWith("text/") || ["txt", "md", "rtf"].includes(ext))
    return { icon: "file", tone: "neutral" };

  return { icon: "file", tone: "neutral" };
}

export type CompletionMeta = {
  icon: IconName;
  label: string;
  tone: Tone;
  /** Manual tracking can be toggled from the list; automatic cannot. */
  manual: boolean;
};

/**
 * The user's completion state → glyph, label and tone, or `null` when the
 * activity is not tracked for this user (no marker at all).
 *
 * Reads `completiondata`, never `module.completion`: that field is the tracking
 * mode (0 none, 1 manual, 2 automatic), so it says "Done" for every tracked
 * activity whether or not it was actually done.
 */
export function completionMeta(data?: {
  state?: number;
  hascompletion?: boolean;
  istrackeduser?: boolean;
  isautomatic?: boolean;
} | null): CompletionMeta | null {
  if (!data || !data.hascompletion || data.istrackeduser === false) return null;

  // Manual only when the payload says so. A missing `isautomatic` is not a
  // manual row: rendering a toggle the server then refuses with
  // `cannotmanualctrack` is worse than showing a read-only marker.
  const manual = data.isautomatic === false;
  switch (data.state) {
    case 1:
      return { icon: "check-circle", label: "Done", tone: "success", manual };
    case 2:
      return { icon: "check-circle", label: "Passed", tone: "success", manual };
    case 3:
      return { icon: "alert", label: "Failed", tone: "danger", manual };
    default:
      // Automatic completion is earned by doing the activity, hence "in progress".
      return manual
        ? { icon: "circle", label: "Not done", tone: "muted", manual }
        : { icon: "circle", label: "In progress", tone: "muted", manual };
  }
}
