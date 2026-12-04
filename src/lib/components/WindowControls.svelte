<script module lang="ts">
  import { isTauri } from "$lib/api";

  /**
   * True only where the OS window is frameless and ours to draw: the desktop
   * Tauri shell. False in a plain browser (preview) and on Android, where there
   * is no window to minimise or drag.
   */
  export function hasWindowChrome(): boolean {
    if (!isTauri()) return false;
    return !/android/i.test(navigator.userAgent);
  }
</script>

<script lang="ts">
  import { onMount } from "svelte";
  import Icon from "./Icon.svelte";

  type AppWindow = ReturnType<typeof import("@tauri-apps/api/window").getCurrentWindow>;

  const chrome = hasWindowChrome();

  let win: AppWindow | undefined = $state();
  let maximized = $state(false);

  async function syncMaximized() {
    if (!win) return;
    try {
      maximized = await win.isMaximized();
    } catch {
      // Permission missing or window gone: keep the last known icon.
    }
  }

  onMount(() => {
    if (!chrome) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let frame = 0;

    // Dynamic import keeps the window API out of the browser/Android path.
    import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      if (disposed) return;
      win = getCurrentWindow();
      await syncMaximized();
      // Resizes also fire while dragging an edge; coalesce to one query per frame.
      const off = await win.onResized(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(syncMaximized);
      });
      if (disposed) off();
      else unlisten = off;
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      unlisten?.();
    };
  });

  async function minimize() {
    await win?.minimize();
  }
  async function toggleMaximize() {
    await win?.toggleMaximize();
    await syncMaximized();
  }
  async function close() {
    // The Rust side intercepts this and hides to tray.
    await win?.close();
  }
</script>

{#if chrome}
  <!-- No data-tauri-drag-region here: only the bar behind these buttons drags,
       so a press on a button is always a click. -->
  <div class="wc" role="group" aria-label="Window controls">
    <button class="wbtn" onclick={minimize} title="Minimize" aria-label="Minimize">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M5 12h14" />
      </svg>
    </button>
    <button
      class="wbtn"
      onclick={toggleMaximize}
      title={maximized ? "Restore" : "Maximize"}
      aria-label={maximized ? "Restore" : "Maximize"}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        {#if maximized}
          <path d="M8 8V5h11v11h-3M5 8h11v11H5z" />
        {:else}
          <path d="M5 5h14v14H5z" />
        {/if}
      </svg>
    </button>
    <button class="wbtn close" onclick={close} title="Close" aria-label="Close">
      <Icon name="close" size={15} />
    </button>
  </div>
{/if}

<style>
  .wc {
    display: flex;
    align-items: stretch;
    flex: none;
    height: 100%;
  }
  /* Native titlebar buttons: flush to the window edge, square, and as tall as
     the strip. No divider or radius — those read as toolbar buttons. */
  .wbtn {
    display: grid;
    place-items: center;
    width: 44px;
    height: 100%;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .wbtn:hover {
    background: var(--panel-2);
    color: var(--text);
  }
  .wbtn.close:hover {
    /* `--danger` is picked to contrast with the theme surfaces, so `--bg` is
       always readable on top of it, in both light and dark themes. */
    background: var(--danger);
    color: var(--bg);
  }
</style>
