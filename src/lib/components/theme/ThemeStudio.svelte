<script lang="ts">
  import { THEMES } from "$lib/themes";
  import { theme } from "$lib/theme.svelte";
  import { derivePalette } from "$lib/theme/derive";
  import { isHex, oklchToHex } from "$lib/theme/color";
  import { TOKEN_GROUPS, TOKENS } from "$lib/theme/tokens";
  import type { CustomTheme } from "$lib/theme/custom";
  import { withMode } from "$lib/theme/custom";
  import ColorField from "./ColorField.svelte";
  import SliderRow from "./SliderRow.svelte";

  const custom = $derived(theme.custom);
  const palette = $derived(derivePalette(custom));
  const failed = $derived(palette.contrast.filter((c) => !c.pass).length);
  const pinned = $derived(Object.keys(custom.overrides).length);
  const textRatio = $derived(palette.contrast.find((c) => c.pair === "text / canvas")?.ratio ?? 0);
  const accentRatio = $derived(palette.contrast.find((c) => c.pair === "accent / canvas")?.ratio ?? 0);

  /** Taken once, when the studio is first shown. Reset returns here. */
  const snapshot: CustomTheme = $state.snapshot(theme.custom) as CustomTheme;
  let history = $state<CustomTheme[]>([]);
  let lastPush = 0;

  /** Coalesce the flood of `input` events from a colour picker. */
  function remember(force = false) {
    const now = Date.now();
    if (!force && now - lastPush < 450) return;
    lastPush = now;
    history = [...history.slice(-19), $state.snapshot(theme.custom) as CustomTheme];
  }

  function change(patch: Partial<CustomTheme>, push = true) {
    if (push) remember();
    theme.setCustom(patch);
  }

  function undo() {
    const previous = history.at(-1);
    if (!previous) return;
    history = history.slice(0, -1);
    theme.setCustom(previous);
  }

  function reset() {
    history = [];
    theme.setCustom(snapshot);
  }

  function setMode(mode: "dark" | "light") {
    if (mode !== custom.mode) change(withMode(custom, mode));
  }

  function setGradient(patch: Partial<CustomTheme["gradient"]>) {
    change({ gradient: { ...custom.gradient, ...patch } });
  }

  function addStop() {
    if (custom.gradient.stops.length >= 5) return;
    const next = [...custom.gradient.stops, custom.accent];
    setGradient({ stops: next });
  }

  function dropStop(index: number) {
    if (custom.gradient.stops.length <= 2) return;
    setGradient({ stops: custom.gradient.stops.filter((_, i) => i !== index) });
  }

  function setStop(index: number, hex: string) {
    setGradient({ stops: custom.gradient.stops.map((s, i) => (i === index ? hex : s)) });
  }

  function override(name: keyof typeof custom.overrides, hex: string) {
    change({ overrides: { ...custom.overrides, [name]: hex } });
  }

  function unpin(name: keyof typeof custom.overrides) {
    const next = { ...custom.overrides };
    delete next[name];
    change({ overrides: next });
  }

  /** Random, but constrained to a readable lightness band for the mode. */
  function surprise() {
    const dark = custom.mode === "dark";
    const hue = Math.random() * 360;
    const canvas = oklchToHex({
      l: dark ? 0.2 + Math.random() * 0.12 : 0.93 + Math.random() * 0.04,
      c: 0.004 + Math.random() * 0.018,
      h: hue + (Math.random() > 0.5 ? 0 : 180),
    });
    const accent = oklchToHex({
      l: dark ? 0.66 + Math.random() * 0.14 : 0.46 + Math.random() * 0.12,
      c: 0.1 + Math.random() * 0.09,
      h: hue + 20 + Math.random() * 40,
    });
    const ink = oklchToHex({
      l: dark ? 0.8 + Math.random() * 0.1 : 0.22 + Math.random() * 0.1,
      c: 0.008 + Math.random() * 0.025,
      h: hue,
    });
    change({
      canvas,
      accent,
      ink,
      gradient: { ...custom.gradient, stops: [canvas, accent] },
    });
  }

  $effect(() => {
    function onkey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      const type = (target as HTMLInputElement | null)?.type;
      // Range/colour/checkbox inputs are controls, not text: Ctrl+Z should
      // still undo the palette after a slider drag.
      const editing = Boolean(
        target &&
          (tag === "TEXTAREA" ||
            tag === "SELECT" ||
            target.isContentEditable ||
            (tag === "INPUT" && !["range", "color", "checkbox"].includes(type ?? ""))),
      );
      if (editing) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      event.preventDefault();
      undo();
    }
    window.addEventListener("keydown", onkey);
    return () => window.removeEventListener("keydown", onkey);
  });
</script>

<div class="studio">
  <div class="head">
    <div class="modes" role="group" aria-label="Theme mode">
      <button class:on={custom.mode === "dark"} onclick={() => setMode("dark")}>Dark</button>
      <button class:on={custom.mode === "light"} onclick={() => setMode("light")}>Light</button>
    </div>
    <div class="grow"></div>
    <button class="link" onclick={reset}>Reset</button>
  </div>

  <div class="seeds">
    <ColorField
      label="Canvas"
      value={custom.canvas}
      onchange={(hex) => change({ canvas: hex })}
    />
    <ColorField
      label="Accent"
      value={custom.accent}
      onchange={(hex) => change({ accent: hex })}
    />
    <ColorField label="Ink" value={custom.ink} onchange={(hex) => change({ ink: hex })} />
  </div>

  <div class="sliders">
    <SliderRow
      label="Shade"
      value={custom.shade}
      hint="How far cards step away from the canvas."
      onstart={() => remember(true)}
      oninput={(v) => change({ shade: v }, false)}
    />
    <SliderRow
      label="Tint"
      value={custom.tint}
      hint="How much of the accent hue bleeds into the neutrals."
      onstart={() => remember(true)}
      oninput={(v) => change({ tint: v }, false)}
    />
    <SliderRow
      label="Intensity"
      value={custom.intensity}
      hint="Chroma of the accent and the status colours."
      onstart={() => remember(true)}
      oninput={(v) => change({ intensity: v }, false)}
    />
  </div>

  <section class="gradient">
    <label class="check">
      <input
        type="checkbox"
        checked={custom.gradient.enabled}
        onchange={(e) => setGradient({ enabled: e.currentTarget.checked })}
      />
      <span>Gradient fill</span>
    </label>
    <p class="note">Applies to filled buttons and active rows. Text and rules never take a gradient.</p>

    {#if custom.gradient.enabled}
      <div class="stops">
        {#each custom.gradient.stops as stop, i (i)}
          <div class="stop">
            <ColorField
              label="Stop {i + 1}"
              value={stop}
              onchange={(hex) => setStop(i, hex)}
            />
            {#if custom.gradient.stops.length > 2}
              <button class="drop" onclick={() => dropStop(i)} aria-label="Remove stop {i + 1}">
                ×
              </button>
            {/if}
          </div>
        {/each}
        {#if custom.gradient.stops.length < 5}
          <button class="add" onclick={addStop}>+ stop</button>
        {/if}
      </div>

      {#if custom.gradient.stops.length >= 2}
        <div class="grad-controls">
          <SliderRow
            label="Direction"
            value={custom.gradient.angle}
            min={0}
            max={360}
            suffix="°"
            onstart={() => remember(true)}
            oninput={(v) => change({ gradient: { ...custom.gradient, angle: v } }, false)}
          />
          <SliderRow
            label="Opacity"
            value={custom.gradient.opacity}
            min={0}
            max={100}
            suffix="%"
            hint="Fades the gradient back to the solid accent."
            onstart={() => remember(true)}
            oninput={(v) => change({ gradient: { ...custom.gradient, opacity: v } }, false)}
          />
          <SliderRow
            label="Blur"
            value={custom.gradient.blur}
            min={0}
            max={16}
            suffix="px"
            hint="Softens filled areas. Text and the topbar rule stay sharp."
            onstart={() => remember(true)}
            oninput={(v) => change({ gradient: { ...custom.gradient, blur: v } }, false)}
          />
        </div>
      {/if}

      <div class="swatch-strip" style="background: {palette.tokens['accent-fill']}"></div>
    {/if}
  </section>

  <div class="audit" class:bad={failed > 0}>
    <span class="verdict mono">{failed === 0 ? "AA" : `${failed} below AA`}</span>
    <span class="detail">
      {#if failed === 0}
        text {textRatio}:1 · accent {accentRatio}:1
      {:else}
        {palette.contrast
          .filter((c) => !c.pass)
          .map((c) => c.pair)
          .join(", ")}
      {/if}
    </span>
    {#if palette.corrections.length}
      <details class="fixes">
        <summary>{palette.corrections.length} corrected</summary>
        <ul>
          {#each palette.corrections as fix, i (i)}
            <li>
              <span class="mono">{fix.token}</span>
              {#if fix.reason === "contrast"}
                {fix.ratioBefore}:1 → {fix.ratioAfter}:1
              {:else}
                {fix.reason}
              {/if}
              {#if !fix.reachable}<b>unreachable</b>{/if}
            </li>
          {/each}
        </ul>
      </details>
    {/if}
  </div>

  <details class="advanced">
    <summary>Fine-tune tokens <span class="mono">{pinned ? `${pinned} pinned` : ""}</span></summary>
    {#each TOKEN_GROUPS as group (group.id)}
      <div class="group">
        <p class="gh">{group.label}</p>
        <div class="tokens">
          {#each TOKENS.filter((t) => t.group === group.id && isHex(palette.tokens[t.name])) as token (token.name)}
            <div class="token">
              <ColorField
                label={token.label}
                value={custom.overrides[token.name] ?? palette.tokens[token.name]}
                onchange={(hex) => override(token.name, hex)}
              />
              {#if custom.overrides[token.name]}
                <button class="drop" onclick={() => unpin(token.name)} title="Follow the seeds again">
                  ↺
                </button>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    {/each}
  </details>

  <div class="actions">
    <select
      class="sel mono"
      aria-label="Start from a preset"
      value=""
      onchange={(e) => {
        const id = e.currentTarget.value;
        if (id) theme.useCustomFrom(id as (typeof THEMES)[number]["id"]);
        e.currentTarget.value = "";
      }}
    >
      <option value="">Start from…</option>
      {#each THEMES as t (t.id)}
        <option value={t.id}>{t.name}</option>
      {/each}
    </select>
    <button class="surprise" onclick={surprise}>Surprise me</button>
    <span class="undo mono">{history.length ? `Ctrl+Z · ${history.length}` : ""}</span>
  </div>
</div>

<style>
  .studio {
    display: grid;
    gap: var(--sp-5);
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .modes {
    display: inline-flex;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    overflow: hidden;
  }
  .modes button {
    padding: 4px 14px;
    border: none;
    background: var(--bg-elev);
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .modes button + button {
    border-left: 1px solid var(--border);
  }
  .modes button.on {
    background: var(--accent);
    color: var(--accent-contrast);
  }
  .link {
    border: none;
    background: none;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
  }
  .link:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .seeds {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-3);
  }
  .sliders {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-4);
  }

  .gradient {
    padding-top: var(--sp-3);
    border-top: 1px solid var(--border);
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .check input {
    accent-color: var(--accent);
  }
  .note {
    margin: 4px 0 0;
    font-size: 11.5px;
    color: var(--faint);
  }
  .stops {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
  }
  .stop {
    display: flex;
    align-items: flex-end;
    gap: 4px;
  }
  .add {
    height: 30px;
    padding: 0 9px;
    border: 1px dashed var(--border-strong);
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 11.5px;
    cursor: pointer;
  }
  .drop {
    width: 22px;
    height: 30px;
    border: none;
    background: none;
    color: var(--faint);
    font-size: 15px;
    cursor: pointer;
  }
  .drop:hover {
    color: var(--danger);
  }
  .swatch-strip {
    height: 8px;
    margin-top: var(--sp-3);
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .grad-controls {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-4);
    margin-top: var(--sp-4);
  }

  .audit {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-3);
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-left: 2px solid var(--success);
    background: var(--panel);
    font-size: 11.5px;
  }
  .audit.bad {
    border-left-color: var(--warn);
  }
  .verdict {
    font-weight: 700;
    color: var(--success);
  }
  .audit.bad .verdict {
    color: var(--warn);
  }
  .detail {
    color: var(--muted);
  }
  .fixes {
    margin-left: auto;
  }
  .fixes summary {
    cursor: pointer;
    color: var(--muted);
  }
  .fixes ul {
    margin: 6px 0 0;
    padding-left: 16px;
    color: var(--muted);
  }
  .fixes b {
    color: var(--warn);
  }

  .advanced {
    border-top: 1px solid var(--border);
    padding-top: var(--sp-3);
  }
  .advanced summary {
    cursor: pointer;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
  }
  .advanced summary .mono {
    color: var(--faint);
    font-size: 10.5px;
    margin-left: 6px;
  }
  .group {
    margin-top: var(--sp-4);
  }
  .gh {
    margin: 0 0 6px;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.07em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .tokens {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
    gap: var(--sp-3);
  }
  .token {
    display: flex;
    align-items: flex-end;
    gap: 4px;
  }
  .token :global(.field) {
    flex: 1;
    min-width: 0;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 1px solid var(--border);
  }
  .sel {
    height: 30px;
    padding: 0 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--bg-elev);
    color: var(--text);
    font-size: 11.5px;
  }
  .surprise {
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    background: var(--panel-2);
    color: var(--text);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .surprise:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  .undo {
    margin-left: auto;
    font-size: 10.5px;
    color: var(--faint);
  }

  @media (max-width: 720px) {
    .seeds,
    .sliders,
    .grad-controls {
      grid-template-columns: 1fr;
    }
    .actions {
      flex-wrap: wrap;
    }
    .undo {
      margin-left: 0;
    }
  }
</style>
