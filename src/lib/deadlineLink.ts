/**
 * Where a deadline should open.
 *
 * Moodle exposes an activity URL, but a calendar row reads better when it goes
 * straight to the in-app reader. Only the activities with a native route get
 * one; everything else falls back to the browser.
 */

import { api, type Deadline } from "$lib/api";

export function deadlineHref(deadline: Deadline): string | null {
  // Rows recovered from plain calendar events have no activity URL, so they
  // carry their own in-app route (the course page).
  if (deadline.href) return deadline.href;
  const courseid = deadline.course?.id;
  if (!courseid || !deadline.url) return null;

  // Moodle activity URLs look like .../mod/assign/view.php?id=<cmid>
  const match = /\/mod\/([a-z0-9_]+)\/view\.php\?id=(\d+)/.exec(deadline.url);
  if (!match) return null;
  const [, modname, cmid] = match;

  switch (modname) {
    case "assign":
      return `/activity/assign/${courseid}/${cmid}`;
    case "quiz":
      return `/activity/quiz/${courseid}/${cmid}`;
    case "forum":
      return `/activity/forum/${courseid}/${cmid}`;
    case "page":
    case "url":
      return `/activity/other/${courseid}/${cmid}`;
    default:
      return null;
  }
}

/** Opens the deadline in the browser (used when no native route exists). */
export function openDeadline(deadline: Deadline): void {
  if (deadline.url) void api.openExternal(deadline.url);
}