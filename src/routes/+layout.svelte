<script lang="ts">
  import "../app.css";
  import { onMount, tick, untrack } from "svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { listen } from "@tauri-apps/api/event";
  import { theme } from "$lib/theme.svelte";
  import { onBackButtonPress } from "@tauri-apps/api/app";
  import { auth } from "$lib/auth.svelte";
  import { shell } from "$lib/shell.svelte";
  import { sync } from "$lib/sync.svelte";
  import { profileStore } from "$lib/profile.svelte";
  import { autoRefresh } from "$lib/autoRefresh.svelte";
  import { notify } from "$lib/notify.svelte";
  import { nav } from "$lib/nav.svelte";
  import { accountsStore } from "$lib/accounts.svelte";
  import { dropRetiredUiKeys } from "$lib/memory";
  import { invalidate } from "$lib/api";
  import { isTauri } from "$lib/api";

  import Sidebar from "$lib/components/Sidebar.svelte";
  import Topbar from "$lib/components/Topbar.svelte";
  import StatusBar from "$lib/components/StatusBar.svelte";
  import BottomNav from "$lib/components/BottomNav.svelte";
  import LoginScreen from "$lib/components/LoginScreen.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import Titlebar from "$lib/components/Titlebar.svelte";
  import { hasWindowChrome } from "$lib/components/WindowControls.svelte";

  const chrome = hasWindowChrome();

  let { children } = $props();

  let navOpen = $state(false);
  let booted = $state(false);
  let mainEl: HTMLElement | undefined = $state();
  let railEl: HTMLElement | undefined = $state();

  const url = $derived(page.url.pathname + page.url.search);
  const hotkeys = $derived(theme.settings.navHotkeys);
  const hint = $derived(hotkeys === "alt" ? "Alt+←/→" : hotkeys === "ctrl" ? "Ctrl+←/→" : "");

  let seen = "";
  let deepLinkRecheck: (() => void) | null = null;
  let placing = false;
  let placeToken = 0;

  async function hardRefresh() {
    invalidate("profile");
    invalidate("courses");
    invalidate("deadlines");
    invalidate("notifications");
    invalidate("grades-overview");
    await profileStore.load(true);
    await shell.refresh();
  }

  function closeNav() {
    navOpen = false;
  }

  const DRAWER_MAX = 860;

  const wide =
    typeof window !== "undefined" && "matchMedia" in window
      ? window.matchMedia(`(min-width: ${DRAWER_MAX + 1}px)`)
      : null;
  let isWide = $state(wide?.matches ?? true);

  async function leave() {
    try {
      const { exit } = await import("@tauri-apps/api/app");
      await exit(0);
      return;
    } catch {}
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {}
  }

  const SWIPE_MIN = 40;
  const SWIPE_SLOPE = 1.5;
  let startX = 0;
  let startY = 0;

  function touchStart(e: TouchEvent) {
    const t = e.changedTouches[0];
    if (!t) return;
    startX = t.clientX;
    startY = t.clientY;
  }

  function touchEnd(e: TouchEvent) {
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - startX;
    const dy = t.clientY - startY;
    if (dx > -SWIPE_MIN) return;
    if (Math.abs(dx) <= Math.abs(dy) * SWIPE_SLOPE) return;
    closeNav();
  }

  async function placeScroll(target: string) {
    const token = ++placeToken;
    const mark = nav.markFor(target);
    placing = true;

    await tick();
    if (token !== placeToken) return;
    if (!mainEl) {
      placing = false;
      return;
    }
    if (page.url.hash) {
      placing = false;
      return;
    }
    const el = mainEl;

    if (!mark || (mark.y <= 0 && mark.r <= 0)) {
      el.scrollTop = 0;
      placing = false;
      return;
    }

    const sameSkin = !mark.s || mark.s === theme.settings.skin;
    const targetY = () => {
      if (sameSkin) return mark.y;
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      if (mark.r < 0) return mark.y;
      return Math.round(mark.r * max);
    };

    const stop = new AbortController();
    const release = () => {
      stop.abort();
      if (token === placeToken) placing = false;
    };
    window.addEventListener("wheel", release, { passive: true, signal: stop.signal });
    window.addEventListener("touchstart", release, { passive: true, signal: stop.signal });
    window.addEventListener("keydown", release, { signal: stop.signal });

    const started = performance.now();
    const deadline = sameSkin ? 4000 : 1500;
    const step = () => {
      if (token !== placeToken) {
        stop.abort();
        return;
      }
      const y = targetY();
      el.scrollTop = y;
      const reached = Math.abs(el.scrollTop - y) < 1;
      if ((reached && (sameSkin || performance.now() - started > 120)) || performance.now() - started > deadline) {
        release();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function onscroll() {
    if (!mainEl || placing) return;
    nav.setScroll(url, mainEl.scrollTop, mainEl.scrollHeight, mainEl.clientHeight, theme.settings.skin);
  }

  function editable(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || !el.tagName) return false;
    return (
      el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable
    );
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      if (navOpen && !editable(e.target)) closeNav();
      return;
    }
    const mode = theme.settings.navHotkeys;
    if (mode === "off" || e.shiftKey) return;
    const mod = mode === "alt" ? e.altKey : e.ctrlKey;
    if (!mod) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (editable(e.target)) return;
    e.preventDefault();
    if (e.key === "ArrowLeft") nav.back();
    else nav.forward();
  }

  onMount(() => {
    theme.init().then(async () => {
      dropRetiredUiKeys();
      nav.setRemember(theme.settings.rememberNav);
      const target = nav.boot(url);
      if (target) await goto(target, { replaceState: true, noScroll: true });
      booted = true;
      autoRefresh.configure();
    });
    auth.init().then(() => {
      if (auth.loggedIn) profileStore.load();
    });
    let asked = false;
    const recheck = () => {
      if (asked) return;
      asked = true;
      void auth.refreshSession().then(() => {
        if (auth.loggedIn) profileStore.load();
      });
    };
    deepLinkRecheck = recheck;
    void accountsStore.load();
    void notify.init();

    const save = () => nav.flush();
    window.addEventListener("beforeunload", save);

    const stop = new AbortController();
    window.addEventListener("mousedown", onmousebutton, { signal: stop.signal });
    window.addEventListener("mouseup", onmousebutton, { signal: stop.signal });

    const onpop = () => {
      if (theme.settings.navHotkeys === "off") return;
      if (nav.canBack) void nav.back();
      else if (nav.canForward) void nav.forward();
    };
    window.addEventListener("popstate", onpop, { signal: stop.signal });

    const disposeEffect = $effect.root(() => {
      $effect(() => {
        void theme.settings.autoRefresh;
        void theme.settings.refreshMinutes;
        autoRefresh.configure();
      });
      $effect(() => {
        nav.setRemember(theme.settings.rememberNav);
      });
    });

    const offWide = () => {
      isWide = wide?.matches ?? true;
      if (isWide) closeNav();
    };
    wide?.addEventListener("change", offWide);

    if (!isTauri()) {
      return () => {
        window.removeEventListener("beforeunload", save);
        stop.abort();
        wide?.removeEventListener("change", offWide);
        disposeEffect();
      };
    }

    const unlisten: Array<() => void> = [];
    listen("session-ready", () => {
      auth.setLoggedIn(true);
      auth.setError("");
      sync.reset();
      profileStore.load(true);
    }).then((fn) => unlisten.push(fn));

    listen("session-expired", () => {
      auth.setLoggedIn(false);
      auth.setError("Your session expired. Please log in again.");
      profileStore.clear();
    }).then((fn) => unlisten.push(fn));

    listen("accounts-changed", () => {
      void accountsStore.load();
    }).then((fn) => unlisten.push(fn));

    onBackButtonPress(() => {
      if (navOpen) {
        closeNav();
        return;
      }
      if (nav.canBack) {
        void nav.back();
        return;
      }
      void leave();
    })
      .then((off) => unlisten.push(() => void off.unregister()))
      .catch((e) => {
        console.warn("[leads] back button listener unavailable", e);
      });

    const onVisible = () => {
      if (document.visibilityState === "visible") void auth.requestToken();
    };
    document.addEventListener("visibilitychange", onVisible);
    unlisten.push(() => document.removeEventListener("visibilitychange", onVisible));

    const handleDeepLink = (urls: string[] | null) => {
      const link = urls?.find((u) => u.trim().toLowerCase().startsWith("leads-upnvj://"));
      if (!link) return;
      void auth.complete(link.trim()).finally(() => deepLinkRecheck?.());
    };

    void (async () => {
      try {
        const deepLink = await import("@tauri-apps/plugin-deep-link");
        unlisten.push(await deepLink.onOpenUrl(handleDeepLink));
        handleDeepLink(await deepLink.getCurrent());
      } catch (e) {
        console.warn("[leads] deep link listener unavailable", e);
      }
    })();

    return () => {
      window.removeEventListener("beforeunload", save);
      stop.abort();
      wide?.removeEventListener("change", offWide);
      unlisten.forEach((fn) => fn());
      disposeEffect();
    };
  });

  let mountedEl: HTMLElement | null = null;
  $effect(() => {
    if (!booted || !mainEl || mainEl === mountedEl) return;
    mountedEl = mainEl;
    void placeScroll(url);
  });

  $effect(() => {
    const target = url;
    if (!booted || target === seen) return;
    seen = target;
    closeNav();
    untrack(() => {
      nav.takeTraversal(target);
      if (nav.current !== target) nav.push(target);
    });
    void placeScroll(target);
  });

  function onmousebutton(e: MouseEvent) {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    if (theme.settings.navHotkeys === "off") return;
    if (e.type !== "mousedown") return;
    if (editable(e.target)) return;
    if (e.button === 3) void nav.back();
    else void nav.forward();
  }
</script>

{#snippet backdrop()}
  <div class="backdrop" aria-hidden="true"></div>
{/snippet}

{#if !booted || !auth.loggedIn}
  <div class="shell" class:chrome>
    <Titlebar />
    <div class="stage">
      {@render backdrop()}
      <div class="stage-body">
        {#if !booted}
          <div class="boot">
            <div class="spinner"></div>
          </div>
        {:else}
          <LoginScreen />
        {/if}
      </div>
    </div>
  </div>
{:else}
  <div class="shell" class:chrome>
    <Titlebar />
    <div class="app" class:nav-open={navOpen}>
      {@render backdrop()}
      {#if navOpen}
        <button
          class="scrim"
          aria-label="Close navigation"
          tabindex="-1"
          onclick={closeNav}
        ></button>
      {/if}
      <aside
        class="rail"
        bind:this={railEl}
        ontouchstart={touchStart}
        ontouchend={touchEnd}
        inert={!isWide && !navOpen}
        aria-hidden={!isWide && !navOpen ? "true" : undefined}
      >
        <div class="brand" data-tauri-drag-region>
          <svg class="brand-moon" viewBox="0 0 40 40" aria-hidden="true" data-tauri-drag-region>
            <circle cx="20" cy="20" r="17" fill="none" stroke="currentColor" />
            <path d="M21 8a12 12 0 1 0 0 24 10 10 0 1 1 0-24Z" fill="currentColor" />
            <path d="M29 7l1.5 4.5L35 13l-4.5 1.5L29 19l-1.5-4.5L23 13l4.5-1.5Z" fill="currentColor" />
          </svg>
          <span class="brand-type" data-tauri-drag-region>
            <span class="wordmark" data-tauri-drag-region>Ualmanac</span>
            <span class="brand-sub" data-tauri-drag-region>A seasonal guide to studies</span>
          </span>
        </div>
        <Sidebar onnavigate={closeNav} />
      </aside>

      <div class="body">
        <Topbar
          title={shell.title}
          onrefresh={hardRefresh}
          refreshing={shell.refreshing}
          ontogglemenu={() => (navOpen ? closeNav() : (navOpen = true))}
          onback={() => nav.back()}
          onforward={() => nav.forward()}
          canback={nav.canBack}
          canforward={nav.canForward}
          backtitle={hint ? `Back (${hint})` : "Back"}
          forwardtitle={hint ? `Forward (${hint})` : "Forward"}
        />
        <main class="scroll" bind:this={mainEl} onscroll={onscroll}>
          {@render children()}
        </main>
        <StatusBar />
      </div>
    </div>
    <BottomNav />
  </div>
{/if}

<svelte:window onkeydown={onkeydown} />

{#if notify.fallback}
  <div class="fbtoast" role="status" aria-live="polite">
    <span class="fbic"><Icon name="bell" size={15} /></span>
    <div class="fbbody">
      <p class="fbtitle">{notify.fallback.title}</p>
      <p class="fbtext">{notify.fallback.body}</p>
    </div>
    <div class="fbacts">
      <button class="fbopen" onclick={() => notify.openFallback()}>Open</button>
      <button
        class="fbclose"
        aria-label="Dismiss notification"
        onclick={() => notify.dismissFallback()}
      >
        <Icon name="close" size={13} />
      </button>
    </div>
  </div>
{/if}

<style>
  /* --- Boot --- */
  .boot {
    min-height: calc(100dvh - var(--chrome-h, 0px));
    display: grid;
    place-items: center;
  }
  .spinner {
    width: 38px;
    height: 38px;
    border: 3px solid rgba(0, 122, 154, 0.18);
    border-top-color: var(--color-accent-primary, #007a9a);
    border-radius: 50%;
    animation: spin 0.85s linear infinite;
  }
  @keyframes spin {
    to { transform: rotate(360deg); }
  }

  /* --- Shell --- */
  .shell {
    --chrome-h: 0px;
    height: 100dvh;
    overflow: hidden;
    padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px)
      env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
    background: var(--color-bg-primary, #01143f);
    color: var(--color-text-primary, #f2f0e8);
  }
  .shell.chrome {
    --chrome-h: var(--titlebar-h);
  }

  /* --- App grid --- */
  .app {
    display: grid;
    grid-template-columns: var(--sidebar-w, 260px) 1fr;
    height: calc(100dvh - var(--chrome-h, 0px));
    height: calc(
      100dvh - var(--chrome-h, 0px) - env(safe-area-inset-top, 0px) -
        env(safe-area-inset-bottom, 0px)
    );
    overflow: hidden;
    position: relative;
  }

  /* --- Backdrop: flat midnight print stock --- */
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 0;
    pointer-events: none;
    background: #01143f;
  }

  .rail,
  .body {
    position: relative;
    z-index: 1;
  }

  /* Stage (login / boot) */
  .stage {
    position: relative;
    height: calc(100dvh - var(--chrome-h, 0px));
    height: calc(
      100dvh - var(--chrome-h, 0px) - env(safe-area-inset-top, 0px) -
        env(safe-area-inset-bottom, 0px)
    );
    padding-left: env(safe-area-inset-left, 0px);
    padding-right: env(safe-area-inset-right, 0px);
    scroll-padding-top: env(safe-area-inset-top, 0px);
    scroll-padding-bottom: env(safe-area-inset-bottom, 0px);
    overflow-y: auto;
  }
  .stage-body {
    position: relative;
    z-index: 1;
    padding-top: env(safe-area-inset-top, 0px);
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }

  /* --- Rail: midnight, bordered, teal accent line --- */
  .rail {
    background: #001030;
    border-right: 1px solid var(--color-border-primary, rgba(242, 240, 232, 0.1));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
  }
  .rail::after {
    content: "";
    position: absolute;
    inset: 10px 8px;
    border: 1px solid rgba(80, 176, 176, 0.12);
    pointer-events: none;
  }

  .brand {
    min-height: 88px;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 14px 22px;
    border-bottom: 1px solid rgba(80, 176, 176, 0.28);
    flex: none;
    font-family: var(--font-display);
    position: relative;
    z-index: 1;
  }
  .brand-moon {
    width: 38px;
    height: 38px;
    flex: none;
    color: #80c0b0;
  }
  .brand-type { display: flex; flex-direction: column; gap: 4px; }
  .wordmark {
    font-family: var(--font-display);
    font-size: 27px;
    font-weight: 500;
    letter-spacing: 0.04em;
    color: #f2f0e8;
    line-height: 0.9;
  }
  .brand-sub {
    font-family: var(--font-body);
    font-size: 7.5px;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    color: #80c0b0;
  }

  .body {
    display: flex;
    flex-direction: column;
    min-width: 0;
    overflow: hidden;
    background: var(--color-bg-primary, #01143f);
  }
  .scroll {
    flex: 1;
    overflow-y: auto;
    overflow-x: hidden;
    padding-left: env(safe-area-inset-left, 0px);
    padding-right: env(safe-area-inset-right, 0px);
    scroll-padding-top: env(safe-area-inset-top, 0px);
    scroll-padding-bottom: env(safe-area-inset-bottom, 0px);
  }

  @media (max-width: 640px) {
    .scroll {
      padding-bottom: calc(var(--bottom-nav-h, 64px) + env(safe-area-inset-bottom, 0px));
    }
  }

  .scrim {
    position: fixed;
    inset: 0;
    z-index: 70;
    border: 0;
    padding: 0;
    background: rgba(1, 20, 63, 0.55);
    backdrop-filter: blur(2px);
    cursor: pointer;
  }

  @media (max-width: 860px) {
    .app {
      grid-template-columns: 1fr;
    }
    .rail {
      position: fixed;
      inset: 0 auto 0 0;
      width: var(--sidebar-w, 260px);
      z-index: 80;
      transform: translateX(-100%);
      transition:
        transform 240ms ease,
        visibility 240ms ease;
      box-shadow: 4px 0 24px rgba(0, 0, 0, 0.45);
      visibility: hidden;
      touch-action: pan-y;
      padding-top: env(safe-area-inset-top, 0px);
      padding-bottom: env(safe-area-inset-bottom, 0px);
      padding-left: env(safe-area-inset-left, 0px);
    }
    .nav-open .rail {
      transform: translateX(0);
      visibility: visible;
    }
  }

  /* --- Fallback toast: teal accent --- */
  .fbtoast {
    position: fixed;
    right: calc(16px + env(safe-area-inset-right, 0px));
    bottom: calc(16px + env(safe-area-inset-bottom, 0px));
    z-index: 120;
    width: min(
      360px,
      calc(100vw - 32px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px))
    );
    display: flex;
    align-items: flex-start;
    gap: 12px;
    padding: 12px 13px;
    border: 1px solid rgba(242, 240, 232, 0.12);
    border-left: 3px solid var(--color-accent-primary, #007a9a);
    border-radius: 10px;
    background: #001535;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
  }
  .fbic {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 6px;
    background: rgba(0, 122, 154, 0.18);
    color: var(--color-accent-secondary, #6ec1b0);
    flex: none;
  }
  .fbbody {
    flex: 1;
    min-width: 0;
  }
  .fbtitle {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
    color: #f2f0e8;
  }
  .fbtext {
    margin: 3px 0 0;
    font-size: 12px;
    line-height: 1.5;
    color: rgba(242, 240, 232, 0.66);
    white-space: pre-line;
  }
  .fbacts {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: none;
  }
  .fbopen {
    padding: 5px 9px;
    border: 1px solid rgba(242, 240, 232, 0.12);
    border-radius: 6px;
    background: rgba(0, 122, 154, 0.18);
    color: var(--color-accent-secondary, #6ec1b0);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .fbclose {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: rgba(242, 240, 232, 0.4);
    cursor: pointer;
  }
  .fbclose:hover {
    background: rgba(242, 240, 232, 0.08);
    color: #f2f0e8;
  }

  @media (pointer: coarse) {
    .fbopen,
    .fbclose {
      position: relative;
    }
    .fbopen::after,
    .fbclose::after {
      content: "";
      position: absolute;
      inset: -10px;
    }
    .fbopen::after {
      left: 0;
      right: 0;
    }
  }
</style>
