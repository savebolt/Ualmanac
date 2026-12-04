<script lang="ts">
  import { THEMES } from "$lib/themes";
  import { SKINS, type SkinId } from "$lib/skins";
  import { theme } from "$lib/theme.svelte";
  import type { ThemeChoice } from "$lib/settings";
  import Icon from "./Icon.svelte";
  import ThemeRail from "./theme/ThemeRail.svelte";

  let open = $state(false);

  const dot = $derived(
    theme.current === "custom"
      ? theme.custom.accent
      : (THEMES.find((t) => t.id === theme.current)?.swatch[2] ?? theme.custom.accent),
  );

  function pick(id: ThemeChoice) {
    void theme.setTheme(id);
  }

  function pickSkin(id: SkinId) {
    void theme.setSkin(id);
  }

  function onwindowclick(e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (!t.closest(".theme-switcher")) open = false;
  }
</script>

<svelte:window onclick={onwindowclick} />

<div class="theme-switcher">
  <button class="trigger" onclick={() => (open = !open)} aria-expanded={open} title="Change theme">
    <span class="dot" style="background: {dot}"></span>
    <Icon name="palette" size={15} />
  </button>

  {#if open}
    <div class="menu">
      <p class="head">Colour</p>
      <ThemeRail compact value={theme.current} onpick={pick} />
      <a class="more" href="/settings#appearance" onclick={() => (open = false)}>
        Customize in Settings →
      </a>

      <p class="head sep">Layout</p>
      {#each SKINS as s (s.id)}
        <button class="opt" class:active={s.id === theme.currentSkin} onclick={() => pickSkin(s.id)}>
          <span
            class="sk"
            data-skin={s.id}
            style="border-radius: {s.sample.radius}px; border-width: {s.sample.border}px"
            >Aa</span
          >
          <span class="nm">{s.name}</span>
          {#if s.id === theme.currentSkin}<Icon name="check" size={14} />{/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .theme-switcher {
    position: relative;
  }
  .trigger {
    position: relative;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel-2);
    color: var(--muted);
    cursor: pointer;
    transition:
      border-color var(--t-fast),
      color var(--t-fast);
  }
  .trigger:hover {
    border-color: var(--border-strong);
    color: var(--text);
  }
  .dot {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    border: 1px solid var(--panel);
  }

  .menu {
    position: absolute;
    top: calc(100% + 8px);
    right: 0;
    z-index: 60;
    width: 248px;
    max-height: min(70vh, 480px);
    overflow-y: auto;
    padding: 8px;
    background: var(--panel);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-md);
    box-shadow: var(--shadow);
    animation: pop var(--t-fast) both;
  }
  @keyframes pop {
    from {
      opacity: 0;
      transform: translateY(-4px) scale(0.98);
    }
  }
  .head {
    margin: 4px 6px 6px;
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--faint);
    font-weight: 700;
  }
  .head.sep {
    margin-top: 10px;
    padding-top: 8px;
    border-top: 1px solid var(--border);
  }
  .more {
    display: block;
    margin: 4px 6px 2px;
    color: var(--accent);
    font-size: 11.5px;
    text-decoration: none;
  }
  .more:hover {
    text-decoration: underline;
  }
  .sk {
    display: grid;
    place-items: center;
    width: 27px;
    height: 16px;
    flex: none;
    border: 1px solid var(--border-strong);
    background: var(--bg-elev);
    color: var(--text-strong);
    font-family: var(--font-ui);
    font-size: 11px;
    line-height: 1;
  }
  .opt {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    padding: 7px 9px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
    text-align: left;
  }
  .opt:hover {
    background: var(--panel-2);
  }
  .opt.active {
    color: var(--accent);
  }
  .nm {
    flex: 1;
  }
</style>
