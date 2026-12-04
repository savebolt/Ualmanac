<script lang="ts">
  /**
   * The one on/off control in the app. Same geometry and colour transition the
   * settings page used to paste inline six times: 42x24 track, 18px knob.
   */
  let {
    on,
    onchange,
    label,
    disabled = false,
  }: {
    on: boolean;
    onchange: (v: boolean) => void;
    /** Screen-reader name; the visible title lives in the row next to it. */
    label: string;
    disabled?: boolean;
  } = $props();
</script>

<button
  type="button"
  class="toggle"
  class:on
  role="switch"
  aria-checked={on}
  aria-label={label}
  {disabled}
  onclick={() => onchange(!on)}
>
  <span class="knob"></span>
</button>

<style>
  .toggle {
    position: relative;
    width: 42px;
    height: 24px;
    border-radius: var(--r-full);
    border: 1px solid var(--border);
    background: var(--panel-3);
    cursor: pointer;
    flex: none;
    transition: background var(--t-fast);
    padding: 0;
  }
  .toggle.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .toggle:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .knob {
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--text-strong);
    transition: transform var(--t-fast);
  }
  .toggle.on .knob {
    transform: translateX(18px);
    background: var(--accent-contrast);
  }
</style>
