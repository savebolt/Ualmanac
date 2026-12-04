/**
 * Sync status — drives the corner indicator.
 *
 * States:
 *   idle     → nothing requested yet
 *   cached   → showing data from disk cache, a background refresh is running
 *   syncing  → actively fetching from the network, no data on screen yet
 *   synced   → fresh data from the network
 *   offline  → network failed, showing whatever we had
 *   error    → hard failure with no usable cache
 *
 * A single store (not per-request) is intentional: the indicator is a
 * "where is my data from" light, not a progress bar for one call.
 */

export type SyncState =
  | "idle"
  | "cached"
  | "syncing"
  | "synced"
  | "offline"
  | "error";

type Snapshot = {
  state: SyncState;
  /** Epoch ms of the last successful network fetch. */
  lastSyncedAt: number | null;
  /** Human-readable detail for the tooltip / aria-label. */
  detail: string;
  /** How many requests are in flight. */
  pending: number;
};

let snapshot = $state<Snapshot>({
  state: "idle",
  lastSyncedAt: null,
  detail: "Not loaded yet",
  pending: 0,
});

export const sync = {
  get state() {
    return snapshot.state;
  },
  get lastSyncedAt() {
    return snapshot.lastSyncedAt;
  },
  get detail() {
    return snapshot.detail;
  },
  get pending() {
    return snapshot.pending;
  },

  /** Data came from cache; a network refresh is in flight. */
  markCached(detail = "Showing cached data", at: number | null = null) {
    snapshot.pending += 1;
    snapshot.state = "cached";
    snapshot.detail = detail;
    // A cached read still says when the data was fetched. Keep the newest
    // timestamp: a slow page can report an older one after a faster page has
    // already synced.
    if (at) snapshot.lastSyncedAt = Math.max(snapshot.lastSyncedAt ?? 0, at);
  },

  /** Network fetch started with nothing cached to show. */
  markSyncing(detail = "Syncing…") {
    snapshot.pending += 1;
    if (snapshot.state !== "cached") snapshot.state = "syncing";
    snapshot.detail = detail;
  },

  /** Network fetch succeeded. */
  markSynced(detail = "Up to date", at: number = Date.now()) {
    snapshot.pending = Math.max(0, snapshot.pending - 1);
    snapshot.state = "synced";
    snapshot.lastSyncedAt = Math.max(snapshot.lastSyncedAt ?? 0, at);
    snapshot.detail = detail;
  },

  /** Network failed but we still have cache to display. */
  markOffline(detail = "Offline — showing cached data") {
    snapshot.pending = Math.max(0, snapshot.pending - 1);
    snapshot.state = "offline";
    snapshot.detail = detail;
  },

  /** Network failed and there is nothing usable to show. */
  markError(detail = "Could not load data") {
    snapshot.pending = Math.max(0, snapshot.pending - 1);
    snapshot.state = "error";
    snapshot.detail = detail;
  },

  reset() {
    snapshot.pending = 0;
    snapshot.state = "idle";
    snapshot.detail = "Not loaded yet";
  },
};

/** "3 min ago" style relative time, for the indicator tooltip. */
export function relativeTime(ts: number | null): string {
  if (!ts) return "never";
  const secs = Math.round((Date.now() - ts) / 1000);
  if (secs < 5) return "just now";
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
