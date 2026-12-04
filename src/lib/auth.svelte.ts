/**
 * Auth + session state, shared across routes.
 */

import { api } from "$lib/api";

let loggedIn = $state(false);
let ready = $state(false);
let busy = $state(false);
let error = $state("");
/** Whether a browser handshake was started and has not answered yet. */
let waiting = $state(false);

export const auth = {
  get loggedIn() {
    return loggedIn;
  },
  get ready() {
    return ready;
  },
  get busy() {
    return busy;
  },
  get error() {
    return error;
  },
  get waiting() {
    return waiting;
  },

  setLoggedIn(value: boolean) {
    loggedIn = value;
  },
  setError(value: string) {
    error = value;
  },

  async init() {
    busy = true;
    try {
      loggedIn = await api.checkSession();
    } catch (e) {
      error = String(e);
      loggedIn = false;
    } finally {
      busy = false;
      ready = true;
    }
  },

  /**
   * Refresh the session after a deep link was taken in.
   *
   * A cold start that arrives through the link has already stored the token by
   * the time this runs, but `init()` read the session before that and answered
   * "not signed in". Re-checking is what turns the stored token into a signed-in
   * shell without asking the user to press Login again.
   */
  async refreshSession() {
    try {
      loggedIn = await api.checkSession();
      if (loggedIn) error = "";
    } catch {
      // The boot error from `init()` already says what is wrong; a failed
      // re-check is not a second, better message.
    }
  },

  /**
   * Starts the handshake.
   *
   * On desktop the login window finishes it and `session-ready` arrives on its
   * own; on mobile the browser does and the deep link comes back through
   * `complete()`. Either way the token lands asynchronously, so `waiting` stays
   * true after this resolves — a login screen that dropped back to the button
   * would invite a second handshake that overwrites the first passport.
   *
   * Safe to press again. The Rust side reuses the pending passport rather than
   * minting a new one, so a second press re-opens the same `launch.php` call
   * instead of burning the handshake the first press started.
   */
  async login() {
    error = "";
    busy = true;
    waiting = true;
    try {
      await api.openLogin();
    } catch (e) {
      error = String(e);
      waiting = false;
    } finally {
      busy = false;
    }
  },

  cancelLogin() {
    waiting = false;
  },

  /**
   * Feeds a `leads-upnvj://token=…` link to the Rust side.
   *
   * Used for both the real deep link and the paste fallback. `complete_login`
   * validates the URL against the passport from the last `login()`, so a wrong
   * or forged link fails here and never reaches the token store.
   */
  async complete(url: string) {
    busy = true;
    try {
      await api.completeLogin(url);
      loggedIn = true;
      waiting = false;
      error = "";
    } catch (e) {
      // `waiting` is left alone on purpose. A stale link — the browser
      // reopening the app with last week's `leads-upnvj://` — fails with
      // `no_login_in_progress`, and that must not cancel a handshake that is
      // still running: the real reply then arrives with the button already
      // back to "Login", which reads as a silent failure. Only an explicit
      // Cancel, or a token that actually landed, ends the wait.
      error = String(e);
    } finally {
      busy = false;
    }
  },

  /**
   * Asks `launch.php` for the token, once the user is back from the browser.
   *
   * The site's Mobile app login type is app-only, so `launch.php` answers
   * "Plugin not enabled or configured." until the browser holds a Moodle
   * session. `login()` therefore opens the login page, and this runs when the
   * app returns to the foreground: by then the session exists and Moodle
   * answers with the `leads-upnvj://` deep link that `complete()` takes.
   *
   * Only runs while a handshake is pending, so switching apps for any other
   * reason does not fire a stray request. Failure stays silent: the login page
   * is still in front of the user, and `waiting` keeps the UI honest.
   */
  async requestToken() {
    if (!waiting || loggedIn || busy) return;
    try {
      await api.requestLoginToken();
    } catch {
      // Not signed in yet, or the browser never opened. The user is still on
      // the login screen with the button to hand; no second error message.
    }
  },

  async logout() {
    await api.logout();
    loggedIn = false;
    waiting = false;
  },
};
