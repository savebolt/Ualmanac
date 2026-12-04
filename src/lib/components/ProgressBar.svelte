<script lang="ts">
  let {
    value = 0,
    width,
    height = 4,
    tone,
  }: {
    value?: number;
    width?: number;
    height?: number;
    tone?: "accent" | "success" | "warn" | "danger";
  } = $props();

  const pct = $derived(Math.max(0, Math.min(100, value)));
  const auto = $derived(tone ?? (pct >= 75 ? "success" : pct >= 40 ? "accent" : "warn"));
</script>

<div class="track" style="width: {width ? `${width}px` : '100%'}; height: {height}px">
  <div class="fill {auto}" style="width: {pct}%"></div>
</div>

<style>
  .track {
    background: var(--color-bg-deep, #001030);
    border-radius: 2px;
    overflow: hidden;
    flex: none;
  }
  .fill {
    height: 100%;
    border-radius: 2px;
    transition: width 320ms cubic-bezier(0.2,0,0,1);
  }
  .accent { background: var(--color-accent-primary, #007A9A); }
  .success { background: var(--color-success, #50B89A); }
  .warn { background: var(--color-warning, #D9B85B); }
  .danger { background: var(--color-error, #D97878); }
</style>
