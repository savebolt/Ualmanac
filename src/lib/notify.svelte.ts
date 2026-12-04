/**
 * Desktop reminder state.
 *
 * The scheduler lives in Rust; this store is the read-only mirror used by the
 * badge, the history page and the settings page. Events keep it in sync even
 * when the window was hidden in the tray while a reminder fired.
 */

import { goto } from "$app/navigation";
import { listen } from "@tauri-apps/api/event";
import { api, isTauri, type NotifyLogEntry, type NotifyState } from "$lib/api";

type Fallback = { title: string; body: string; target: string };

let view = $state<NotifyState | null>(null);
let fallback = $state<Fallback | null>(null);
let busy = $state(false);
let started = false;

function normalize(payload: unknown): Fallback | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Partial<Fallback>;
  if (typeof value.title !== "string" || typeof value.body !== "string") return null;
  return {
    title: value.title,
    body: value.body,
    target: typeof value.target === "string" ? value.target : "/notifications",
  };
}

export const notify = {
  get view() {
    return view;
  },
  /** Newest first, ready for the history list. */
  get log(): NotifyLogEntry[] {
    return view ? [...view.log].reverse() : [];
  },
  get unread(): number {
    return view?.unread ?? 0;
  },
  get pausedUntil(): number {
    return view?.pausedUntil ?? 0;
  },
  get paused(): boolean {
    return (view?.pausedUntil ?? 0) * 1000 > Date.now();
  },
  get toastError(): string | null {
    return view?.toastError ?? null;
  },
  get fallback() {
    return fallback;
  },
  get busy() {
    return busy;
  },
  /** OS alarms the mobile scheduler holds; always 0 on desktop. */
  get scheduled(): number {
    return view?.scheduled ?? 0;
  },
  /** `granted` / `denied` / `prompt`. Desktop reports `granted`. */
  get permission(): string {
    return view?.permission ?? "granted";
  },
  /**
   * Deadline keys the student ticked off in LeADS.
   *
   * Rust stores them as `modulename:courseid:cmid` and cancels their alarms, so
   * the Calendar can show the same rows as done without a second source.
   */
  get done(): string[] {
    return view?.done ?? [];
  },

  async refresh() {
    if (!isTauri()) return;
    try {
      view = await api.notifyState();
    } catch (e) {
      console.warn("[leads] notify state unavailable", e);
    }
  },

  /**
   * Connects the store to the backend. Safe to call more than once; the
   * listeners are registered only on the first call.
   */
  async init() {
    if (started || !isTauri()) return;
    started = true;
    await notify.refresh();

    // Android 13+ gates notifications behind a runtime prompt. Asking at
    // startup, instead of only from this page, keeps the alarms scheduled below
    // from being dropped for a student who never opens notifications settings.
    void api
      .notifyPermission()
      .then(() => notify.refresh())
      .catch((e) => console.warn("[leads] notification permission unavailable", e));

    listen("notify:changed", () => notify.refresh()).catch(() => {});
    listen<Fallback>("notify:fallback", (event) => {
      fallback = normalize(event.payload);
      void notify.refresh();
    }).catch(() => {});
    listen<string>("notify:open", (event) => {
      const target = typeof event.payload === "string" ? event.payload : "/notifications";
      void goto(target);
      void notify.refresh();
    }).catch(() => {});
  },

  async test(): Promise<{ ok: boolean; message: string }> {
    busy = true;
    try {
      const message = await api.notifyTest();
      return { ok: true, message };
    } catch (e) {
      return { ok: false, message: String(e) };
    } finally {
      busy = false;
      await notify.refresh();
    }
  },

  async pause(minutes = 60) {
    await api.notifyPause(minutes);
    await notify.refresh();
  },

  async resume() {
    await api.notifyResume();
    await notify.refresh();
  },

  async markSeen() {
    if (!isTauri()) return;
    await api.notifyMarkSeen();
    await notify.refresh();
  },

  async markDone(key: string, done: boolean) {
    await api.notifyMarkDone(key, done);
    await notify.refresh();
  },

  /**
   * Rebuilds the OS alarm schedule from the cached deadline list. Harmless on
   * desktop, where it returns 0 and the in-process scheduler keeps ticking.
   */
  async reschedule() {
    if (!isTauri()) return;
    await api.notifyReschedule();
    await notify.refresh();
  },

  dismissFallback() {
    fallback = null;
  },

  openFallback() {
    if (!fallback) return;
    const target = fallback.target;
    fallback = null;
    void goto(target);
  },
};