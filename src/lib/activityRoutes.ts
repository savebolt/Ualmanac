/**
 * Maps a Moodle activity type to its in-app route.
 *
 * Anything without a native reader falls back to `/activity/other/...`, which
 * explains the type and offers a single "open in Moodle" action. That keeps
 * every activity clickable instead of silently doing nothing.
 *
 * Callers pass whatever they have — a full course module or a recent-items
 * record — since only `id` and `modname` are needed.
 */

/** The minimum an activity needs to be routable. */
export type Routable = { id: number; modname: string };

export function activityHref(courseid: number, m: Routable): string {
  switch (m.modname) {
    case "assign":
      return `/activity/assign/${courseid}/${m.id}`;
    case "quiz":
      return `/activity/quiz/${courseid}/${m.id}`;
    case "forum":
      return `/activity/forum/${courseid}/${m.id}`;
    case "folder":
      return `/activity/files/${courseid}/${m.id}/folder`;
    case "resource":
      return `/activity/files/${courseid}/${m.id}/resource`;
    default:
      return `/activity/other/${courseid}/${m.id}`;
  }
}

/** True when the activity has a real in-app reader. */
export function hasNativePage(modname: string): boolean {
  return ["assign", "quiz", "forum", "folder", "resource", "page", "url"].includes(modname);
}
