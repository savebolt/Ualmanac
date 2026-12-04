<script lang="ts">
  import { THEMES } from "$lib/themes";
  import { theme } from "$lib/theme.svelte";
  import type { ThemeChoice } from "$lib/settings";

  let {
    value,
    onpick,
    compact = false,
  }: { value: ThemeChoice; onpick: (id: ThemeChoice) => void; compact?: boolean } = $props();

  const items = $derived([
    ...THEMES.map((t) => ({
      id: t.id as ThemeChoice,
      name: t.name,
      swatch: t.swatch,
      dark: t.dark,
    })),
    {
      id: "custom" as ThemeChoice,
      name: "Custom",
      swatch: [
        theme.custom.canvas,
        theme.custom.accent,
        theme.custom.ink,
        theme.custom.accent,
      ] as [string, string, string, string],
      dark: theme.custom.mode === "dark",
    },
  ]);

  /**
   * Palettes with no light/dark sibling. In the compact list they sit after a
   * hairline so the paired families above read as pairs. Found by id, not by
   * index, so reordering `THEMES` can never put the rule in the wrong place.
   */
  const CLASSIC: ThemeChoice[] = ["light", "dark", "nord", "gruvbox", "tokyo-night"];
  const sepAt = $derived(items.findIndex((item) => CLASSIC.includes(item.id)));

  const index = $derived(Math.max(0, items.findIndex((item) => item.id === value)));
  const active = $derived(items[index]);

  const track = $derived(
    `linear-gradient(90deg, ${items
      .map((item, i) => {
        const step = 100 / (items.length - 1);
        const centre = i * step;
        const from = i === 0 ? 0 : centre - step / 2;
        const to = i === items.length - 1 ? 100 : centre + step / 2;
        return `${item.swatch[0]} ${from}% ${to}%`;
      })
      .join(", ")})`,
  );

  function moved(event: Event) {
    const next = items[Number((event.currentTarget as HTMLInputElement).value)];
    if (next && next.id !== value) onpick(next.id);
  }
</script>

<div class="rail">
  {#if compact}
    <!-- 17 presets plus Custom: a slider cannot name them, so the popover gets a
         bounded list instead. The menu itself scrolls if the viewport is short. -->
    <div class="clist">
      {#each items as item, i (item.id)}
        {#if i === sepAt}
          <div class="sep">Classic</div>
        {/if}
        <button
          class="crow"
          class:on={item.id === value}
          onclick={() => onpick(item.id)}
          aria-pressed={item.id === value}
          aria-label={`${item.name}, ${item.dark ? "dark" : "light"}`}
        >
          <span class="cd" style="background: {item.swatch[0]}">
            <span class="cdi" style="background: {item.swatch[2]}"></span>
          </span>
          <span class="cnm">{item.name}</span>
          <span class="cend">
            <span class="cmode" aria-hidden="true">{item.dark ? "Dark" : "Light"}</span>
            <span class="cmark mono" aria-hidden="true">{item.id === value ? "✓" : ""}</span>
          </span>
        </button>
      {/each}
    </div>
  {:else}
    <div class="head">
      <span class="now">{active.name}</span>
      <span class="count mono">{index + 1} / {items.length}</span>
    </div>

    <div class="track">
      <input
        type="range"
        min="0"
        max={items.length - 1}
        step="1"
        value={index}
        style="--track: {track}"
        aria-label="Theme"
        aria-valuetext={active.name}
        oninput={moved}
      />
      <div class="ticks" aria-hidden="true">
        {#each items as item, i (item.id)}
          <i class:on={i === index} style="left: {(i / (items.length - 1)) * 100}%"></i>
        {/each}
      </div>
    </div>

    <div class="cards">
      {#each items as item (item.id)}
        <button
          class="tcard"
          class:on={item.id === value}
          onclick={() => onpick(item.id)}
          aria-pressed={item.id === value}
        >
          <span class="prev" style="background: {item.swatch[0]}">
            <span class="pbar" style="background: {item.swatch[1]}"></span>
            <span class="pdot" style="background: {item.swatch[2]}"></span>
            <span class="ptext" style="background: {item.swatch[3]}"></span>
          </span>
          <span class="nm">
            {item.name}
            {#if item.id === value}<span class="mark mono">✓</span>{/if}
          </span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .rail {
    display: block;
  }
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-3);
    margin-bottom: 2px;
  }
  .now {
    font-size: 12.5px;
    font-weight: 650;
    color: var(--text-strong);
  }
  .count {
    font-size: 10.5px;
    color: var(--faint);
  }

  .track {
    position: relative;
    padding: 8px 0 4px;
  }
  input[type="range"] {
    appearance: none;
    -webkit-appearance: none;
    display: block;
    width: 100%;
    height: 18px;
    margin: 0;
    background: transparent;
    cursor: ew-resize;
    position: relative;
    z-index: 1;
  }
  input[type="range"]::-webkit-slider-runnable-track {
    height: 8px;
    border: 1px solid var(--border);
    background: var(--track);
  }
  input[type="range"]::-moz-range-track {
    height: 8px;
    border: 1px solid var(--border);
    background: var(--track);
  }
  input[type="range"]::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 12px;
    height: 18px;
    margin-top: -6px;
    border: 2px solid var(--text-strong);
    border-radius: 1px;
    background: var(--bg);
    box-shadow: 0 0 0 1px var(--bg);
  }
  input[type="range"]::-moz-range-thumb {
    width: 12px;
    height: 18px;
    border: 2px solid var(--text-strong);
    border-radius: 1px;
    background: var(--bg);
  }
  input[type="range"]:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 4px;
  }

  .ticks {
    position: absolute;
    left: 6px;
    right: 6px;
    top: 8px;
    height: 8px;
    pointer-events: none;
  }
  .ticks i {
    position: absolute;
    top: 0;
    width: 1px;
    height: 8px;
    background: var(--bg);
    opacity: 0.55;
    transform: translateX(-0.5px);
  }
  .ticks i.on {
    width: 2px;
    opacity: 0;
  }

  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
    gap: var(--sp-3);
    margin-top: var(--sp-4);
  }
  .tcard {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg-elev);
    cursor: pointer;
    text-align: left;
    transition: border-color var(--t-fast), transform var(--t-fast);
  }
  .tcard:hover {
    border-color: var(--border-strong);
    transform: translateY(-1px);
  }
  .tcard.on {
    border-color: var(--accent);
  }
  .prev {
    position: relative;
    display: block;
    height: 46px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .pbar {
    position: absolute;
    top: 8px;
    left: 8px;
    width: 42%;
    height: 6px;
    border-radius: 1px;
  }
  .pdot {
    position: absolute;
    top: 8px;
    right: 8px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
  }
  .ptext {
    position: absolute;
    bottom: 8px;
    left: 8px;
    width: 66%;
    height: 4px;
    border-radius: 1px;
    opacity: 0.55;
  }
  .nm {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 5px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text);
  }
  .tcard.on .nm {
    color: var(--accent);
  }
  .mark {
    font-size: 10px;
  }

  /* Popover list: 18 rows would push the Layout section off-screen, so the
     colour list scrolls on its own and the menu stays a single panel. */
  .clist {
    max-height: 246px;
    overflow-y: auto;
    margin: 0 -4px;
    padding: 2px 4px;
    overscroll-behavior: contain;
  }
  .crow {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    padding: 4px 6px;
    border: none;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
    cursor: pointer;
    text-align: left;
  }
  .crow:hover {
    background: var(--panel-2);
  }
  .crow.on {
    color: var(--accent);
    font-weight: 650;
  }
  .cd {
    position: relative;
    display: block;
    width: 22px;
    height: 16px;
    flex: none;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
  }
  .cdi {
    position: absolute;
    top: 3px;
    right: 3px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
  }
  .cnm {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* Mode pill plus a reserved check slot: the name keeps the same width whether
     or not the row is active, so nothing shifts while tapping down the list. */
  .cend {
    display: flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }
  .cmode {
    padding: 1px 5px;
    border-radius: var(--r-full);
    border: 1px solid var(--border);
    background: var(--panel-3);
    color: var(--muted);
    font-size: 10px;
    font-weight: 650;
    line-height: 1.2;
    letter-spacing: 0.02em;
    white-space: nowrap;
  }
  .cmark {
    width: 9px;
    font-size: 10px;
    text-align: center;
  }
  /* Between the paired palettes and the unpaired classics. */
  .sep {
    margin-top: 4px;
    padding: 6px 6px 3px;
    border-top: 1px solid var(--border);
    color: var(--faint);
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }
</style>
