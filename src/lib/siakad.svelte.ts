/**
 * SIAKAD state.
 *
 * SIAKAD has no API key and no long-lived token: it is an HTML portal behind a
 * one-hour Keycloak session. So this store does not hide that fact. It exposes
 * whether the session is live, and every fetch is allowed to answer
 * "needs login" instead of pretending the portal is empty.
 *
 * The data itself is fetched through `cached()` so a page that reads a screen
 * twice (Refresh pressed while a card is open, say) does not hit the portal
 * twice, and so a rebuilt page keeps working for the life of the hour.
 */

import {
  api,
  cached,
  cachePeek,
  forget,
  isTauri,
  TTL,
  type SiakadCourse,
  type SiakadEdom,
  type SiakadFee,
  type SiakadKrs,
  type SiakadStatus,
  type SiakadTranscript,
} from "$lib/api";

/**
 * Cache keys. The Rust side owns the same list in `siakad.rs` (`CACHE_KEYS`),
 * so `logout` and `siakad_forget` clear exactly what is written here.
 */
export const SIAKAD_CACHE = {
  courses: "siakad-courses",
  fees: "siakad-fees",
  transcript: "siakad-transcript",
  krs: "siakad-krs",
  edom: "siakad-edom",
} as const;

let status = $state<SiakadStatus | null>(null);
let waiting = $state(false);
/**
 * Re-render trigger for the countdown.
 *
 * `minutesLeft` reads the wall clock, which Svelte cannot observe. Without a
 * value that changes, "about 54 min left" would stay 54 minutes old forever on
 * a page left open. A slow tick is enough: the number only moves once a minute.
 */
let clock = $state(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;
let showingCached = $state(false);

/**
 * Reads the last payload off disk; never starts a refresh.
 *
 * See the `*Cached` group below for why that distinction matters.
 *
 * The flag is set only when something was actually found. An empty key still
 * means "we looked on disk", but reporting `cached` for it would tell the user
 * their data is on screen when every section is in fact showing its sign-in
 * card.
 */
async function peekCached<T>(key: string, empty: T): Promise<T> {
  const data = await cachePeek<T>(key);
  if (data !== null && data !== undefined) showingCached = true;
  return data ?? empty;
}

/** Rust answers `needs_login`; the UI turns that into one clear action. */
export function needsLogin(error: unknown): boolean {
  const message = String(error);
  return message.includes("needs_login") || message.includes("session_expired");
}

export const siakad = {
  get status() {
    return status;
  },
  get loggedIn(): boolean {
    return status?.loggedIn ?? false;
  },
  /** True while the OneUPNVJ window is open and we wait for the capture. */
  get waiting(): boolean {
    return waiting;
  },
  get expiresAt(): number {
    return status?.expiresAt ?? 0;
  },
  /**
   * True when a signed-out read found real cached content on disk, i.e. the
   * page is showing something older than the session.
   */
  get showingCached(): boolean {
    return showingCached;
  },
  /** Minutes left before the hour is up; 0 when unknown or expired. */
  get minutesLeft(): number {
    if (!status?.loggedIn) return 0;
    const left = status.expiresAt * 1000 - clock;
    return left > 0 ? Math.floor(left / 60_000) : 0;
  },

  /**
   * Keeps the countdown honest while the page is open.
   *
   * When the hour runs out the status is re-read, so the sign-in card appears
   * on its own instead of the page pretending to still be signed in. Returns a
   * cleanup function for `onMount`.
   */
  watch(): () => void {
    if (ticker !== null) clearInterval(ticker);
    ticker = setInterval(() => {
      clock = Date.now();
      if (status?.loggedIn && clock >= status.expiresAt * 1000) {
        void siakad.refresh();
      }
    }, 30_000);
    return () => {
      if (ticker !== null) clearInterval(ticker);
      ticker = null;
    };
  },

  async refresh() {
    if (!isTauri()) return;
    try {
      status = await api.siakadStatus();
      clock = Date.now();
      if (status.loggedIn) showingCached = false;
    } catch (e) {
      console.warn("[leads] siakad status unavailable", e);
    }
  },

  /**
   * Marks the session dead on the portal's word, not the clock's.
   *
   * `needs_login` means SIAKAD rejected the cookie. Rust only stamps expiry
   * with its own 55-minute timer, so it can keep answering `loggedIn: true`
   * after the portal has already dropped us — and a page that trusts that
   * answer renders an empty section instead of the sign-in card. The cached
   * pages are left alone: they were read while the session was valid.
   */
  expire() {
    status = { loggedIn: false, capturedAt: status?.capturedAt ?? 0, expiresAt: 0 };
    clock = Date.now();
  },

  /**
   * Opens the login window and waits for the cookie capture.
   *
   * The window closes itself once it reaches `/app`, so polling the status is
   * the only signal available without wiring another event channel.
   */
  async login(): Promise<boolean> {
    if (!isTauri()) return false;
    waiting = true;
    try {
      await api.siakadLogin();
      for (let i = 0; i < 120; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        await siakad.refresh();
        if (siakad.loggedIn) {
          // A fresh session may belong to a different account than the cache.
          await siakad.dropCache();
          return true;
        }
      }
      return false;
    } finally {
      waiting = false;
    }
  },

  /** Drops the session and its cached pages; Moodle stays signed in. */
  async forget(): Promise<void> {
    if (!isTauri()) return;
    await api.siakadForget();
    await siakad.dropCache();
    await siakad.refresh();
  },

  /** Clears the in-memory and on-disk copies without touching the session. */
  async dropCache(): Promise<void> {
    await Promise.all(Object.values(SIAKAD_CACHE).map((key) => forget(key)));
  },

  courses(force = false): Promise<SiakadCourse[]> {
    return cached<SiakadCourse[]>({
      key: SIAKAD_CACHE.courses,
      ttl: TTL.siakad,
      force,
      label: "Loading classes…",
      fetcher: () => api.siakadCourses(),
    });
  },

  fees(force = false): Promise<SiakadFee[]> {
    return cached<SiakadFee[]>({
      key: SIAKAD_CACHE.fees,
      ttl: TTL.siakad,
      force,
      label: "Loading bills…",
      fetcher: () => api.siakadFees(),
    });
  },

  transcript(force = false): Promise<SiakadTranscript> {
    return cached<SiakadTranscript>({
      key: SIAKAD_CACHE.transcript,
      ttl: TTL.siakadTranscript,
      force,
      label: "Loading academic record…",
      fetcher: () => api.siakadTranscript(),
    });
  },

  krs(force = false): Promise<SiakadKrs> {
    return cached<SiakadKrs>({
      key: SIAKAD_CACHE.krs,
      ttl: TTL.siakadKrs,
      force,
      label: "Loading study plan…",
      fetcher: () => api.siakadKrs(),
    });
  },

  edom(force = false): Promise<SiakadEdom> {
    return cached<SiakadEdom>({
      key: SIAKAD_CACHE.edom,
      ttl: TTL.siakadEdom,
      force,
      label: "Checking evaluations…",
      fetcher: () => api.siakadEdom(),
    });
  },

  /**
   * The same reads, for a session that is already gone.
   *
   * When the hour runs out the parsed pages are still on disk, so a page can
   * keep showing what was last read instead of an empty section. These go
   * through `cachePeek`, never `cached()`: a background refresh would reject
   * with `needs_login` and flip the shared sync indicator to offline, which
   * would make Moodle look offline too. Nothing is fetched and nothing is
   * rewritten — a disk read and an empty value when the key is missing.
   */
  krsCached(): Promise<SiakadKrs | null> {
    return peekCached<SiakadKrs | null>(SIAKAD_CACHE.krs, null);
  },

  feesCached(): Promise<SiakadFee[]> {
    return peekCached<SiakadFee[]>(SIAKAD_CACHE.fees, []);
  },

  edomCached(): Promise<SiakadEdom | null> {
    return peekCached<SiakadEdom | null>(SIAKAD_CACHE.edom, null);
  },

  coursesCached(): Promise<SiakadCourse[]> {
    return peekCached<SiakadCourse[]>(SIAKAD_CACHE.courses, []);
  },

  transcriptCached(): Promise<SiakadTranscript | null> {
    return peekCached<SiakadTranscript | null>(SIAKAD_CACHE.transcript, null);
  },
};
