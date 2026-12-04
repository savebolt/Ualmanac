<script lang="ts">
  /**
   * Shimmer placeholder. Renders `lines` stacked bars, or a single block of
   * `height` when `block` is set.
   */
  let {
    lines = 3,
    block = false,
    height = 90,
    width = "100%",
  }: { lines?: number; block?: boolean; height?: number; width?: string } = $props();
</script>

{#if block}
  <div class="sk block" style="height: {height}px; width: {width}"></div>
{:else}
  <div class="stack">
    {#each Array(lines) as _, i (i)}
      <div class="sk" style="width: {i === lines - 1 ? '62%' : '100%'}"></div>
    {/each}
  </div>
{/if}

<style>
  .stack {
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .sk {
    height: 13px;
    border-radius: var(--r-sm);
    background: linear-gradient(
      90deg,
      var(--panel-2) 0%,
      var(--panel-3) 50%,
      var(--panel-2) 100%
    );
    background-size: 200% 100%;
    animation: shimmer 1.4s ease-in-out infinite;
  }
  .block {
    border-radius: var(--r-lg);
  }
  @keyframes shimmer {
    from {
      background-position: 200% 0;
    }
    to {
      background-position: -200% 0;
    }
  }
</style>
