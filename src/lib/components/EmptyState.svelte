<script lang="ts">
  import type { Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import Ornament from "./Ornament.svelte";

  let {
    icon = "inbox",
    title,
    message,
    action,
  }: {
    icon?: "inbox" | "search" | "alert" | "cloud-off" | "book" | "bell" | "calendar" | "chart";
    title: string;
    message?: string;
    action?: Snippet;
  } = $props();
</script>

<div class="empty alm-plate">
  <div class="celestial"><Ornament variant="constellation" size={30} /></div>
  <div class="glyph"><Icon name={icon} size={26} variant="seafoam" /></div>
  <p class="title">{title}</p>
  {#if message}<p class="msg">{message}</p>{/if}
  {#if action}<div class="action">{@render action()}</div>{/if}
</div>

<style>
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 48px 24px;
    text-align: center;
  }
  .empty::after { opacity: 0.3; }
  .celestial {
    color: var(--color-seafoam, #50B0B0);
    opacity: 0.55;
    margin-bottom: 2px;
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 54px;
    height: 54px;
    border-radius: 1px;
    background: var(--color-bg-deep, #001030);
    border: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
    box-shadow: inset 0 0 0 3px rgba(80,176,176,0.04);
    color: var(--color-seafoam, #50B0B0);
    margin-bottom: 4px;
    transform: rotate(45deg);
  }
  .glyph :global(svg) { transform: rotate(-45deg); }
  .title {
    margin: 0;
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.28rem;
    font-weight: 600;
    color: var(--color-text-primary, #F2F0E8);
  }
  .msg {
    margin: 0;
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 13px;
    color: var(--color-text-muted, #819EAA);
    max-width: 42ch;
    line-height: 1.6;
  }
  .action { margin-top: 12px; }
</style>
