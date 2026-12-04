/**
 * Enrolled courses + per-course materials.
 */

import { api, cached, TTL, type Course, type CourseSection } from "$lib/api";

let list = $state<Course[]>([]);
let loading = $state(false);
let loadedOnce = $state(false);

export const coursesStore = {
  get list() {
    return list;
  },
  get loading() {
    return loading;
  },
  get loadedOnce() {
    return loadedOnce;
  },

  async load(force = false) {
    loading = true;
    try {
      list = await cached<Course[]>({
        key: "courses",
        ttl: TTL.courses,
        force,
        label: "Loading courses…",
        fetcher: () => api.courses(),
        onUpdate: (d) => (list = d),
      });
      loadedOnce = true;
    } finally {
      loading = false;
    }
  },

  byId(id: number): Course | null {
    return list.find((c) => c.id === id) ?? null;
  },

  clear() {
    list = [];
    loadedOnce = false;
  },
};

/** Sections/modules/files for one course. Cached per course id. */
export function loadCourseContents(courseid: number): Promise<CourseSection[]> {
  return cached<CourseSection[]>({
    key: `contents:${courseid}`,
    ttl: TTL.contents,
    label: "Loading materials…",
    fetcher: () => api.contents(courseid),
  });
}
