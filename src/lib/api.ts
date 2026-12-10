/**
 * Typed wrapper around the Tauri commands, with a stale-while-revalidate cache.
 *
 * Behaviour of `cached()`:
 *   1. If a fresh-enough cache entry exists → return it immediately, state=synced.
 *   2. If only a stale entry exists → return it immediately (state=cached) and
 *      kick off a background refresh that updates the cache and the caller via
 *      the `onUpdate` callback.
 *   3. If nothing is cached → fetch synchronously (state=syncing → synced).
 *
 * Cache lives in the Rust side (app data dir) so it survives restarts; this
 * module owns the in-memory layer and the refresh policy.
 */

import { invoke } from "@tauri-apps/api/core";
import { sync } from "$lib/sync.svelte";
import type { WindowEffect } from "$lib/theme/appearance";

/* ------------------------------------------------------------------ types */

export type Course = {
  id: number;
  fullname: string;
  shortname: string;
  summary?: string;
  viewurl?: string;
  courseimage?: string;
  progress?: number;
  hasprogress?: boolean;
  startdate?: number;
  enddate?: number;
  coursecategory?: string;
  isfavourite?: boolean;
  fullnamedisplay?: string;
  hidden?: boolean;
};

export type Deadline = {
  id: number;
  name: string;
  timesort: number;
  url?: string;
  actionname?: string;
  modulename?: string;
  eventtype?: string;
  /** Activity instance id; with `modulename` this addresses the assignment. */
  instance?: number;
  /** In-app route to open, when the row has no activity URL of its own. */
  href?: string;
  /** HTML intro text Moodle already sends with each event. */
  description?: string;
  descriptionformat?: number;
  /** `false` once Moodle considers the event no longer actionable. */
  isactionevent?: boolean;
  action?: {
    actionable?: boolean;
    itemcount?: number;
    name?: string;
    showitemcount?: boolean;
    url?: string;
  };
  course?: { id?: number; fullname?: string };
};

/** One row of `mod_assign_get_assignments`, flattened for the Calendar. */
export type CalendarAssignment = {
  /** Course-module id, the same id a `mod/assign/view.php` URL carries. */
  cmid: number;
  /** Assignment instance id. */
  instance: number;
  courseid: number;
  course: string;
  name: string;
  /** Epoch seconds; 0 when the assignment has no due date. */
  duedate: number;
  allowsubmissionsfromdate: number;
  cutoffdate: number;
  /** HTML intro, which is the description the calendar card shows. */
  intro: string;
  introformat: number;
};

/**
 * One row of `core_calendar_get_calendar_events`.
 *
 * Plain events, not action events: a completed assignment is still here. They
 * carry the activity `instance` but no `cmid`, so a recovered row links to its
 * course page instead of the activity.
 */
export type CalendarEventRow = {
  /** Calendar event id, unique per site. */
  id: number;
  instance: number;
  courseid: number;
  course: string;
  modulename: string;
  eventtype: string;
  name: string;
  /** Epoch seconds. */
  timestart: number;
  /** HTML description, when Moodle has one. */
  description: string;
};

export type Profile = {
  userid: number;
  username: string;
  fullname: string;
  firstname?: string;
  lastname?: string;
  email?: string;
  userpictureurl?: string;
  sitename?: string;
};

export type CourseModule = {
  id: number;
  name: string;
  modname: string;
  url?: string;
  instance?: number;
  /** HTML blurb; labels carry their whole body here. */
  description?: string;
  modicon?: string;
  visible?: number;
  uservisible?: boolean;
  /**
   * Tracking mode, not state: 0 none, 1 manual, 2 automatic. Read the user's
   * actual state from `completiondata.state`.
   */
  completion?: number;
  completiondata?: {
    state?: number;
    hascompletion?: boolean;
    timecompleted?: number;
    isautomatic?: boolean;
    istrackeduser?: boolean;
  } | null;
  dates?: Array<{ label?: string; timestamp?: number }>;
  contents?: Array<{ filename?: string; fileurl?: string; filesize?: number; mimetype?: string }>;
};

/** One row of `core_completion_get_activities_completion_status`. */
export type ActivityCompletion = {
  cmid: number;
  /** 0 incomplete, 1 complete, 2 complete (pass), 3 complete (fail). */
  state: number;
  hascompletion: boolean;
  isautomatic: boolean;
  istrackeduser: boolean;
};

export type CourseSection = {
  id: number;
  name: string;
  summary?: string;
  section?: number;
  uservisible?: boolean;
  modules: CourseModule[];
};

/**
 * One row of a course gradebook.
 *
 * `graderaw` is the numeric grade and `grademax` its scale — `gradeformatted`
 * is display-only, so never sort or colour on it. `weightraw` is a *fraction*
 * of the final grade (1.0 renders as "100.00 %"), which is what makes the
 * contribution maths possible.
 *
 * `itemtype` is "course" for the final-total row, "mod" for a graded activity,
 * and "manual"/"category" for directly-entered or grouped items.
 */
export type GradeItem = {
  id?: number;
  itemname?: string | null;
  itemtype?: string;
  itemmodule?: string | null;
  iteminstance?: number;
  itemnumber?: number | null;
  categoryid?: number | null;
  cmid?: number | null;
  graderaw?: number | null;
  gradeformatted?: string;
  grademin?: number;
  grademax?: number;
  percentageformatted?: string;
  rangeformatted?: string;
  weightraw?: number;
  weightformatted?: string;
  status?: string | null;
  feedback?: string;
  gradedategraded?: number | null;
};

/** Course-level rollup from `gradereport_overview_get_course_grades`. */
export type GradeOverview = {
  courseid: number;
  /** Formatted grade — raw points, not a percentage. */
  grade: string;
  /** Raw points. */
  rawgrade: string | null;
};

export type Notification = {
  id: number;
  subject?: string;
  fullmessage?: string;
  timecreated?: number;
  contexturl?: string;
  component?: string;
  eventtype?: string;
};

/** One line in the desktop reminder history. */
export type NotifyLogEntry = {
  at: number;
  /** `deadline`, `digest`, `new`, `changed`, `moodle`, `session`, `sync`, `test`. */
  kind: string;
  title: string;
  body: string;
  /** In-app route the toast opens. */
  target: string;
};

/* --------------------------------------------------------------- SIAKAD */

/** A class the student is enrolled in this term, from `/app/kelas_kuliah`. */
export type SiakadCourse = {
  no: number;
  title: string;
  /** Chips under the title: code, class, credits. Order is SIAKAD's, not a schema. */
  meta: string[];
  /** The whole schedule cell on one line, for compact display. */
  schedule: string;
  /** The same cell split on `<br>`, one entry per weekly meeting. */
  meetings: string[];
  lecturer: string;
  /** Detail path such as `/app/kelas_kuliah_detail/<hash>`; empty when absent. */
  detail: string;
};

/** One billing row from `/app/keuangan`. Amounts are rupiah, digits only. */
export type SiakadFee = {
  no: number;
  period: string;
  kind: string;
  installment: string;
  amount: number;
  discount: number;
  remaining: number;
  status: string;
  /** Date as SIAKAD printed it, e.g. `05-08-2026` or `-`. */
  paidAt: string;
  /** `YYYY-MM-DD` when parsable, else empty. */
  paidDate: string;
};

/** Whether the one-hour SIAKAD session is still usable. */
export type SiakadStatus = {
  loggedIn: boolean;
  capturedAt: number;
  /** Epoch seconds; 0 when never signed in. */
  expiresAt: number;
};

/** One label/value pair from the statistics box on `/app/transkrip`. */
export type SiakadStat = {
  /** SIAKAD's own label, in Indonesian; meanings vary per curriculum. */
  label: string;
  value: string;
};

/** One course line inside a semester block of the transcript. */
export type SiakadGrade = {
  no: number;
  title: string;
  sks: number;
  /** Empty while the semester is still in progress. */
  grade: string;
};

/** One semester table on `/app/transkrip`. */
export type SiakadSemester = {
  /** The table caption, e.g. `Semester 1`. */
  label: string;
  /** Sum of the credits printed in the rows. */
  sks: number;
  courses: SiakadGrade[];
};

/** The official academic record, from `/app/transkrip`. */
export type SiakadTranscript = {
  stats: SiakadStat[];
  semesters: SiakadSemester[];
};

/** One course line in the KRS table. */
export type SiakadKrsCourse = {
  code: string;
  title: string;
  class: string;
  sks: number;
  schedule: string;
  lecturer: string;
};

/** This term's study plan and whether it was approved, from `/app/krs`. */
export type SiakadKrs = {
  /** The word SIAKAD prints, e.g. `Disetujui`. */
  approval: string;
  /** `success`, `warning`, `danger`, `info`, or `neutral`. */
  approvalTone: string;
  totalSks: number;
  courses: SiakadKrsCourse[];
  /**
   * The `STATUS KRS` rows as SIAKAD printed them: academic year, approval
   * dates, and similar. Label and value are both Indonesian and their set
   * varies per period, so they are passed through rather than modelled.
   *
   * Optional because cache entries written before the field existed have no
   * `status` key at all.
   */
  status?: SiakadStat[];
};

/** Whether course evaluations are still waiting, from `/app/edom`. */
export type SiakadEdom = {
  /** `pending`, `done`, or `unknown` when no recognised alert was found. */
  state: string;
  message: string;
};

/** A snapshot of the Rust scheduler, owned by `notify.svelte.ts`. */
export type NotifyState = {
  pausedUntil: number;
  readAt: number;
  unread: number;
  lastSync: number;
  failures: number;
  toastOk: boolean | null;
  toastError: string | null;
  /** Alarms the OS holds for this device. Always 0 on desktop. */
  scheduled: number;
  /** `granted` / `denied` / `prompt`; Android 13+ gates notifications. */
  permission: string;
  log: NotifyLogEntry[];
  done: string[];
};

/** A recently visited activity, as reported by the recently-accessed block. */
export type RecentItem = {
  id: number;
  courseid: number;
  cmid: number;
  modname: string;
  name: string;
  coursename?: string;
  timeaccess: number;
  viewurl?: string;
  courseviewurl?: string;
};

/* ------------------------------------------------------------- activities */

/**
 * One row of the module's `completiondata`.
 *
 * `state` is the user's state for this activity — the tracking *mode* lives on
 * `completion` and is a different column. Read `state`, never `completion`.
 */
export type ModuleCompletionData = {
  /** 0 incomplete, 1 complete, 2 complete (pass), 3 complete (fail). */
  state?: number;
  hascompletion?: boolean;
  timecompleted?: number;
  isautomatic?: boolean;
  istrackeduser?: boolean;
  /**
   * The rules Moodle computes the state from, one per rule. `completionview`
   * means loading the activity page completes it; `completionusegrade` and
   * `completionpassgrade` mean only submitting/grading does.
   */
  details?: CompletionRule[];
};

/** One completion rule as Moodle reports it inside `completiondata.details`. */
export type CompletionRule = {
  rulename?: string;
  rulevalue?: { status?: number; description?: string };
};

/**
 * The course-module record as `core_course_get_contents` returns it, which is
 * what `find_module` passes through. Only the fields pages read are typed;
 * everything else on the record is ignored.
 */
export type ModuleRef = {
  id: number;
  name: string;
  modname: string;
  url?: string;
  instance?: number;
  description?: string;
  visible?: number;
  uservisible?: boolean;
  /** Tracking mode (0 none, 1 manual, 2 automatic), not state. */
  completion?: number;
  completiondata?: ModuleCompletionData | null;
  /** Moodle's own "not available unless…" HTML. */
  availabilityinfo?: string;
  dates?: Array<{ label?: string; timestamp?: number }>;
  contents?: FileRef[];
};

export type AssignmentConfig = {
  plugin?: string;
  subtype?: string;
  name?: string;
  value?: string;
};

export type Assignment = {
  id: number;
  cmid: number;
  course: number;
  name: string;
  intro?: string;
  introfiles?: FileRef[];
  introattachments?: FileRef[];
  duedate?: number;
  cutoffdate?: number;
  gradingduedate?: number;
  allowsubmissionsfromdate?: number;
  grade?: number;
  teamsubmission?: number;
  blindmarking?: number;
  attemptreopenmethod?: string;
  maxattempts?: number;
  submissiondrafts?: number;
  requiresubmissionstatement?: number;
  /** Per-plugin settings: file count and size limits live here. */
  configs?: AssignmentConfig[];
};

/** One submission plugin as Moodle reports it: files, online text, comments. */
export type AssignPlugin = {
  type?: string;
  name?: string;
  fileareas?: Array<{ area?: string; files?: FileRef[] }>;
  /** Present only for `onlinetext`. */
  editorfields?: Array<{
    name?: string;
    description?: string;
    text?: string;
    format?: number;
  }>;
};

export type SubmissionStatus = {
  lastattempt?: {
    submissionsenabled?: boolean;
    locked?: boolean;
    graded?: boolean;
    canedit?: boolean;
    cansubmit?: boolean;
    extensionduedate?: number | null;
    gradingstatus?: string;
    submission?: {
      id?: number;
      status?: string;
      timemodified?: number;
      attemptnumber?: number;
      plugins?: AssignPlugin[];
    };
    feedback?: { grade?: { gradeformatted?: string }; pluginfileareas?: unknown };
  };
};

/**
 * One entry from a Moodle comments plugin.
 *
 * Moodle varies the shape by version, so every field is optional. `content` is
 * already formatted HTML, `timecreated` is epoch seconds, and `time` is the
 * site's own relative label ("2 days ago"). A deleted comment is removed from
 * the list entirely rather than flagged, so there is no `deleted` field to read.
 */
export type MoodleComment = {
  id?: number;
  userid?: number;
  fullname?: string;
  /** Rendered user picture markup, not a URL. */
  avatar?: string;
  profileurl?: string;
  timecreated?: number;
  time?: string;
  content?: string;
  format?: number;
  /**
   * Whether Moodle will let this user delete it. Absent on sites that do not
   * report it, so only `true` may offer the action. This is a capability, not a
   * state: a comment that was deleted is gone from the list, not flagged.
   */
  delete?: boolean;
};

/** A page of comments, newest first — Moodle's own order. */
export type AssignComments = {
  count?: number;
  perpage?: number;
  /** Whether Moodle will accept a comment here: false once locked or graded. */
  canpost?: boolean;
  comments?: MoodleComment[];
};

/** What the native picker hands back: a real path, a name and a size. */
export type PickedFile = { path: string; name: string; size: number };

/**
 * What the native save dialog hands back. Dismissing the dialog is a neutral
 * outcome, not a failure; only a real IO error rejects the command.
 */
export type SaveOutcome =
  | { status: "saved"; path: string }
  | { status: "cancelled" };

export type AssignCopyResult = {
  itemid: number;
  copied: Array<{ filename: string; itemid: number }>;
  /** Files that could not be carried over, with the reason. */
  failed: Array<{ filename: string; reason: string }>;
};

export type AssignmentDetail = {
  module: ModuleRef;
  assignment: Assignment;
  status: SubmissionStatus | null;
};

export type Quiz = {
  id: number;
  coursemodule: number;
  course: number;
  name: string;
  intro?: string;
  introfiles?: FileRef[];
  timeopen?: number;
  timeclose?: number;
  timelimit?: number;
  attempts?: number;
  grademethod?: number;
  grade?: number;
  sumgrades?: number;
  hasfeedback?: number;
};

export type QuizAttempt = {
  id: number;
  quiz: number;
  userid: number;
  attempt: number;
  state: string;
  timestart?: number;
  timefinish?: number;
  sumgrades?: number | null;
  grade?: number | null;
};

export type QuizDetail = {
  module: ModuleRef;
  quiz: Quiz;
  attempts: { attempts?: QuizAttempt[] } | null;
};

/* ------------------------------------------------------- quiz review */

/**
 * One question inside a reviewed attempt.
 *
 * `mark` is a string ("2.00") and is empty while an essay is ungraded.
 * `state` is Moodle's grading state: `gradedright`, `gradedwrong`,
 * `needsgrading`, `notanswered` or `gaveup`.
 *
 * `html` is a full Moodle fragment — scaffolding included. Pass it through
 * `sanitizeQuestionHtml` before rendering.
 */
export type QuizReviewQuestion = {
  slot: number;
  type: string;
  page?: number;
  number?: string;
  html?: string;
  state?: string;
  status?: string;
  mark?: string | number | null;
  maxmark?: number;
  flagged?: boolean;
  sequencecheck?: number;
  lastactiontime?: number | null;
  responsefileareas?: Array<{
    filename?: string;
    filepath?: string;
    filesize?: number;
    fileurl?: string;
  }>;
};

export type QuizReviewAttempt = {
  id: number;
  quiz?: number;
  userid?: number;
  attempt?: number;
  currentpage?: number;
  state?: string;
  timestart?: number;
  timefinish?: number;
  sumgrades?: number | null;
  gradednotificationsent?: boolean;
};

/** Review is offered as a tagged result: some quizzes have it switched off. */
export type QuizReviewResult =
  | { ok: true; review: { attempt?: QuizReviewAttempt; questions?: QuizReviewQuestion[] } }
  | { ok: false; reason: "noreview" };

/* ----------------------------------------------------- quiz taking */

/**
 * One question while an attempt is still open.
 *
 * Same shape as a review question except there are no marks yet, and `html`
 * carries live form controls — so it must be parsed, not rendered. See
 * `quizAttempt.ts`.
 */
export type QuizAttemptQuestion = {
  slot: number;
  type: string;
  page?: number;
  number?: string;
  html?: string;
  state?: string;
  status?: string;
  flagged?: boolean;
  sequencecheck?: number;
  lastactiontime?: number | null;
  hasautosavedstep?: boolean;
  blockedbyprevious?: boolean;
  settings?: string;
};

/** A page of an in-progress attempt. `nextpage` is -1 on the last page. */
export type QuizAttemptData = {
  attempt?: QuizReviewAttempt;
  questions?: QuizAttemptQuestion[];
  nextpage?: number;
  messages?: unknown[];
  additionaldata?: unknown[];
};

export type QuizAccess = {
  isfinished?: boolean;
  ispreflightcheckrequired?: boolean;
  preventnewattemptreasons?: string[];
  warnings?: unknown[];
};

export type QuizStartResult = {
  attempt?: QuizReviewAttempt;
  warnings?: unknown[];
};

/** `process_attempt` answers with the new state; `save_attempt` with success. */
export type QuizSaveResult = {
  state?: string;
  status?: boolean;
  warnings?: unknown[];
};

export type Forum = {
  id: number;
  cmid: number;
  course: number;
  type?: string;
  name: string;
  intro?: string;
  numdiscussions?: number;
  istracked?: boolean;
  cancreatediscussions?: boolean;
};

export type ForumDiscussion = {
  id: number;
  discussion?: number;
  name: string;
  userfullname?: string;
  created?: number;
  modified?: number;
  numreplies?: number;
  message?: string;
  pinned?: boolean;
  locked?: boolean;
};

export type ForumPost = {
  id: number;
  discussionid?: number;
  subject?: string;
  userfullname?: string;
  created?: number;
  modified?: number;
  message?: string;
  parentid?: number;
  isdeleted?: boolean;
};

export type ForumDetail = {
  module: ModuleRef;
  forum: Forum;
  discussions: ForumDiscussion[];
};

export type FileRef = {
  filename?: string;
  filepath?: string;
  filesize?: number;
  fileurl?: string;
  mimetype?: string;
  timemodified?: number;
  isexternalfile?: boolean;
};

export type FilesDetail = {
  module: ModuleRef;
  files: FileRef[];
};

/** One `page` activity. `content` still holds `@@PLUGINFILE@@` placeholders. */
export type MoodlePage = {
  id: number;
  coursemodule: number;
  name: string;
  intro?: string;
  content?: string;
  contentformat?: number;
  timemodified?: number;
};

export type PageDetail = {
  module: CourseModule;
  page: MoodlePage;
};

/** One `url` activity — an external website, opened in the browser. */
export type MoodleLink = {
  id: number;
  coursemodule: number;
  name: string;
  intro?: string;
  externalurl?: string;
  display?: number;
};

export type UrlDetail = {
  module: CourseModule;
  url: MoodleLink;
};

/* ------------------------------------------------------------------ cache */

type Entry<T> = { at: number; data: T };
const mem = new Map<string, Entry<unknown>>();

/** Default freshness windows, in milliseconds. */
export const TTL = {
  profile: 24 * 60 * 60 * 1000,
  courses: 60 * 60 * 1000,
  contents: 6 * 60 * 60 * 1000,
  grades: 30 * 60 * 1000,
  deadlines: 10 * 60 * 1000,
  recent: 5 * 60 * 1000,
  notifications: 5 * 60 * 1000,
  /** SIAKAD is read-only and slow-changing; an hour matches its session. */
  siakad: 60 * 60 * 1000,
  /** The transcript only changes when grades are published. */
  siakadTranscript: 60 * 60 * 1000,
  /** KRS is stable once approved; the status is what the student watches. */
  siakadKrs: 30 * 60 * 1000,
  /** EDOM flips from pending to done, so it must not be stale for long. */
  siakadEdom: 10 * 60 * 1000,
} as const;

function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Read-through cache backed by the Rust `cache_read` command. */
async function readCache<T>(key: string): Promise<Entry<T> | null> {
  const hot = mem.get(key) as Entry<T> | undefined;
  if (hot) return hot;
  try {
    const raw = await invoke<{ at: number; data: T } | null>("cache_read", { key });
    if (!raw) return null;
    const entry = { at: raw.at, data: raw.data };
    mem.set(key, entry);
    return entry;
  } catch {
    return null;
  }
}

async function writeCache<T>(key: string, data: T): Promise<void> {
  const entry = { at: Date.now(), data };
  mem.set(key, entry);
  try {
    await invoke("cache_write", { key, data });
  } catch {
    /* cache is best-effort */
  }
}

export async function clearCache(): Promise<void> {
  mem.clear();
  try {
    await invoke("cache_clear");
  } catch {
    /* ignore */
  }
}

/** Bypass the cache for one key (used by "hard refresh"). */
export function invalidate(key: string) {
  mem.delete(key);
}

/**
 * Drop a cached payload entirely, memory and disk.
 *
 * `invalidate` alone is not enough for a list that is known to be wrong: the
 * disk copy would still look fresh and be served without a request.
 */
export async function forget(key: string): Promise<void> {
  mem.delete(key);
  try {
    await invoke("cache_forget", { key });
  } catch {
    /* cache is best-effort */
  }
}

/**
 * Raw cache access, for state that has to survive closing the app.
 *
 * Quiz attempts use this to mirror unsaved answers to disk: unlike the
 * read-through path there is no expiry, because a half-answered attempt is
 * still the newest truth about itself.
 */
export async function cachePeek<T>(key: string): Promise<T | null> {
  const entry = await readCache<T>(key);
  return entry ? entry.data : null;
}

export async function cacheStore<T>(key: string, data: T): Promise<void> {
  await writeCache(key, data);
}

/* --------------------------------------------------------------- fetching */

export type CachedOptions<T> = {
  key: string;
  ttl: number;
  fetcher: () => Promise<T>;
  /** Called when a background refresh replaces stale data. */
  onUpdate?: (data: T) => void;
  /** Force a network fetch, ignoring freshness. */
  force?: boolean;
  /**
   * Reject cached data that is well-formed but unusable — a profile whose name
   * came back as a placeholder, for instance. A rejected entry is still returned
   * at once, but only as a fallback while a fresh copy is fetched behind it.
   */
  accept?: (data: T) => boolean;
  /** Label used in the sync indicator. */
  label?: string;
};

export async function cached<T>(opts: CachedOptions<T>): Promise<T> {
  const { key, ttl, fetcher, onUpdate, force, label, accept } = opts;
  const entry = force ? null : await readCache<T>(key);
  const fresh = !!entry && Date.now() - entry.at < ttl && (!accept || accept(entry.data));

  if (fresh) {
    sync.markSynced("Up to date", entry.at);
    return entry.data;
  }

  if (entry) {
    // Stale: show immediately, refresh behind the scenes.
    sync.markCached(label ?? "Showing cached data", entry.at);
    void (async () => {
      try {
        const data = await fetcher();
        await writeCache(key, data);
        sync.markSynced();
        onUpdate?.(data);
      } catch (e) {
        console.warn(`[leads] background refresh failed for ${key}`, e);
        sync.markOffline();
      }
    })();
    return entry.data;
  }

  // Nothing cached: must wait.
  sync.markSyncing(label ?? "Syncing…");
  try {
    const data = await fetcher();
    await writeCache(key, data);
    sync.markSynced();
    return data;
  } catch (e) {
    const msg = String(e);
    if (msg.includes("session_expired") || msg.includes("not_logged_in")) {
      sync.markError("Session expired");
    } else {
      sync.markError();
    }
    throw e;
  }
}

/* --------------------------------------------------------------- commands */

export const api = {
  checkSession: () => invoke<boolean>("check_session"),
  openLogin: () => invoke("open_login"),
  /**
   * Second half of the mobile login: asks `launch.php` for the token.
   *
   * Called when the app returns to the foreground after the user signed in in
   * the browser. The site's `launch.php` refuses to answer before that, so this
   * cannot be folded into `openLogin`. Mobile only, like `completeLogin`.
   */
  requestLoginToken: () => invoke<void>("request_login_token"),
  /**
   * Finishes the browser handshake with the raw `leads-upnvj://token=…` URL.
   *
   * Mobile only: on desktop the command exists but always rejects with
   * `complete_login is mobile-only`, because the desktop flow receives its token
   * inside the login window instead. Callers must not reach it on desktop.
   */
  completeLogin: (url: string) => invoke<void>("complete_login", { url }),
  logout: () => invoke("logout"),

  profile: () => invoke<Profile>("fetch_profile"),
  courses: () => invoke<Course[]>("fetch_courses"),
  deadlines: (includePast = false) =>
    invoke<Deadline[]>("fetch_deadlines", { includePast }),
  /**
   * Every assignment in the caller's courses, including submitted ones.
   *
   * Slow on a large account (one request per course on the Moodle side), so the
   * Calendar only uses it for assignments that have no due date at all.
   */
  assignments: () => invoke<CalendarAssignment[]>("fetch_assignments"),
  /**
   * Plain calendar events for the whole window, including completed work.
   *
   * One request, so this is what recovers the rows Moodle dropped from the
   * action feed.
   */
  calendarEvents: (includePast = false) =>
    invoke<CalendarEventRow[]>("fetch_calendar_events", { includePast }),
  contents: (courseid: number) => invoke<CourseSection[]>("fetch_course_contents", { courseid }),
  /**
   * Completion status per activity.
   *
   * `CourseModule.completion` is the tracking mode column (0 none, 1 manual,
   * 2 automatic) and must not be read as state; the real state is
   * `completiondata.state`, which this endpoint repeats for a whole course.
   */
  completion: (courseid: number) =>
    invoke<{ statuses: ActivityCompletion[] }>("fetch_course_completion", { courseid }),
  /** Manual activities only; automatic ones reject with `cannotmanualctrack`. */
  markActivityDone: (cmid: number, completed: boolean) =>
    invoke<{ status: boolean }>("mark_activity_done", { cmid, completed }),
  /**
   * Completes a view-tracked activity by loading its page.
   *
   * The manual command above is a dead end here: Moodle refuses it for anything
   * that is not `COMPLETION_TRACKING_MANUAL`. A view-tracked activity completes
   * when its page is requested with the browser session's cookie, which is what
   * this does — so the action is one-way and reports the resulting state rather
   * than taking a `completed` flag.
   *
   * Rejects with `view_requires_browser` on mobile, which holds no session.
   */
  markActivityViewed: (courseid: number, cmid: number) =>
    invoke<{ state: number }>("mark_activity_viewed", { courseid, cmid }),

  /** Body of a `page` activity, plus the module (its `contents` resolve images). */
  page: (courseid: number, cmid: number) =>
    invoke<PageDetail>("fetch_page", { courseid, cmid }),
  /** Target of a `url` activity. */
  link: (courseid: number, cmid: number) => invoke<UrlDetail>("fetch_url", { courseid, cmid }),

  assignment: (courseid: number, cmid: number) =>
    invoke<AssignmentDetail>("fetch_assignment", { courseid, cmid }),

  /** Native picker; returns real paths the uploader can read. */
  pickSubmissionFiles: () => invoke<PickedFile[]>("pick_submission_files"),
  /** Puts local files in a draft area; `itemid` 0 starts a new one. */
  assignUploadFiles: (itemid: number, paths: string[]) =>
    invoke<{ itemid: number }>("assign_upload_files", { itemid, paths }),
  /** Re-uploads files already attached to a submission into a fresh draft. */
  assignCopyFiles: (itemid: number, files: FileRef[]) =>
    invoke<AssignCopyResult>("assign_copy_submission_files", { itemid, files }),
  /**
   * A fresh, empty draft area.
   *
   * Needed to drop files: the save consumes a draft area, so an empty one is
   * how the files that are missing from it get deleted.
   */
  assignEmptyDraft: () => invoke<{ itemid: number }>("assign_empty_draft"),
  /**
   * Saves files and/or text.
   *
   * With `submissiondrafts` off — true for every assignment on this site — this
   * call *is* the submission, so callers must treat it as final.
   */
  assignSaveSubmission: (
    assignid: number,
    filesItemid: number | null,
    text: string | null
  ) =>
    invoke<unknown>("assign_save_submission", {
      assignid,
      filesItemid,
      text,
      textFormat: 1,
    }),
  /** Only needed when the assignment keeps a draft before handing in. */
  assignSubmit: (assignid: number, acceptStatement = false) =>
    invoke<unknown>("assign_submit_for_grading", { assignid, acceptStatement }),
  /**
   * Deletes the submission outright.
   *
   * The only working path is Moodle's web form, which needs a browser session;
   * the token cannot do it. Rejects with `needs_login` when there is none.
   */
  assignRemove: (cmid: number, assignid: number) =>
    invoke<{ ok: boolean; status: number }>("assign_remove_submission", {
      cmid,
      assignid,
    }),
  /** Opens the login window only to refresh that browser session. */
  openWebSession: () => invoke("open_web_session"),

  /**
   * Submission comments for one assignment submission.
   *
   * `cmid` is the comment context and `submissionid` its itemid — the two are
   * not interchangeable. Comes back newest first.
   */
  assignComments: (cmid: number, submissionid: number) =>
    invoke<AssignComments>("assign_comments", { cmid, submissionid }),
  /**
   * Posts a comment. `text` is plain text, not HTML: Moodle stores a comment as
   * FORMAT_MOODLE, which escapes markup and keeps the line breaks, so markup
   * would be printed literally. Comes back as a one-item list.
   */
  assignAddComment: (cmid: number, submissionid: number, text: string) =>
    invoke<unknown>("assign_add_comment", { cmid, submissionid, text }),
  /**
   * Deletes one submission comment by its own id, from `MoodleComment.id`.
   *
   * No `cmid` or `submissionid` here: Moodle reads the stored row and derives
   * the context, component, itemid and area from it. The reply is a warnings
   * array, empty on success, and Moodle refuses the whole call with
   * `nopermissiontodelentry` when the comment is not the caller's to delete.
   */
  assignDeleteComment: (commentid: number) =>
    invoke<unknown>("assign_delete_comment", { commentid }),

  quiz: (courseid: number, cmid: number) =>
    invoke<QuizDetail>("fetch_quiz", { courseid, cmid }),
  quizReview: (attemptid: number) =>
    invoke<QuizReviewResult>("fetch_quiz_review", { attemptid }),
  quizAccess: (quizid: number) => invoke<QuizAccess>("quiz_access", { quizid }),
  quizStart: (quizid: number, password?: string) =>
    invoke<QuizStartResult>("quiz_start_attempt", { quizid, password: password ?? null }),
  quizAttemptData: (attemptid: number, page: number, password?: string) =>
    invoke<QuizAttemptData>("quiz_attempt_data", { attemptid, page, password: password ?? null }),
  quizSave: (
    attemptid: number,
    data: Array<{ name: string; value: string }>,
    finish: boolean,
    timeup = false,
    password?: string
  ) =>
    invoke<QuizSaveResult>("quiz_process_attempt", {
      attemptid,
      data,
      finish,
      timeup,
      password: password ?? null,
    }),
  forum: (courseid: number, cmid: number) =>
    invoke<ForumDetail>("fetch_forum", { courseid, cmid }),
  discussionPosts: (discussionid: number) =>
    invoke<ForumPost[]>("fetch_discussion_posts", { discussionid }),
  files: (courseid: number, cmid: number, kind: "folder" | "resource") =>
    invoke<FilesDetail>("fetch_files", { courseid, cmid, kind }),

  downloadFile: (url: string, filename: string) =>
    invoke<string>("download_file", { url, filename }),
  saveText: (filename: string, contents: string) =>
    invoke<SaveOutcome>("save_text_file", { filename, contents }),
  openPath: (path: string) => invoke("open_path", { path }),

  gradesOverview: () => invoke<GradeOverview[]>("fetch_grades_overview"),
  gradeItems: (courseid: number) => invoke<GradeItem[]>("fetch_grade_items", { courseid }),
  notifications: () => invoke<Notification[]>("fetch_notifications"),
  recentItems: () => invoke<RecentItem[]>("fetch_recent_items"),
  openExternal: (url: string) => invoke("open_external", { url }),

  notifyState: () => invoke<NotifyState>("notify_state"),
  notifyTest: () => invoke<string>("notify_test"),
  notifyPause: (minutes = 60) => invoke("notify_pause", { minutes }),
  notifyResume: () => invoke("notify_resume"),
  notifyMarkSeen: () => invoke("notify_mark_seen"),
  notifyMarkDone: (key: string, done: boolean) => invoke("notify_mark_done", { key, done }),
  /** Rebuilds the mobile alarm schedule from the cached deadline list. */
  notifyReschedule: () => invoke<number>("notify_reschedule"),
  /** Reads, and on first call asks for, the OS notification permission. */
  notifyPermission: () => invoke<string>("notify_permission"),

  siakadStatus: () => invoke<SiakadStatus>("siakad_status"),
  /** Opens the OneUPNVJ window; the session is captured when it lands on /app. */
  siakadLogin: () => invoke("siakad_login"),
  siakadCourses: () => invoke<SiakadCourse[]>("siakad_courses"),
  siakadFees: () => invoke<SiakadFee[]>("siakad_fees"),
  siakadTranscript: () => invoke<SiakadTranscript>("siakad_transcript"),
  siakadKrs: () => invoke<SiakadKrs>("siakad_krs"),
  siakadEdom: () => invoke<SiakadEdom>("siakad_edom"),
  /** Drops the SIAKAD session and its cache; Moodle stays signed in. */
  siakadForget: () => invoke("siakad_forget"),

  /* ------------------------------------------------------- appearance */

  /**
   * Native picker; copies the image into the app data dir and hands back a
   * data URL. `null` means the user cancelled.
   */
  pickBackgroundImage: () => invoke<string | null>("pick_background_image"),
  /** The stored wallpaper as a data URL, or `null` when none is set. */
  getBackgroundImage: () => invoke<string | null>("get_background_image"),
  /** Deletes the stored wallpaper. A no-op when there is none. */
  clearBackgroundImage: () => invoke("clear_background_image"),
  /**
   * Native window backdrop behind the transparent webview. Windows only, so
   * callers treat a rejection as "this platform does not have it".
   */
  setWindowEffect: (effect: WindowEffect) => invoke("set_window_effect", { effect }),
};

export { isTauri };
