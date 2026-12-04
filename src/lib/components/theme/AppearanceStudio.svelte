<script lang="ts">
  /**
   * Controls for the layer under the palette: backdrop, wallpaper, surface
   * alpha, density, radius and the native window effect.
   *
   * Everything goes through the theme store. That store paints <html> the
   * moment a value changes and writes the file 250 ms after the hand stops, so
   * this component never touches the DOM and never has to debounce anything.
   */
  import { theme } from "$lib/theme.svelte";
  import {
    ANCHORS,
    DEFAULT_APPEARANCE,
    exportAppearance,
    importAppearance,
    sanitizeAppearance,
    type Density,
    type ImageAnchor,
    type ImageFit,
    type LookMode,
    type Surfaces,
    type WindowEffect,
  } from "$lib/theme/appearance";
  import { isTauri } from "$lib/api";
  import ColorField from "./ColorField.svelte";
  import SliderRow from "./SliderRow.svelte";

  const a = $derived(theme.appearance);
  const native = isTauri();

  const MODES: Array<{ id: LookMode; label: string }> = [
    { id: "theme", label: "Theme" },
    { id: "light", label: "Light" },
    { id: "dark", label: "Dark" },
    { id: "system", label: "System" },
  ];

  const DENSITIES: Array<{ id: Density; label: string }> = [
    { id: "compact", label: "Compact" },
    { id: "comfortable", label: "Comfortable" },
    { id: "spacious", label: "Spacious" },
  ];

  const FITS: Array<{ id: ImageFit; label: string }> = [
    { id: "cover", label: "Cover" },
    { id: "contain", label: "Contain" },
    { id: "auto", label: "Original" },
  ];

  const EFFECTS: Array<{ id: WindowEffect; label: string }> = [
    { id: "none", label: "None" },
    { id: "mica", label: "Mica" },
    { id: "acrylic", label: "Acrylic" },
    { id: "tabbed", label: "Tabbed" },
    { id: "blur", label: "Blur" },
  ];

  /** Nine anchors, named for screen readers; the grid is read left to right. */
  const ANCHOR_LABELS: Record<ImageAnchor, string> = {
    nw: "Top left",
    n: "Top centre",
    ne: "Top right",
    w: "Left",
    c: "Centre",
    e: "Right",
    sw: "Bottom left",
    s: "Bottom centre",
    se: "Bottom right",
  };

  const SURFACE_ROWS: Array<{ key: keyof Omit<Surfaces, "glassBlur">; label: string; hint: string }> = [
    { key: "sidebar", label: "Sidebar", hint: "The rail on the left. Fades the rail alone." },
    { key: "topbar", label: "Topbar", hint: "The header strip. Fades the strip alone." },
    {
      key: "panel",
      label: "Panels",
      hint: "The recessed canvas and the page blocks that sit on it.",
    },
    { key: "card", label: "Cards", hint: "Rows, tiles and menus inside a panel." },
    { key: "modal", label: "Dialogs", hint: "Menus and dialogs that sit on top of everything." },
  ];

  let presetName = $state("");
  let json = $state("");
  let jsonError = $state("");
  let jsonNote = $state("");
  let imageError = $state("");
  let busy = $state(false);
  /** Reset is destructive (it deletes the wallpaper file), so it asks twice. */
  let resetArmed = $state(false);
  let resetTimer: ReturnType<typeof setTimeout> | undefined;

  function setBackdrop(patch: Partial<typeof a.backdrop>) {
    theme.setAppearance({ backdrop: { ...a.backdrop, ...patch } });
  }

  function setImage(patch: Partial<typeof a.image>) {
    theme.setAppearance({ image: { ...a.image, ...patch } });
  }

  function setSurfaces(patch: Partial<Surfaces>) {
    theme.setAppearance({ surfaces: { ...a.surfaces, ...patch } });
  }

  function setSurface(key: keyof Omit<Surfaces, "glassBlur">, value: number) {
    setSurfaces({ [key]: value } as Partial<Surfaces>);
  }

  async function chooseImage() {
    imageError = "";
    busy = true;
    try {
      await theme.pickWallpaper();
    } catch (e) {
      imageError = String(e);
    } finally {
      busy = false;
    }
  }

  async function removeImage() {
    imageError = "";
    busy = true;
    try {
      await theme.clearWallpaper();
    } catch (e) {
      imageError = String(e);
    } finally {
      busy = false;
    }
  }

  function saveCurrentPreset() {
    const name = presetName.trim();
    if (!name) return;
    void theme.savePreset(name);
    presetName = "";
  }

  function exportJson() {
    json = exportAppearance(a);
    jsonError = "";
    jsonNote = "Exported below. Copy it somewhere safe.";
  }

  async function copyJson() {
    if (!json) exportJson();
    try {
      await navigator.clipboard.writeText(json);
      jsonNote = "Copied to the clipboard.";
    } catch {
      jsonNote = "The clipboard is unavailable here; select the text instead.";
    }
  }

  async function applyJson() {
    const result = importAppearance(json, DEFAULT_APPEARANCE);
    if (!result.ok) {
      jsonError = result.error;
      jsonNote = "";
      return;
    }
    jsonError = "";
    await theme.replaceAppearance(result.appearance);
    jsonNote = "Applied.";
  }

  async function resetAll() {
    if (a.image.present) await theme.clearWallpaper();
    // The saved presets are the user's work, not part of the look being reset.
    await theme.replaceAppearance({
      ...sanitizeAppearance(DEFAULT_APPEARANCE),
      presets: a.presets,
    });
    jsonError = "";
    jsonNote = "Back to the default look.";
  }

  /**
   * Two-step reset, same pattern as the Settings page: the first click arms
   * the button for four seconds, the second one actually resets. No native
   * confirm(), which the WebView renders inconsistently.
   */
  function askReset() {
    if (!resetArmed) {
      resetArmed = true;
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => (resetArmed = false), 4000);
      return;
    }
    clearTimeout(resetTimer);
    resetArmed = false;
    void resetAll();
  }

  async function setEffect(effect: WindowEffect) {
    await theme.setWindowEffect(effect);
  }

  // Sliders paint immediately but save 250 ms late. Commit on release and on
  // teardown so a fast pointerup or a route change cannot drop the last value.
  $effect(() => {
    const flush = () => void theme.flush();
    window.addEventListener("pointerup", flush);
    window.addEventListener("blur", flush);
    return () => {
      window.removeEventListener("pointerup", flush);
      window.removeEventListener("blur", flush);
      clearTimeout(resetTimer);
      void theme.flush();
    };
  });
</script>

<div class="studio">
  <section class="sec">
    <div class="sec-head">
      <h3>Look</h3>
      <button
        class="link"
        class:armed={resetArmed}
        onclick={askReset}
        aria-label={resetArmed ? "Confirm reset of the appearance" : "Reset appearance"}
      >
        {resetArmed ? "Reset everything?" : "Reset appearance"}
      </button>
    </div>

    <div class="field">
      <p class="lbl">Palette mode</p>
      <p class="hint">
        Follows the selected theme by default. A fixed mode keeps the palette but
        flips it light or dark.
      </p>
      <div class="seg" role="group" aria-label="Palette mode">
        {#each MODES as m (m.id)}
          <button
            class:on={a.mode === m.id}
            aria-pressed={a.mode === m.id}
            onclick={() => theme.setAppearance({ mode: m.id })}
          >
            {m.label}
          </button>
        {/each}
      </div>
    </div>

    <div class="field">
      <p class="lbl">Density</p>
      <p class="hint">
        Scales the spacing steps, not the type. Comfortable is the current layout.
      </p>
      <div class="seg" role="group" aria-label="Density">
        {#each DENSITIES as d (d.id)}
          <button
            class:on={a.density === d.id}
            aria-pressed={a.density === d.id}
            onclick={() => theme.setAppearance({ density: d.id })}
          >
            {d.label}
          </button>
        {/each}
      </div>
    </div>

    <div class="field">
      <SliderRow
        label="Corner scale"
        value={a.radius}
        min={0}
        max={200}
        suffix="%"
        hint="A multiplier on the layout's own corner radii. 100% changes nothing; 0 squares everything off."
        onstart={() => theme.markDragging()}
        oninput={(v) => theme.setAppearance({ radius: v })}
      />
    </div>
  </section>

  <section class="sec">
    <h3>Backdrop</h3>

    <div class="field">
      <p class="lbl">Colour</p>
      <p class="hint">The base layer under every panel and behind the wallpaper.</p>
      <div class="seg" role="group" aria-label="Backdrop colour source">
        <button
          class:on={a.backdrop.colorMode === "theme"}
          aria-pressed={a.backdrop.colorMode === "theme"}
          onclick={() => setBackdrop({ colorMode: "theme" })}
        >
          From theme
        </button>
        <button
          class:on={a.backdrop.colorMode === "custom"}
          aria-pressed={a.backdrop.colorMode === "custom"}
          onclick={() => setBackdrop({ colorMode: "custom" })}
        >
          Custom
        </button>
      </div>
    </div>

    {#if a.backdrop.colorMode === "custom"}
      <div class="field">
        <ColorField
          label="Backdrop colour"
          value={a.backdrop.color}
          onchange={(hex) => setBackdrop({ color: hex })}
        />
      </div>
    {/if}

    <div class="field">
      <SliderRow
        label="Colour opacity"
        value={a.backdrop.opacity}
        suffix="%"
        hint="Below 100% the native window and its effect show through."
        onstart={() => theme.markDragging()}
        oninput={(v) => setBackdrop({ opacity: v })}
      />
    </div>
  </section>

  <section class="sec">
    <div class="sec-head">
      <h3>Wallpaper</h3>
      {#if a.image.present}
        <button class="link" onclick={removeImage} disabled={busy || !native}>Remove</button>
      {/if}
    </div>

    {#if !native}
      <p class="note">Picking a file needs the desktop app; the browser preview cannot read one.</p>
    {:else if a.image.present}
      <p class="note">One image is stored with the app and encoded into the settings file as a flag only.</p>
    {:else}
      <p class="note">PNG, JPEG, WebP or GIF, up to 10 MB. The file is copied into the app data folder.</p>
    {/if}

    <div class="field row">
      <button class="btn" onclick={chooseImage} disabled={busy || !native}>
        {busy ? "Working…" : a.image.present ? "Replace image…" : "Choose image…"}
      </button>
      {#if a.image.present}
        <span class="mono ok">stored</span>
      {/if}
      {#if imageError}<span class="err">{imageError}</span>{/if}
    </div>

    {#if a.image.present}
      <div class="split">
        <div class="field">
          <p class="lbl">Fit</p>
          <div class="seg" role="group" aria-label="Image fit">
            {#each FITS as f (f.id)}
              <button
                class:on={a.image.size === f.id}
                aria-pressed={a.image.size === f.id}
                onclick={() => setImage({ size: f.id })}
              >
                {f.label}
              </button>
            {/each}
          </div>
        </div>

        <div class="field">
          <p class="lbl">Anchor</p>
          <div class="anchors" role="group" aria-label="Image anchor">
            {#each ANCHORS as anchor (anchor)}
              <button
                class:on={a.image.position === anchor}
                aria-pressed={a.image.position === anchor}
                aria-label={ANCHOR_LABELS[anchor]}
                title={ANCHOR_LABELS[anchor]}
                onclick={() => setImage({ position: anchor })}
              >
                <span></span>
              </button>
            {/each}
          </div>
        </div>
      </div>

      <div class="field">
        <SliderRow
          label="Image blur"
          value={a.image.blur}
          min={0}
          max={40}
          suffix="px"
          hint="Softens the photo only. Panels, text and rules stay sharp."
          onstart={() => theme.markDragging()}
          oninput={(v) => setImage({ blur: v })}
        />
      </div>

      <div class="split">
        <div class="field">
          <ColorField
            label="Overlay"
            value={a.image.overlayColor}
            onchange={(hex) => setImage({ overlayColor: hex })}
          />
        </div>
        <div class="field">
          <SliderRow
            label="Overlay strength"
            value={a.image.overlayOpacity}
            suffix="%"
            hint="Darkens the photo so text on top stays readable."
            onstart={() => theme.markDragging()}
            oninput={(v) => setImage({ overlayOpacity: v })}
          />
        </div>
      </div>
    {/if}
  </section>

  <section class="sec">
    <h3>Surfaces</h3>
    <p class="note">
      Sidebar, topbar and dialogs fade on their own; panels and cards fade the
      palette's surface colours. Text, icons, accents and rules stay fully
      opaque at any setting.
    </p>

    <div class="sliders">
      {#each SURFACE_ROWS as row (row.key)}
        <SliderRow
          label={row.label}
          value={a.surfaces[row.key]}
          suffix="%"
          hint={row.hint}
          onstart={() => theme.markDragging()}
          oninput={(v) => setSurface(row.key, v)}
        />
      {/each}
    </div>

    <div class="field">
      <SliderRow
        label="Glass blur"
        value={a.surfaces.glassBlur}
        min={0}
        max={40}
        suffix="px"
        hint="Blurs whatever sits behind a translucent surface. Needs at least one surface below 100%."
        onstart={() => theme.markDragging()}
        oninput={(v) => setSurfaces({ glassBlur: v })}
      />
    </div>
  </section>

  <section class="sec">
    <h3>Window</h3>
    <p class="note">
      A native effect behind the transparent window. Windows only; elsewhere the
      choice is saved but nothing changes.
    </p>
    <div class="field">
      <p class="lbl">Effect</p>
      <div class="seg" role="group" aria-label="Window effect">
        {#each EFFECTS as e (e.id)}
          <button
            class:on={a.windowEffect === e.id}
            aria-pressed={a.windowEffect === e.id}
            onclick={() => setEffect(e.id)}
          >
            {e.label}
          </button>
        {/each}
      </div>
    </div>
  </section>

  <section class="sec">
    <h3>Presets</h3>
    <p class="note">
      A saved combination of everything above except the wallpaper file. Applying
      one keeps the current image.
    </p>

    <div class="field row">
      <input
        class="text"
        type="text"
        maxlength="40"
        placeholder="Name this look"
        aria-label="Preset name"
        bind:value={presetName}
        onkeydown={(e) => {
          if (e.key === "Enter") saveCurrentPreset();
        }}
      />
      <button class="btn" onclick={saveCurrentPreset} disabled={!presetName.trim()}>
        Save
      </button>
    </div>

    {#if a.presets.length}
      <ul class="presets">
        {#each a.presets as preset (preset.name)}
          <li>
            <button
              class="pname"
              title="Apply {preset.name}"
              onclick={() => theme.applyPreset(preset.name)}
            >
              {preset.name}
            </button>
            <button
              class="drop"
              aria-label="Delete {preset.name}"
              title="Delete"
              onclick={() => theme.deletePreset(preset.name)}
            >
              ×
            </button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="empty">No presets yet. Save the current look to switch back to it later.</p>
    {/if}
  </section>

  <details class="json">
    <summary>Import and export</summary>
    <p class="note">
      The exported text is the appearance block alone, so it can move between
      machines without carrying tokens or account details.
    </p>

    <div class="field row">
      <button class="btn" onclick={exportJson}>Export</button>
      <button class="btn" onclick={copyJson}>Copy</button>
      <button class="btn" onclick={applyJson} disabled={!json.trim()}>Apply</button>
      {#if jsonNote}<span class="mono ok">{jsonNote}</span>{/if}
    </div>
    {#if jsonError}<p class="err">{jsonError}</p>{/if}

    <textarea
      class="mono area"
      rows="8"
      spellcheck="false"
      aria-label="Appearance JSON"
      placeholder={'{\n  "backdrop": { … }\n}'}
      bind:value={json}
    ></textarea>
  </details>
</div>

<style>
  .studio {
    display: grid;
    gap: var(--sp-5);
  }
  .sec {
    display: grid;
    gap: var(--sp-4);
  }
  .sec + .sec,
  .json {
    padding-top: var(--sp-4);
    border-top: 1px solid var(--border);
  }
  h3 {
    margin: 0;
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
  }
  .sec-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
  }
  .link {
    border: none;
    background: none;
    color: var(--muted);
    font: inherit;
    font-size: 11.5px;
    text-decoration: underline;
    cursor: pointer;
    padding: 0;
  }
  .link:hover {
    color: var(--accent);
  }
  .link:disabled {
    opacity: 0.4;
    cursor: default;
    text-decoration: none;
  }
  .link.armed,
  .link.armed:hover {
    color: var(--danger);
    text-decoration: none;
  }

  .field {
    display: grid;
    gap: 6px;
    min-width: 0;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-3);
  }
  .split {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-4);
    align-items: start;
  }
  .sliders {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: var(--sp-4);
  }

  .lbl {
    margin: 0;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
  }
  .hint,
  .note {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--faint);
  }

  .seg {
    display: inline-flex;
    width: fit-content;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    overflow: hidden;
  }
  .seg button {
    padding: 4px 12px;
    border: none;
    background: var(--bg-elev);
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
  }
  .seg button + button {
    border-left: 1px solid var(--border);
  }
  .seg button:hover {
    color: var(--text);
  }
  .seg button.on {
    background: var(--accent);
    color: var(--accent-contrast);
  }

  .btn {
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
    flex: none;
  }
  .btn:hover:not(:disabled) {
    border-color: var(--accent);
    color: var(--accent);
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .text {
    flex: 1;
    min-width: 160px;
    max-width: 260px;
    height: 30px;
    padding: 0 9px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--bg-elev);
    color: var(--text);
    font: inherit;
    font-size: 12px;
  }
  .text:focus {
    outline: none;
    border-color: var(--accent);
  }

  .mono {
    font-family: var(--font-mono);
    font-size: 10.5px;
    color: var(--faint);
  }
  .ok {
    color: var(--success);
    font-size: 11px;
  }
  .err {
    margin: 0;
    font-size: 11.5px;
    color: var(--danger);
  }
  .empty {
    margin: 0;
    font-size: 11.5px;
    color: var(--faint);
  }

  .anchors {
    display: grid;
    grid-template-columns: repeat(3, 24px);
    grid-auto-rows: 24px;
    gap: 2px;
  }
  .anchors button {
    display: grid;
    place-items: center;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 1px;
    background: var(--bg-elev);
    cursor: pointer;
  }
  .anchors button:hover {
    border-color: var(--border-strong);
  }
  .anchors button span {
    width: 5px;
    height: 5px;
    background: var(--faint);
  }
  .anchors button.on {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .anchors button.on span {
    background: var(--accent);
  }

  .presets {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  .presets li {
    display: flex;
    align-items: center;
    border: 1px solid var(--border);
    border-radius: var(--r-full);
    background: var(--panel-2);
    overflow: hidden;
  }
  .pname {
    padding: 5px 10px;
    border: none;
    background: none;
    color: var(--text);
    font: inherit;
    font-size: 11.5px;
    cursor: pointer;
  }
  .pname:hover {
    color: var(--accent);
  }
  .drop {
    padding: 2px 8px;
    border: none;
    background: none;
    color: var(--faint);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
  }
  .drop:hover {
    color: var(--danger);
  }

  .json summary {
    cursor: pointer;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text);
  }
  .json .note {
    margin-top: 4px;
  }
  .area {
    width: 100%;
    margin-top: var(--sp-3);
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--bg-elev);
    color: var(--text);
    font-family: var(--font-mono);
    font-size: 11px;
    line-height: 1.5;
    resize: vertical;
  }
  .area:focus {
    outline: none;
    border-color: var(--accent);
  }

  @media (max-width: 720px) {
    .split {
      grid-template-columns: 1fr;
    }
    .text {
      max-width: none;
    }
  }
</style>

