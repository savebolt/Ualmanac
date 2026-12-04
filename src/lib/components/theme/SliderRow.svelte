<script lang="ts">
  let {
    label,
    value,
    min = 0,
    max = 100,
    step = 1,
    suffix = "",
    hint = "",
    oninput,
    onstart,
  }: {
    label: string;
    value: number;
    min?: number;
    max?: number;
    step?: number;
    suffix?: string;
    hint?: string;
    oninput: (value: number) => void;
    onstart?: () => void;
  } = $props();

  const pct = $derived(max === min ? 0 : ((value - min) / (max - min)) * 100);
</script>

<div class="slider">
  <div class="top">
    <span class="lbl">{label}</span>
    <span class="val mono">{value}{suffix}</span>
  </div>
  {#if hint}<p class="hint">{hint}</p>{/if}
  <input
    type="range"
    {min}
    {max}
    {step}
    {value}
    style="--pct: {pct}%"
    aria-label={label}
    aria-valuetext="{value}{suffix}"
    oninput={(e) => oninput(Number(e.currentTarget.value))}
    onpointerdown={onstart}
    onkeydown={onstart}
  />
</div>

<style>
  .slider {
    display: block;
  }
  .top {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .lbl {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
  }
  .val {
    font-size: 11.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .hint {
    margin: 2px 0 0;
    font-size: 11.5px;
    line-height: 1.45;
    color: var(--faint);
  }
  input[type="range"] {
    appearance: none;
    -webkit-appearance: none;
    display: block;
    width: 100%;
    height: 20px;
    margin: 6px 0 0;
    background: transparent;
    cursor: pointer;
  }
  input[type="range"]::-webkit-slider-runnable-track {
    height: 3px;
    border-radius: 0;
    background: linear-gradient(
      to right,
      var(--accent) 0 var(--pct),
      var(--panel-3) var(--pct) 100%
    );
  }
  input[type="range"]::-moz-range-track {
    height: 3px;
    background: var(--panel-3);
  }
  input[type="range"]::-moz-range-progress {
    height: 3px;
    background: var(--accent);
  }
  input[type="range"]::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 11px;
    height: 15px;
    margin-top: -6px;
    border: 1px solid var(--border-strong);
    border-radius: 1px;
    background: var(--panel);
    box-shadow: 0 0 0 1px var(--bg);
  }
  input[type="range"]::-moz-range-thumb {
    width: 11px;
    height: 15px;
    border: 1px solid var(--border-strong);
    border-radius: 1px;
    background: var(--panel);
  }
  input[type="range"]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 3px;
  }
</style>
