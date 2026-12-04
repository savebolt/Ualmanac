<script lang="ts">
  import Icon from "./Icon.svelte";
  import Button from "./Button.svelte";

  let {
    message,
    onretry,
    ondismiss,
  }: { message: string; onretry?: () => void; ondismiss?: () => void } = $props();
</script>

<div class="banner" role="alert">
  <Icon name="alert" size={17} />
  <span class="msg">{message}</span>
  <div class="acts">
    {#if onretry}
      <Button size="sm" variant="ghost" onclick={onretry}>Retry</Button>
    {/if}
    {#if ondismiss}
      <button class="x" onclick={ondismiss} aria-label="Dismiss"><Icon name="close" size={15} /></button>
    {/if}
  </div>
</div>

<style>
  .banner {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 11px 14px;
    border-radius: var(--r-md);
    border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--text);
    font-size: 13px;
    margin-bottom: var(--sp-4);
  }
  .banner :global(svg) {
    color: var(--danger);
  }
  .msg {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .acts {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .x {
    background: transparent;
    border: none;
    color: var(--muted);
    cursor: pointer;
    display: grid;
    place-items: center;
    padding: 4px;
    border-radius: var(--r-sm);
  }
  .x:hover {
    color: var(--text);
    background: var(--panel-2);
  }
</style>
