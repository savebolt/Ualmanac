<script lang="ts">
  import WindowControls, { hasWindowChrome } from "./WindowControls.svelte";

  /**
   * The window is frameless on the desktop shell, so the top strip is ours to
   * draw. It holds nothing but the drag area and the window buttons: the page
   * title already lives in the topbar below it, and an empty strip keeps the
   * chrome as thin as possible.
   *
   * Renders nothing in a plain browser or on Android, where the OS still owns
   * the window frame.
   */
  const chrome = hasWindowChrome();
</script>

{#if chrome}
  <!-- Tauri drags only when the pressed element itself carries the attribute,
       so the bar drags and the buttons inside it keep their clicks. -->
  <div class="titlebar" data-tauri-drag-region>
    <WindowControls />
  </div>
{/if}

<style>
  .titlebar {
    height: var(--titlebar-h);
    flex: none;
    display: flex;
    align-items: stretch;
    justify-content: flex-end;
    /* Accent-tinted shade (see `--titlebar-tint` in app.css) and the same alpha
       slider as the topbar, so the whole header band stays transparent
       together. No border: the strip and the topbar read as one band. */
    background: color-mix(
      in srgb,
      var(--titlebar-tint) var(--a-topbar),
      transparent
    );
    backdrop-filter: blur(var(--glass-blur));
    position: relative;
    z-index: 2;
    user-select: none;
  }
</style>
