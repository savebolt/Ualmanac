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

<div class="empty">
  <div class="celestial"><Ornament variant="constellation" size={24} /></div>
  <div class="glyph"><Icon name={icon} size={26} /></div>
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
    border: 1px dashed var(--color-border-seafoam, rgba(80,176,176,0.28));
    border-radius: 6px;
    background: var(--color-bg-card, #001A4D);
  }
  .celestial {
    color: var(--color-seafoam, #50B0B0);
    opacity: 0.45;
    margin-bottom: 2px;
  }
  .glyph {
    display: grid;
    place-items: center;
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--color-bg-deep, #001030);
    border: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
    color: var(--color-seafoam, #50B0B0);
    margin-bottom: 4px;
  }
  .title {
    margin: 0;
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.15rem;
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
