<script lang="ts">
  import { normalizeHex } from "$lib/theme/color";

  let {
    label,
    value,
    onchange,
  }: { label: string; value: string; onchange: (hex: string) => void } = $props();

  // svelte-ignore state_referenced_locally — the effect below is the sync path.
  let text = $state(value);
  let editing = $state(false);

  // Follow external changes (preset swap, undo) unless the field is focused.
  $effect(() => {
    if (!editing) text = value;
  });

  function typed(event: Event) {
    const raw = (event.currentTarget as HTMLInputElement).value;
    text = raw;
    const hex = normalizeHex(raw);
    if (hex) onchange(hex);
  }

  function blurred() {
    editing = false;
    text = value;
  }
</script>

<label class="field">
  <span class="lbl">{label}</span>
  <span class="line">
    <span class="swatch" style="background: {value}">
      <input
        type="color"
        {value}
        aria-label={label}
        oninput={(e) => onchange(e.currentTarget.value)}
      />
    </span>
    <input
      class="hex mono"
      value={text}
      spellcheck="false"
      maxlength="7"
      aria-label="{label} hex"
      oninput={typed}
      onfocus={() => (editing = true)}
      onblur={blurred}
    />
  </span>
</label>

<style>
  .field {
    display: block;
    min-width: 0;
  }
  .lbl {
    display: block;
    margin-bottom: 5px;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .line {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .swatch {
    position: relative;
    flex: none;
    width: 30px;
    height: 30px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    overflow: hidden;
    cursor: pointer;
  }
  .swatch input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
    border: none;
    padding: 0;
  }
  .hex {
    width: 100%;
    min-width: 0;
    height: 30px;
    padding: 0 7px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--bg-elev);
    color: var(--text);
    font-size: 12px;
  }
  .hex:focus {
    outline: none;
    border-color: var(--accent);
  }
</style>
