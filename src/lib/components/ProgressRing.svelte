<script lang="ts">
  let {
    value = 0,
    size = 54,
    stroke = 5,
    label,
  }: { value?: number; size?: number; stroke?: number; label?: string } = $props();

  const r = $derived((size - stroke) / 2);
  const c = $derived(2 * Math.PI * r);
  const pct = $derived(Math.max(0, Math.min(100, value)));
  const offset = $derived(c - (pct / 100) * c);
  const tone = $derived(
    pct >= 75
      ? "var(--color-seafoam, #50B0B0)"
      : pct >= 40
        ? "var(--color-accent-primary, #007A9A)"
        : "var(--color-warning, #D9B85B)"
  );
</script>

<div class="ring" style="width: {size}px; height: {size}px" title={label ?? `${Math.round(pct)}% complete`}>
  <svg width={size} height={size}>
    <circle cx={size / 2} cy={size / 2} {r} fill="none" stroke="var(--color-bg-deep, #001030)" stroke-width={stroke} />
    <circle
      cx={size / 2}
      cy={size / 2}
      {r}
      fill="none"
      stroke={tone}
      stroke-width={stroke}
      stroke-linecap="round"
      stroke-dasharray={c}
      stroke-dashoffset={offset}
      transform="rotate(-90 {size / 2} {size / 2})"
    />
  </svg>
  <span class="val">{Math.round(pct)}%</span>
</div>

<style>
  .ring {
    position: relative;
    display: grid;
    place-items: center;
    flex: none;
  }
  svg { position: absolute; inset: 0; }
  circle { transition: stroke-dashoffset 320ms cubic-bezier(0.2,0,0,1); }
  .val {
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 11px;
    font-weight: 600;
    color: var(--color-text-primary, #F2F0E8);
    letter-spacing: -0.02em;
  }
</style>
