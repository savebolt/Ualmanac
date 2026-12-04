/**
 * Account list state — the multi-account surface shared by the topbar and
 * settings.
 *
 * Rust owns the truth: `accounts.json`, the active id, and the per-account data
 * folders. This store only mirrors what the commands return, so every method
 * replaces `list` from the reply instead of mutating it locally. That matters
 * because a switch also changes `activeId` on the Rust side (notify, SIAKAD and
 * the Moodle cookies are reset there), and guessing would drift.
 *
 * Switching is deliberately a full page reload: `courses`, `deadlines`,
 * `grades` and `profile` are already populated with the previous account's data
 * and must not be soft-reset.
 */

import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "$lib/api";

export type AccountInfo = {
  id: string;
  label: string;
  /**
   * The sign-in identity Moodle reports. `email` is empty on this portal, so the
   * account rows show `name` instead — without it two accounts would both read
   * "Account 2" with nothing to tell them apart.
   */
  name: string | null;
  email: string | null;
  userid: number | null;
  canLogin: boolean;
};

type ListReply = {
  activeId: string | null;
  canLogin: boolean;
  accounts: AccountInfo[];
};

type ForgetReply = {
  activeId: string | null;
  accounts: AccountInfo[];
};

type RenameReply = {
  accounts: AccountInfo[];
};

type AddReply = {
  id: string;
  /**
   * Android activates the new account immediately: there is no second login
   * window, so the token is collected by the browser handshake afterwards. A
   * reload is what drops the previous account's stores and shows the login
   * screen for the new, still token-less entry.
   */
  needsLogin?: boolean;
};

type SwitchReply = {
  activeId: string;
};

let list = $state<AccountInfo[]>([]);
let activeId = $state<string | null>(null);
let canLogin = $state(false);
let loading = $state(false);
let error = $state("");

/**
 * True while a load is in flight, so a second caller waits for the first
 * instead of firing a duplicate request (hot reload, StrictMode, a mount plus
 * the `accounts-changed` event arriving together).
 */
let inflight: Promise<void> | null = null;

/** Turns a rejection into one lowercase line; no stack traces in the UI. */
function readable(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const message = raw.trim();
  if (!message) return "something went wrong.";
  return message.charAt(0).toLowerCase() + message.slice(1);
}

export const accountsStore = {
  get list(): AccountInfo[] {
    return list;
  },
  get activeId(): string | null {
    return activeId;
  },
  /** The entry the app is currently signed in as, if the list has loaded. */
  get active(): AccountInfo | null {
    if (activeId === null) return null;
    return list.find((a) => a.id === activeId) ?? null;
  },
  get canLogin(): boolean {
    return canLogin;
  },
  get loading(): boolean {
    return loading;
  },
  get error(): string {
    return error;
  },

  /**
   * Reads the account list. Safe to call twice: a second caller joins the
   * request already in flight rather than starting another one.
   */
  async load(): Promise<void> {
    if (inflight) return inflight;
    if (!isTauri()) return;
    error = "";
    loading = true;
    inflight = (async () => {
      try {
        const reply = await invoke<ListReply>("accounts_list");
        list = reply.accounts;
        activeId = reply.activeId;
        canLogin = reply.canLogin;
      } catch (e) {
        error = readable(e);
      } finally {
        loading = false;
        inflight = null;
      }
    })();
    return inflight;
  },

  /**
   * Opens a login window with a fresh webview profile for the new account.
   *
   * The switch happens on the Rust side once the login window reports a
   * session, so this only refreshes the list here — a reload in the middle of
   * that flow would kill the window the user is typing in.
   */
  async add(label?: string): Promise<void> {
    if (!isTauri()) return;
    error = "";
    loading = true;
    let needsLogin = false;
    try {
      const reply = await invoke<AddReply>("account_add", label ? { label } : {});
      needsLogin = reply.needsLogin === true;
    } catch (e) {
      error = readable(e);
    } finally {
      loading = false;
    }
    // Android: no login window to protect, and the new entry is already the
    // active one, so the old account's pages must go before anything else is
    // shown under the new name.
    if (needsLogin) {
      location.assign("/");
      return;
    }
    await accountsStore.load();
  },

  /**
   * Switches account, then reloads the whole app.
   *
   * The reload is what discards the stores that already hold the old account's
   * data (`courses`, `deadlines`, `grades`, `profile`); a full page load also
   * drops the in-memory cache map, so nothing has to be cleared by hand.
   *
   * `clearCache()` must NOT be called here: by the time `account_switch`
   * returns, the backend's active account is already the new one, so
   * `cache_clear` would delete the *new* account's on-disk cache — the data that
   * makes the first visit offline-capable.
   */
  async switch(id: string): Promise<void> {
    if (!isTauri()) return;
    error = "";
    loading = true;
    let ok = false;
    try {
      await invoke<SwitchReply>("account_switch", { id });
      ok = true;
    } catch (e) {
      error = readable(e);
    } finally {
      // Clear the spinner before the reload so a refusal leaves a usable menu.
      loading = false;
    }
    if (!ok) return;
    location.assign("/");
  },

  /**
   * Forgets an account: its token and its academic data go, its webview profile
   * stays on disk.
   *
   * Forgetting the account in use moves the app onto another one, or signs it
   * out when none is left. Either way the page has to reload: `courses`,
   * `grades`, `deadlines` and `profile` still hold the forgotten student's data,
   * and showing it under another account is exactly the leak this feature
   * exists to prevent.
   */
  async forget(id: string): Promise<void> {
    if (!isTauri()) return;
    const wasActive = activeId === id;
    error = "";
    loading = true;
    try {
      const reply = await invoke<ForgetReply>("account_forget", { id });
      list = reply.accounts;
      activeId = reply.activeId;
    } catch (e) {
      error = readable(e);
      loading = false;
      return;
    }
    loading = false;
    if (wasActive) location.assign("/");
  },

  async rename(id: string, label: string): Promise<void> {
    if (!isTauri()) return;
    error = "";
    loading = true;
    try {
      const reply = await invoke<RenameReply>("account_rename", { id, label });
      list = reply.accounts;
    } catch (e) {
      error = readable(e);
    } finally {
      loading = false;
    }
  },
};
