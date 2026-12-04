<script lang="ts">
  import { onMount, tick } from "svelte";
  import { theme } from "$lib/theme.svelte";
  import { shell } from "$lib/shell.svelte";
  import { profileStore, initials } from "$lib/profile.svelte";
  import { personName } from "$lib/format";
  import { clearCache, isTauri } from "$lib/api";
  import { clearPageMemory } from "$lib/memory";
  import { sync, relativeTime } from "$lib/sync.svelte";
  import { SKINS } from "$lib/skins";
  import ThemePreview from "$lib/components/theme/ThemePreview.svelte";
  import ThemeRail from "$lib/components/theme/ThemeRail.svelte";
  import ThemeStudio from "$lib/components/theme/ThemeStudio.svelte";
  import AppearanceStudio from "$lib/components/theme/AppearanceStudio.svelte";
  import type { ThemeId } from "$lib/themes";
  import {
    NOTIFY_TIER_LABELS,
    NOTIFY_TIER_ORDER,
    type NavHotkeys,
    type NotifyDelivery,
    type NotifyEvents,
    type NotifySettings,
    type NotifyTier,
  } from "$lib/settings";
  import { notify } from "$lib/notify.svelte";
  import { siakad } from "$lib/siakad.svelte";
  import { accountsStore } from "$lib/accounts.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Switch from "$lib/components/Switch.svelte";

  let clearing = $state(false);
  let cleared = $state(false);
  let resetArmed = $state(false);
  let resetDone = $state(false);
  let resetTimer: ReturnType<typeof setTimeout> | undefined;
  let version = $state("");
  let toastMsg = $state("");
  let toastOk = $state<boolean | null>(null);
  let forgetting = $state(false);
  let sessionError = $state("");

  // Accounts: one rename at a time, one armed Forget at a time.
  let renamingId = $state<string | null>(null);
  let renameDraft = $state("");
  let renameInput = $state<HTMLInputElement | null>(null);
  let forgetArmed = $state<string | null>(null);
  let forgetTimer: ReturnType<typeof setTimeout> | undefined;

  const nset = $derived(theme.settings.notify);
  /** Android owns the notification shade and has no tray or Run key. */
  const onAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent);
  const DELIVERY_OPTIONS: Array<[NotifyDelivery, string]> = [
    ["popup", "Pop-up"],
    ["sound", "Sound"],
    ["silent", "Silent"],
  ];

  /** The rail and the section ids, in reading order. */
  const ALL_GROUPS: Array<[id: string, label: string]> = [
    ["profile", "Profile"],
    ["accounts", "Accounts"],
    ["appearance", "Appearance"],
    ["startup", "Startup & tray"],
    ["notifications", "Notifications"],
    ["data", "Data & behaviour"],
    ["about", "About"],
  ];
  const GROUPS = ALL_GROUPS.filter(([id]) => !onAndroid || id !== "startup");

  /**
   * The jump itself, shared by the sub-nav and the arriving hash. The page
   * scrolls inside `main.scroll`, and SvelteKit's hash handling targets the
   * window, so a plain `href="#id"` would land nowhere.
   *
   * `behavior` defaults to the user's motion preference, so a chip click keeps
   * its smooth travel. The arriving hash passes `"auto"`: see `followHash`.
   */
  function scrollToSection(id: string, behavior: ScrollBehavior = motion()) {
    if (!id) return;
    document.getElementById(id)?.scrollIntoView({ behavior, block: "start" });
  }

  /**
   * Sub-nav chips. The anchor stays for keyboard and copy-link; the scroll is
   * prevented and done here, because it has to reach `main.scroll` instead of
   * the window.
   */
  function jumpTo(id: string, e: MouseEvent) {
    e.preventDefault();
    // A deliberate jump outranks the arrival's settle loop.
    cancelSettle();
    scrollToSection(id);
  }

  /** The section named in the address bar, without the leading `#`. */
  function hashTarget(): string {
    const raw = window.location.hash.replace(/^#/, "");
    if (!raw) return "";
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  /** The pane the page actually scrolls in: `main.scroll` in the layout. */
  function scrollPane(el: HTMLElement): HTMLElement | null {
    const own = el.closest("main.scroll");
    if (own instanceof HTMLElement) return own;
    const pane = document.querySelector("main.scroll");
    return pane instanceof HTMLElement ? pane : null;
  }

  /** Cancels the settle loop of an earlier hash, and its input listeners. */
  let hashToken = 0;
  let hashRelease: AbortController | null = null;

  function cancelSettle() {
    hashToken += 1;
    hashRelease?.abort();
    hashRelease = null;
  }

  /** Ceiling for the settle loop: 1.2 s, or 500 ms without any movement. */
  const SETTLE_MS = 1200;
  const QUIET_MS = 500;

  /**
   * Keeps `#id` at the top of the pane while the page finishes loading above
   * it. `#profile` and `#accounts` grow when the profile, the SIAKAD session
   * and the account list arrive, which pushes Appearance down; a viewport
   * parked at a fixed `scrollTop` then shows a section above it, which reads as
   * "the jump was undone".
   *
   * Bounded and quiet: corrections are direct `scrollTop` writes on the pane
   * (never `scrollIntoView`, which would start a competing smooth animation),
   * it gives up after 1.2 s or after a quiet stretch, and any wheel, touch,
   * pointer or key input hands the pane back to the user.
   */
  function settleOn(el: HTMLElement, pane: HTMLElement, release: AbortController) {
    const started = performance.now();
    /**
     * Where the section sits relative to the pane's top edge. This is the one
     * quantity that should hold still: it bakes in the `scroll-margin-top` the
     * jump landed on, and it stays correct whether the content above grew (the
     * value drifts, we correct) or the browser's scroll anchoring absorbed the
     * growth itself (the value holds, we stay out).
     */
    const top = () => el.getBoundingClientRect().top - pane.getBoundingClientRect().top;
    const target = top();
    // Quiet for a fixed span, not a fixed frame count: the late readers land
    // hundreds of milliseconds after mount, so a handful of frames is far too
    // short a window to call the layout settled.
    let lastMove = started;

    const step = () => {
      if (release.signal.aborted) return;
      const now = performance.now();
      const delta = top() - target;
      if (Math.abs(delta) > 4) {
        const before = pane.scrollTop;
        pane.scrollTop += delta;
        // A section near the end of the page cannot always reach the top. If
        // the write was clamped there is nothing left to correct, and writing
        // the same value every frame would only emit scroll events.
        if (Math.abs(pane.scrollTop - before) < 1) {
          release.abort();
          return;
        }
        lastMove = now;
      }
      if (now - lastMove > QUIET_MS || now - started > SETTLE_MS) {
        // Also drops the input listeners the caller registered on this signal.
        release.abort();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  /**
   * Scrolls to whatever `#id` the URL carries.
   *
   * Two writers race here. SvelteKit's `_navigate` owns the other one: after
   * **two** `tick()`s (`@sveltejs/kit/src/runtime/client/client.js:1985-1986`)
   * it runs its own behavior-less scroll of the anchor (line 2011):
   *
   *     deep_linked.scrollIntoView();
   *
   * A `scrollIntoView` with no behaviour is instant, and cancelling an in-flight
   * smooth animation is exactly what an instant scroll does — that cancellation
   * is the visible flick. It also is not aimed at the pane the app scrolls in
   * (`main.scroll`, +layout.svelte:615), so it cannot be relied on to place it.
   *
   * So: wait past both ticks, then land **instantly**, after SvelteKit's write
   * for this navigation, and keep the section pinned while content above it
   * grows.
   *
   * Instant is not a motion-accessibility regression: this is an arrival, not
   * a navigation the user is watching, so there is no travel to show, and a
   * jump that holds is more predictable than a half-played animation. The
   * sub-nav chips still scroll with `motion()`; nothing competes with them.
   */
  async function followHash() {
    const id = hashTarget();
    if (!id) return;

    cancelSettle();
    const release = new AbortController();
    hashRelease = release;
    const token = hashToken;

    await tick();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (token !== hashToken) return;

    scrollToSection(id, "auto");

    const el = document.getElementById(id);
    if (!el) return;
    const pane = scrollPane(el);
    if (!pane) return;

    const stop = () => release.abort();
    // `pointerdown` also covers a scrollbar drag, which fires neither wheel nor
    // touchstart.
    window.addEventListener("pointerdown", stop, { passive: true, signal: release.signal });
    window.addEventListener("wheel", stop, { passive: true, signal: release.signal });
    window.addEventListener("touchstart", stop, { passive: true, signal: release.signal });
    window.addEventListener("keydown", stop, { signal: release.signal });

    settleOn(el, pane, release);
  }

  /** Smooth only when neither the app setting nor the OS asks for less motion. */
  function motion(): ScrollBehavior {
    const os =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return theme.settings.reduceMotion || os ? "auto" : "smooth";
  }

  const eventRows: Array<[keyof NotifyEvents, string]> = [
    ["newDeadline", "New deadline"],
    ["changedDeadline", "Deadline changed"],
    ["moodleNotification", "Moodle message"],
    ["sessionExpired", "Session expired"],
    ["syncFailed", "Sync trouble"],
  ];

  function setNotify(patch: Partial<NotifySettings>) {
    void theme.update({ notify: { ...theme.settings.notify, ...patch } });
  }

  function toggleTier(tier: NotifyTier) {
    const chosen = nset.tiers.includes(tier);
    // Keep the stored list in scheduler order regardless of click order.
    const tiers = NOTIFY_TIER_ORDER.filter((t) =>
      t === tier ? !chosen : nset.tiers.includes(t),
    );
    setNotify({ tiers });
  }

  function setEvent(key: keyof NotifyEvents, value: boolean) {
    setNotify({ events: { ...nset.events, [key]: value } });
  }

  function clockChange(e: Event, key: "digestAt" | "quietStart" | "quietEnd") {
    const value = (e.target as HTMLInputElement).value;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return;
    if (key === "digestAt") setNotify({ digestAt: value });
    else if (key === "quietStart") setNotify({ quietStart: value });
    else setNotify({ quietEnd: value });
  }

  async function testToast() {
    const result = await notify.test();
    toastOk = result.ok;
    toastMsg = result.message;
  }

  function pausedLabel(): string {
    return new Date(notify.pausedUntil * 1000).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function clear() {
    clearing = true;
    try {
      await clearCache();
      cleared = true;
      setTimeout(() => (cleared = false), 2200);
    } finally {
      clearing = false;
    }
  }

  /**
   * Two-step reset: the first click arms the button for four seconds, the
   * second one clears page memory. No native confirm(), which the WebView
   * renders inconsistently.
   */
  function resetMemory() {
    if (!resetArmed) {
      resetArmed = true;
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => (resetArmed = false), 4000);
      return;
    }
    clearTimeout(resetTimer);
    resetArmed = false;
    clearPageMemory();
    resetDone = true;
    setTimeout(() => (resetDone = false), 2200);
  }

  /** One line for the session badge: rounded down, never a fake zero. */
  function sessionLeft(): string {
    const min = siakad.minutesLeft;
    if (min <= 0) return "session ending";
    return min === 1 ? "1 min left" : `${min} min left`;
  }

  function sessionTone(): "success" | "warn" {
    return siakad.minutesLeft <= 5 ? "warn" : "success";
  }

  async function signInSiakad() {
    sessionError = "";
    try {
      if (!(await siakad.login())) sessionError = "Sign-in was not completed.";
    } catch (e) {
      sessionError = String(e);
    }
  }

  async function forgetSiakad() {
    sessionError = "";
    forgetting = true;
    try {
      await siakad.forget();
    } catch (e) {
      sessionError = String(e);
    } finally {
      forgetting = false;
    }
  }

  /** Drops an armed Forget, so only one account can be pending at a time. */
  function disarmForget() {
    clearTimeout(forgetTimer);
    forgetArmed = null;
  }

  /**
   * Rename happens inline, in the row itself: no dialog, no prompt(). The store
   * trims and rejects; this only decides when to send it.
   */
  async function startRename(id: string, label: string) {
    disarmForget();
    renamingId = id;
    renameDraft = label;
    await tick();
    renameInput?.select();
  }

  function cancelRename() {
    renamingId = null;
    renameDraft = "";
  }

  function commitRename(id: string, current: string) {
    if (renamingId !== id) return;
    const label = renameDraft;
    cancelRename();
    if (label === current) return;
    void accountsStore.rename(id, label);
  }

  function renameKey(e: KeyboardEvent, id: string, current: string) {
    if (e.key === "Enter") {
      e.preventDefault();
      commitRename(id, current);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancelRename();
    }
  }

  /**
   * Two-step Forget: the first click arms for four seconds, the second one
   * sends it. Leaving the button disarms, so a stray click never deletes.
   */
  function forgetAccount(id: string) {
    if (forgetArmed !== id) {
      disarmForget();
      forgetArmed = id;
      forgetTimer = setTimeout(() => (forgetArmed = null), 4000);
      return;
    }
    disarmForget();
    void accountsStore.forget(id);
  }

  onMount(() => {
    shell.setTitle("Settings");
    shell.unregister();
    if (!profileStore.data) profileStore.load();
    void siakad.refresh();
    // Keeps "x min left" honest on a page left open past the hour.
    const stopWatch = siakad.watch();
    if (isTauri()) {
      void notify.refresh();
      // Not needed by the topbar path, but this page must survive a direct
      // navigation that skipped the layout's session check.
      void accountsStore.load();
      import("@tauri-apps/api/app")
        .then((m) => m.getVersion())
        .then((v) => (version = v))
        .catch(() => {});
    }
    // Arriving at /settings#appearance (theme switcher, nav sheet) needs the
    // same hand-scroll as the chips: the hash names a window anchor, but the
    // page scrolls inside `main.scroll`.
    void followHash();
    // A second click only changes the hash, no navigation and no remount.
    const onHashChange = () => void followHash();
    window.addEventListener("hashchange", onHashChange);
    return () => {
      cancelSettle();
      stopWatch();
      window.removeEventListener("hashchange", onHashChange);
    };
  });
</script>

<div class="page">
  <div class="page-head">
    <div>
      <p class="eyebrow">Preferences</p>
      <h1>Settings</h1>
      <p class="sub">Appearance, data, and account</p>
    </div>
  </div>

  <!-- ------------------------------------------------------------- rail -->
  <nav class="subnav" aria-label="Settings sections">
    {#each GROUPS as [id, label] (id)}
      <a class="jump" href="#{id}" onclick={(e) => jumpTo(id, e)}>{label}</a>
    {/each}
  </nav>

  <!-- ---------------------------------------------------------- profile -->
  <section class="block alm-plate" id="profile">
    <h2 class="bh">Profile</h2>
    <div class="acct">
      <span class="ava">
        {#if profileStore.data?.userpictureurl}
          <img src={profileStore.data.userpictureurl} alt="" />
        {:else}
          {initials(personName(profileStore.data?.fullname))}
        {/if}
      </span>
      <div class="grow">
        <p class="aname">{personName(profileStore.data?.fullname, "—")}</p>
        <p class="aun mono">{profileStore.data?.username ?? ""}</p>
      </div>
      {#if profileStore.data?.userid}
        <Badge tone="accent">ID {profileStore.data.userid}</Badge>
      {/if}
    </div>
    <p class="note">
      You're signed in with a long-lived Moodle token, so you stay logged in for weeks at a time.
    </p>

    <div class="subsection">
      <div class="rowline">
        <div class="grow">
          <p class="rl-title">SIAKAD session</p>
          <p class="rl-sub">
            {#if siakad.loggedIn}
              The academic portal keeps its own one-hour session. Grades, study plan, bills and
              class schedule read from it until it ends.
            {:else}
              Not connected. Grades, study plan, bills and class schedule stay empty until you
              sign in.
            {/if}
          </p>
          {#if sessionError}<p class="sess-err">{sessionError}</p>{/if}
        </div>
        {#if siakad.loggedIn}
          <Badge tone={sessionTone()}>{sessionLeft()}</Badge>
          <button class="act" onclick={forgetSiakad} disabled={forgetting}>
            <Icon name="logout" size={13} />
            {forgetting ? "Signing out…" : "Forget session"}
          </button>
        {:else}
          <button class="act" onclick={signInSiakad} disabled={siakad.waiting}>
            <Icon name="external" size={13} />
            {siakad.waiting ? "Waiting…" : "Sign in"}
          </button>
        {/if}
      </div>
    </div>
  </section>

  <!-- --------------------------------------------------------- accounts -->
  <section class="block alm-plate" id="accounts">
    <h2 class="bh">Accounts</h2>

    <p class="note acc-intro">
      Run more than one student identity in this install. Each account keeps its own Google
      session and its own courses, grades and portal session; switching never mixes them.
    </p>

    {#if accountsStore.error}
      <p class="acc-err" role="alert">{accountsStore.error}</p>
    {/if}

    {#if accountsStore.loading && accountsStore.list.length === 0}
      <p class="note acc-empty">Reading the account list…</p>
    {:else if accountsStore.list.length === 0}
      <p class="note acc-empty">No accounts stored yet.</p>
    {/if}

    <div class="acc-list">
      {#each accountsStore.list as account (account.id)}
        {@const isActive = account.id === accountsStore.activeId}
        {@const armed = forgetArmed === account.id}
        <div class="rowline acc-row" class:on={isActive} data-account={account.id}>
          <span class="acc-mark" aria-hidden="true">
            <Icon name={isActive ? "check" : "user"} size={15} />
          </span>

          <div class="grow">
            {#if renamingId === account.id}
              <input
                class="acc-input"
                type="text"
                bind:value={renameDraft}
                bind:this={renameInput}
                aria-label="Account label"
                onkeydown={(e) => renameKey(e, account.id, account.label)}
                onblur={() => commitRename(account.id, account.label)}
              />
            {:else}
              <p class="rl-title acc-lbl">{account.label}</p>
            {/if}
            {#if account.name ?? account.email}
              <p class="rl-sub mono acc-sub">{account.name ?? account.email}</p>
            {/if}
          </div>

          {#if isActive}
            <Badge tone="muted">Active</Badge>
          {/if}

          <div class="acts">
            {#if !isActive}
              <button
                class="act"
                onclick={() => accountsStore.switch(account.id)}
                disabled={accountsStore.loading}
                aria-label="Switch to {account.label}"
              >
                <Icon name="arrow-right" size={13} />
                Switch
              </button>
            {/if}
            {#if renamingId === account.id}
              <button class="act" onclick={() => commitRename(account.id, account.label)}>
                <Icon name="check" size={13} />
                Save
              </button>
            {:else}
              <button
                class="act"
                onclick={() => startRename(account.id, account.label)}
                disabled={accountsStore.loading}
                aria-label="Rename {account.label}"
              >
                Rename
              </button>
            {/if}
            <button
              class="act"
              class:armed
              onclick={() => forgetAccount(account.id)}
              onblur={() => {
                if (forgetArmed === account.id) disarmForget();
              }}
              disabled={accountsStore.loading}
              aria-label={armed ? `Confirm forgetting ${account.label}` : `Forget ${account.label}`}
            >
              <Icon name="logout" size={13} />
              {armed ? "Click again to forget" : "Forget"}
            </button>
          </div>
        </div>
      {/each}
    </div>

    <div class="acc-foot">
      {#if accountsStore.canLogin}
        <button class="act" onclick={() => accountsStore.add()} disabled={accountsStore.loading}>
          <Icon name="user" size={14} />
          Add account
        </button>
      {:else}
        <p class="note acc-limited">Adding accounts is not available on this platform.</p>
      {/if}
    </div>

    <p class="note">
      Forget drops the token and the account's academic data. On Windows its browser
      profile stays on disk, so adding the same student again skips the account picker.
      On Android the browser session is shared, so a second student has to sign out of
      Moodle there first.
    </p>
  </section>

  <!-- ------------------------------------------------------ appearance -->
  <section class="block alm-plate" id="appearance">
    <h2 class="bh">Appearance</h2>

    <div class="preview-wrap">
      <ThemePreview />
    </div>

    <ThemeRail value={theme.current} onpick={(id) => theme.setTheme(id)} />

    <div class="tune">
      {#if theme.current === "custom"}
        <ThemeStudio />
      {:else}
        <div class="fork">
          <div class="grow">
            <p class="rl-title">Make it yours</p>
            <p class="rl-sub">
              Keep this palette as a starting point, then change the canvas, accent and ink.
              The other 21 tokens follow.
            </p>
          </div>
          <button
            class="fork-btn"
            onclick={() => theme.useCustomFrom(theme.current as ThemeId)}
          >
            Tune this theme…
          </button>
        </div>
      {/if}
    </div>

    <details class="appear" open>
      <summary>
        <span class="sum-title">Backdrop and surfaces</span>
        <span class="sum-sub">Transparency, wallpaper, density, window effect</span>
      </summary>
      <div class="appear-body">
        <AppearanceStudio />
      </div>
    </details>

    <div class="subsection">
      <h3 class="sh">Layout</h3>
      <p class="note">
        Colour and layout are independent — pick any combination. Layout changes the type,
        corners, rules and motion, never the data.
      </p>
      <div class="themes skins">
        {#each SKINS as s (s.id)}
          <button
            class="tcard"
            class:on={theme.currentSkin === s.id}
            data-skin={s.id}
            onclick={() => theme.setSkin(s.id)}
          >
            <span class="sprev">
              <span class="sp-head">Aa</span>
              <span class="sp-line"></span>
              <span class="sp-line short"></span>
            </span>
            <span class="tname">
              {s.name}
              {#if theme.currentSkin === s.id}<Icon name="check" size={14} />{/if}
            </span>
            <span class="shint">{s.hint}</span>
          </button>
        {/each}
      </div>
    </div>
  </section>

  <!-- --------------------------------------------------- startup and tray -->
  {#if !onAndroid}
    <section class="block alm-plate" id="startup">
      <h2 class="bh">Startup &amp; tray</h2>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Keep running in the tray</p>
          <p class="rl-sub">
            Closing the window hides LeADS instead of quitting, so reminders still arrive.
            Turn this off to make the close button quit.
          </p>
        </div>
        <Switch
          on={nset.keepInTray}
          onchange={(v) => setNotify({ keepInTray: v })}
          label="Toggle close to tray"
        />
      </div>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Start with Windows</p>
          <p class="rl-sub">
            Opens at sign-in so reminders are ready without launching LeADS first. On by
            default; turn it off if you would rather start it yourself.
          </p>
        </div>
        <Switch
          on={nset.autostart}
          onchange={(v) => setNotify({ autostart: v })}
          label="Toggle start with Windows"
        />
      </div>
    </section>
  {/if}

  <!-- ----------------------------------------------------- notifications -->
  <section class="block alm-plate" id="notifications">
    <h2 class="bh">Notifications</h2>

    <div class="rowline">
      <div class="grow">
        <p class="rl-title">Deadline reminders</p>
        <p class="rl-sub">
          Reminders are sent by the app itself, not the browser. On desktop they keep working
          while the window is minimised or closed to the tray; on Android they are scheduled
          with the system, so they still arrive after LeADS is closed.
        </p>
      </div>
      <Switch
        on={nset.enabled}
        onchange={(v) => setNotify({ enabled: v })}
        label="Toggle reminders"
      />
    </div>

    {#if nset.enabled}
      <div class="rowline stack">
        <div class="grow">
          <p class="rl-title">Reminder times</p>
          <p class="rl-sub">
            Week, 3-day and 1-day reminders arrive together as one digest. The rest are
            individual toasts before the deadline.
          </p>
        </div>
        <div class="tiers">
          {#each NOTIFY_TIER_ORDER as tier (tier)}
            <button
              class="tier"
              class:on={nset.tiers.includes(tier)}
              aria-pressed={nset.tiers.includes(tier)}
              onclick={() => toggleTier(tier)}
            >
              {#if nset.tiers.includes(tier)}<Icon name="check" size={12} />{/if}
              {NOTIFY_TIER_LABELS[tier]}
            </button>
          {/each}
        </div>
      </div>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Digest time</p>
          <p class="rl-sub">When the grouped week/day reminders are delivered.</p>
        </div>
        <input
          class="sel mono clock"
          type="time"
          value={nset.digestAt}
          aria-label="Digest time"
          onchange={(e) => clockChange(e, "digestAt")}
        />
      </div>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Quiet hours</p>
          <p class="rl-sub">
            No toasts in this window. Reminders that pass are skipped, not replayed in the
            morning.
          </p>
        </div>
        <div class="times">
          <input
            class="sel mono clock"
            type="time"
            value={nset.quietStart}
            aria-label="Quiet hours start"
            onchange={(e) => clockChange(e, "quietStart")}
          />
          <span class="muted small">to</span>
          <input
            class="sel mono clock"
            type="time"
            value={nset.quietEnd}
            aria-label="Quiet hours end"
            onchange={(e) => clockChange(e, "quietEnd")}
          />
        </div>
      </div>

      {#if onAndroid}
        <div class="rowline stack">
          <div class="grow">
            <p class="rl-title">Notification style</p>
            <p class="rl-sub">
              Pop-up shows a banner and plays a sound. Sound only appears in the shade with
              a sound; Silent appears without either.
            </p>
          </div>
          <div class="tiers">
            {#each DELIVERY_OPTIONS as [value, label] (value)}
              <button
                class="tier"
                class:on={nset.delivery === value}
                aria-pressed={nset.delivery === value}
                onclick={() => setNotify({ delivery: value })}
              >
                {#if nset.delivery === value}<Icon name="check" size={12} />{/if}
                {label}
              </button>
            {/each}
          </div>
        </div>

        <div class="rowline">
          <div class="grow">
            <p class="rl-title">Pin next deadline</p>
            <p class="rl-sub">
              Keeps the next deadline visible in the notification shade until it is due or
              marked done. The pinned card stays silent.
            </p>
          </div>
          <Switch
            on={nset.pinned}
            onchange={(v) => setNotify({ pinned: v })}
            label="Toggle pinned next deadline"
          />
        </div>
      {/if}

      <div class="rowline stack">
        <div class="grow">
          <p class="rl-title">Other events</p>
          <p class="rl-sub">Besides the scheduled reminder tiers.</p>
        </div>
        <div class="tiers">
          {#each eventRows as [key, label] (key)}
            <button
              class="tier"
              class:on={nset.events[key]}
              aria-pressed={nset.events[key]}
              onclick={() => setEvent(key, !nset.events[key])}
            >
              {#if nset.events[key]}<Icon name="check" size={12} />{/if}
              {label}
            </button>
          {/each}
        </div>
      </div>

      {#if notify.scheduled > 0}
        <div class="rowline">
          <div class="grow">
            <p class="rl-title">Scheduled on device</p>
            <p class="rl-sub">
              {notify.scheduled} reminder{notify.scheduled === 1 ? "" : "s"} armed with the
              system from cached deadlines, so no connection is needed when they fire.
            </p>
          </div>
        </div>
      {/if}

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Test and pause</p>
          <p class="rl-sub">
            {#if toastMsg}
              {toastMsg}
            {:else if notify.paused}
              Paused until {pausedLabel()}. Reminders resume on their own.
            {:else}
              Send a sample notification to check that the system allows LeADS to notify you.
            {/if}
          </p>
        </div>
        <div class="acts">
          {#if notify.paused}
            <button class="act" onclick={() => notify.resume()} disabled={!isTauri()}>
              Resume
            </button>
          {:else}
            <button class="act" onclick={() => notify.pause(60)} disabled={!isTauri()}>
              Pause 1 h
            </button>
          {/if}
          <button class="act" onclick={testToast} disabled={!isTauri() || notify.busy}>
            <Icon name="bell" size={14} />
            {notify.busy ? "Sending…" : "Test toast"}
          </button>
        </div>
      </div>
    {/if}
  </section>

  <!-- ------------------------------------------------- data and behaviour -->
  <section class="block alm-plate" id="data">
    <h2 class="bh">Data &amp; behaviour</h2>
    <div class="rowline">
      <div class="grow">
        <p class="rl-title">Cache</p>
        <p class="rl-sub">
          Courses, grades, and deadlines are cached on disk so the app opens instantly.
          {#if sync.lastSyncedAt}Last synced {relativeTime(sync.lastSyncedAt)}.{/if}
        </p>
      </div>
      <button class="act" onclick={clear} disabled={clearing}>
        <Icon name="refresh" size={14} />
        {cleared ? "Cleared" : clearing ? "Clearing…" : "Clear cache"}
      </button>
    </div>

    <div class="rowline">
      <div class="grow">
        <p class="rl-title">Page memory</p>
        <p class="rl-sub">
          Filters, search text, open discussions and the last page you visited. Logging out
          clears this too; theme and layout stay.
        </p>
      </div>
      <button
        class="act"
        class:armed={resetArmed}
        onclick={resetMemory}
        aria-label={resetArmed ? "Confirm reset of page memory" : "Reset page memory"}
      >
        <Icon name="refresh" size={14} />
        {resetDone ? "Reset" : resetArmed ? "Click again to reset" : "Reset page memory"}
      </button>
    </div>

    <div class="subsection">
      <h3 class="sh">Background refresh</h3>
      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Auto-refresh</p>
          <p class="rl-sub">Refresh data in the background so it's always current.</p>
        </div>
        <Switch
          on={theme.settings.autoRefresh}
          onchange={(v) => theme.update({ autoRefresh: v })}
          label="Toggle auto-refresh"
        />
      </div>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Refresh interval</p>
          <p class="rl-sub">How often background refreshes run.</p>
        </div>
        <select
          class="sel mono"
          value={theme.settings.refreshMinutes}
          onchange={(e) => theme.update({ refreshMinutes: Number((e.target as HTMLSelectElement).value) })}
          disabled={!theme.settings.autoRefresh}
        >
          {#each [5, 10, 15, 30, 60] as m (m)}
            <option value={m}>{m} min</option>
          {/each}
        </select>
      </div>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Show past deadlines</p>
          <p class="rl-sub">
            Fetch deadlines from past semesters too. Off keeps things fast and focused on the current term.
          </p>
        </div>
        <Switch
          on={theme.settings.showPastDeadlines}
          onchange={(v) => theme.update({ showPastDeadlines: v })}
          label="Toggle past deadlines"
        />
      </div>
    </div>

    <div class="subsection">
      <h3 class="sh">Interface</h3>
      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Reduce motion</p>
          <p class="rl-sub">
            Jump straight to a section instead of scrolling smoothly. Your operating system's
            own reduced-motion preference is always honoured as well.
          </p>
        </div>
        <Switch
          on={theme.settings.reduceMotion}
          onchange={(v) => theme.update({ reduceMotion: v })}
          label="Toggle reduced motion"
        />
      </div>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Back / forward shortcut</p>
          <p class="rl-sub">
            Walk through the pages you opened, scroll position included. The arrows in the
            topbar do the same.
          </p>
        </div>
        <select
          class="sel mono"
          value={theme.settings.navHotkeys}
          onchange={(e) =>
            theme.update({
              navHotkeys: (e.target as HTMLSelectElement).value as NavHotkeys,
            })}
        >
          <option value="alt">Alt + ← →</option>
          <option value="ctrl">Ctrl + ← →</option>
          <option value="off">Off</option>
        </select>
      </div>

      <div class="rowline">
        <div class="grow">
          <p class="rl-title">Reopen where you left off</p>
          <p class="rl-sub">
            Keep the page stack and scroll offsets between launches, so the app opens on
            the last page you read.
          </p>
        </div>
        <Switch
          on={theme.settings.rememberNav}
          onchange={(v) => theme.update({ rememberNav: v })}
          label="Toggle remembering the last page"
        />
      </div>
    </div>
  </section>

  <!-- ----------------------------------------------------------- about -->
  <section class="plain" id="about">
    <h2 class="bh">About</h2>
    <div class="about">
      <p><strong>LeADS</strong>: a desktop companion for UPN Veteran Jakarta's academic systems.</p>
      <p class="muted small">
        Version 0.2.0 · Moodle REST API · runs locally. No data leaves your machine except requests to
        <span class="mono">leads.upnvj.ac.id</span>.
      </p>
      {#if !isTauri()}
        <p class="warnbox">Running in a browser preview — Tauri commands are unavailable.</p>
      {/if}
    </div>
  </section>
</div>

<style>
  .block { position:relative; padding:20px 22px 22px; margin-bottom:24px; scroll-margin-top:calc(2 * 8px + 28px + 12px); }
  .block::after { opacity:0.26; }
  .bh { display:flex; align-items:center; gap:9px; font-family:"Cormorant Garamond",serif; font-size:1.12rem; font-weight:600; text-transform:none; letter-spacing:0; color:#F2F0E8; margin:0 0 16px; padding-bottom:9px; border-bottom:1px solid rgba(80,176,176,0.16); }
  .bh::before { content:""; width:8px; height:8px; flex:none; background:#50B0B0; clip-path:polygon(50% 0,59% 41%,100% 50%,59% 59%,50% 100%,41% 59%,0 50%,41% 41%); }
  .subnav { display:flex; flex-wrap:wrap; align-items:center; gap:6px; position:sticky; top:0; z-index:30; margin:0 calc(-1 * var(--page-pad)) 20px; padding:8px var(--page-pad); background:#01143F; border-bottom:1px solid rgba(80,176,176,0.22); }
  .jump { display:inline-flex; align-items:center; height:28px; padding:0 10px; border:1px solid transparent; border-radius:1px; color:#819EAA; font-size:0.66rem; font-weight:600; letter-spacing:0.08em; text-transform:uppercase; white-space:nowrap; text-decoration:none; font-family:"DM Sans",sans-serif; }
  .jump:hover { color:#F2F0E8; border-color:rgba(80,176,176,0.28); background:#001030; text-decoration:none; } .jump:focus-visible { outline:2px solid #007A9A; outline-offset:1px; }
  .subsection { margin-top:20px; padding-top:16px; border-top:1px solid rgba(80,176,176,0.14); } .sh { margin:0 0 12px; font-family:"Cormorant Garamond",serif; font-size:1.02rem; font-weight:600; color:#F2F0E8; }
  .acct { display:flex; align-items:center; gap:16px; } .ava { width:52px; height:52px; border-radius:1px; background:#001030; border:1px solid rgba(128,192,176,0.28); box-shadow:inset 0 0 0 2px rgba(80,176,176,.04), 0 0 0 3px rgba(80,176,176,.05); display:grid; place-items:center; color:#50B0B0; font-weight:700; font-size:16px; overflow:hidden; flex:none; } .ava img { width:100%; height:100%; object-fit:cover; }
  .aname { margin:0; font-family:"Cormorant Garamond",serif; font-size:1.05rem; font-weight:600; color:#F2F0E8; } .aun { margin:2px 0 0; font-family:"JetBrains Mono",monospace; font-size:12px; color:#819EAA; }
  .note { margin:16px 0 0; font-family:"DM Sans",sans-serif; font-size:0.82rem; color:#819EAA; line-height:1.6; } .sess-err { margin:4px 0 0; font-size:12px; color:#D97878; }
  .acc-intro { margin-top:0; max-width:68ch; } .acc-err { margin:12px 0 0; font-size:12px; line-height:1.55; color:#D9B85B; } .acc-empty { margin-top:12px; color:#5A7A88; } .acc-list { margin-top:12px; }
  .acc-mark { display:grid; place-items:center; width:26px; height:26px; flex:none; border-radius:1px; border:1px solid rgba(80,176,176,0.24); background:#001030; color:#5A7A88; } .acc-row.on .acc-mark { border-color:rgba(0,122,154,0.45); background:rgba(0,122,154,0.14); color:#50B0B0; } .acc-row .rl-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .acc-row.on .rl-title { color:#50B0B0; } .acc-sub { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11.5px; font-family:"JetBrains Mono",monospace; }
  .acc-input { width:100%; max-width:280px; padding:5px 9px; border-radius:1px; border:1px solid #007A9A; background:#001030; color:#F2F0E8; font:inherit; font-size:13px; font-weight:600; } .acc-input:focus { border-color:#0098C0; outline:none; } .acc-foot { display:flex; align-items:center; gap:12px; margin-top:16px; } .acc-limited { margin:0; color:#5A7A88; }
  .themes { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px,1fr)); gap:12px; } .tcard { padding:9px; border:1px solid rgba(80,176,176,0.24); border-radius:1px; background:#001030; box-shadow:inset 0 0 0 1px rgba(128,192,176,.04); cursor:pointer; display:flex; flex-direction:column; gap:8px; transition:border-color 140ms ease, transform 140ms ease; } .skins { margin-top:16px; } .sprev { display:block; padding:8px; border:1px solid rgba(80,176,176,0.20); border-radius:1px; background:#001E50; } .sp-head { display:block; font-family:"Cormorant Garamond",serif; font-size:19px; line-height:1.1; color:#F2F0E8; } .sp-line { display:block; height:1px; margin-top:7px; background:rgba(80,176,176,0.22); } .sp-line.short { width:62%; } .shint { font-size:11px; line-height:1.4; color:#819EAA; text-align:left; font-family:"DM Sans",sans-serif; }
  .tcard:hover { border-color:#007A9A; transform:translateY(-2px); } .tcard.on { border-color:#007A9A; } .preview-wrap { margin-bottom:16px; } .tune { margin-top:20px; padding-top:16px; border-top:1px solid rgba(80,176,176,0.14); }
  .fork { display:flex; align-items:center; gap:16px; } .fork-btn { flex:none; height:32px; padding:0 13px; border:1px solid rgba(80,176,176,0.28); border-radius:1px; background:#001030; color:#F2F0E8; font:inherit; font-size:12px; font-weight:600; cursor:pointer; } .fork-btn:hover { border-color:#007A9A; color:#50B0B0; }
  .appear { margin-top:16px; padding-top:16px; border-top:1px solid rgba(80,176,176,0.14); } .appear summary { display:flex; flex-wrap:wrap; align-items:baseline; gap:8px; cursor:pointer; list-style:none; } .appear summary::-webkit-details-marker { display:none; } .appear summary::before { content:"+"; width:12px; font-family:"JetBrains Mono",monospace; font-size:13px; color:#5A7A88; } .appear[open] summary::before { content:"-"; } .sum-title { font-size:12.5px; font-weight:600; color:#F2F0E8; } .sum-sub { font-size:11.5px; color:#819EAA; } .appear-body { margin-top:16px; }
  .tname { display:flex; align-items:center; justify-content:space-between; gap:6px; font-size:12px; font-weight:600; color:#B5C9CB; } .tcard.on .tname { color:#50B0B0; }
  .rowline { display:flex; align-items:center; gap:16px; padding:12px 0; border-bottom:1px solid rgba(80,176,176,0.1); } .rowline:last-child { border-bottom:none; padding-bottom:0; } .rowline:first-of-type { padding-top:0; }
  .rl-title { margin:0; font-family:"Cormorant Garamond",serif; font-size:0.92rem; font-weight:600; color:#F2F0E8; } .rl-sub { margin:2px 0 0; font-size:12px; color:#819EAA; line-height:1.5; font-family:"DM Sans",sans-serif; }
  .act { display:inline-flex; align-items:center; gap:6px; padding:8px 13px; border-radius:1px; border:1px solid rgba(80,176,176,0.28); background:#001030; color:#F2F0E8; font:inherit; font-size:12.5px; font-weight:600; cursor:pointer; flex:none; font-family:"DM Sans",sans-serif; } .act:hover:not(:disabled) { border-color:#007A9A; color:#50B0B0; } .act:disabled { opacity:0.6; } .act.armed { border-color:#D97878; color:#D97878; background:rgba(217,120,120,0.12); }
  .sel { padding:8px 11px; border-radius:1px; border:1px solid rgba(80,176,176,0.28); background:#001030; color:#F2F0E8; font-size:12.5px; cursor:pointer; flex:none; } .sel:disabled { opacity:0.5; }
  .plain { margin-top:24px; padding-top:20px; border-top:1px solid rgba(80,176,176,0.14); scroll-margin-top:calc(2 * 8px + 28px + 12px); }
  .about p { margin:0 0 8px; font-size:13px; color:#B5C9CB; line-height:1.6; font-family:"DM Sans",sans-serif; } .about .small { font-size:12px; color:#819EAA; } .warnbox { margin-top:12px !important; padding:10px 12px; border-radius:1px; background:rgba(217,184,91,0.14); border:1px solid rgba(217,184,91,0.35); color:#D9B85B !important; font-size:12px !important; }
  .rowline.stack { flex-direction:column; align-items:stretch; gap:12px; } .tiers { display:flex; flex-wrap:wrap; gap:6px; }
  .tier { display:inline-flex; align-items:center; gap:5px; padding:6px 10px; border-radius:1px; border:1px solid rgba(80,176,176,0.24); background:#001030; color:#819EAA; font:inherit; font-size:10.5px; font-weight:600; letter-spacing:0.06em; text-transform:uppercase; cursor:pointer; transition:border-color 140ms ease, color 140ms ease, background 140ms ease; font-family:"DM Sans",sans-serif; } .tier:hover { border-color:#007A9A; color:#F2F0E8; } .tier.on { border-color:#007A9A; background:rgba(0,122,154,0.14); color:#50B0B0; box-shadow:inset 0 0 0 1px rgba(80,176,176,.08); }
  .clock { font-variant-numeric:tabular-nums; font-family:"JetBrains Mono",monospace; } .times { display:flex; align-items:center; gap:8px; flex:none; font-size:12px; } .acts { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:8px; flex:none; }
  @media (max-width:680px) { .rowline:not(.stack):not(.acc-row) { flex-direction:column; align-items:stretch; gap:12px; } .rowline:not(.stack):not(.acc-row) > :not(.grow) { align-self:flex-start; } .times { width:100%; min-width:0; } .times .clock { flex:1 1 0; min-width:0; box-sizing:border-box; } .acts { justify-content:flex-start; } }
</style>
