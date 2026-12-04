<script lang="ts">
  /**
   * File list with in-app download.
   *
   * Moodle serves pluginfile URLs only with a token appended, so the webview
   * can't just navigate to them. Each row downloads through Rust into the OS
   * temp dir, then hands the path to the default application.
   */
  import type { FileRef } from "$lib/api";
  import { api } from "$lib/api";
  import { fileMeta } from "$lib/activity";
  import { fmtBytes, fmtDate } from "$lib/format";
  import Icon from "./Icon.svelte";

  let {
    files,
    emptyMessage = "No files attached.",
  }: { files: FileRef[]; emptyMessage?: string } = $props();

  let busy = $state<string | null>(null);
  let error = $state("");

  async function get(f: FileRef) {
    if (!f.fileurl) return;
    error = "";
    busy = f.fileurl;
    try {
      const path = await api.downloadFile(f.fileurl, f.filename ?? "download");
      await api.openPath(path);
    } catch (e) {
      error = String(e);
    } finally {
      busy = null;
    }
  }
</script>

{#if error}
  <p class="err">{error}</p>
{/if}

{#if files.length === 0}
  <p class="none">{emptyMessage}</p>
{:else}
  <ul class="files">
    {#each files as f, i (f.fileurl ?? i)}
      {@const meta = fileMeta(f.mimetype, f.filename)}
      <li>
        <button class="file alm-row" onclick={() => get(f)} disabled={busy === f.fileurl}>
          <span class="ic {meta.tone}">
            {#if busy === f.fileurl}
              <span class="spin"></span>
            {:else}
              <Icon name={meta.icon} size={15} />
            {/if}
          </span>
          <span class="body">
            <span class="name">{f.filename ?? "file"}</span>
            <span class="meta mono">
              {#if f.filesize}{fmtBytes(f.filesize)}{/if}
              {#if f.timemodified}· {fmtDate(f.timemodified)}{/if}
            </span>
          </span>
          <span class="act">{busy === f.fileurl ? "Opening…" : "Open"}</span>
        </button>
      </li>
    {/each}
  </ul>
{/if}

<style>
  .files {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .file {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    padding: 9px 12px;
    color: var(--text);
    font: inherit;
    cursor: pointer;
    text-align: left;
    transition:
      border-color var(--t-fast),
      background var(--t-fast),
      box-shadow var(--t-fast);
  }
  .file:hover:not(:disabled) {
    border-color: var(--color-accent-bright, #0098C0);
    background: var(--panel-2);
    box-shadow: inset 0 0 0 1px rgba(0,152,192,0.08);
  }
  .file:disabled {
    cursor: default;
    opacity: 0.75;
  }

  .ic {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 1px;
    background: #001030;
    border: 1px solid rgba(80,176,176,0.18);
    color: var(--muted);
    flex: none;
  }
  .ic.danger {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 15%, transparent);
  }
  .ic.accent {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 15%, transparent);
  }
  .ic.info {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 15%, transparent);
  }
  .ic.success {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 15%, transparent);
  }
  .ic.warn {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 15%, transparent);
  }

  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    font-size: 10.5px;
    color: var(--faint);
  }
  .act {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--accent);
    flex: none;
    opacity: 0;
    transition: opacity var(--t-fast);
  }
  .file:hover .act {
    opacity: 1;
  }

  .spin {
    width: 13px;
    height: 13px;
    border: 2px solid currentColor;
    border-top-color: transparent;
    border-radius: 50%;
    animation: spin 0.7s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  .none {
    margin: 0;
    font-size: 12.5px;
    color: var(--faint);
  }
  .err {
    margin: 0 0 var(--sp-3);
    font-size: 12.5px;
    color: var(--danger);
  }

  /* Below 560 the row becomes two rows: icon and name on the first, the action
     on its own underneath, so the size label and the filename never compete for
     one line. A long filename wraps to two lines and is then clipped — the row
     is a single button, so the whole name still reaches the browser's tooltip
     and the OS dialog. */
  @media (max-width: 560px) {
    .file {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      grid-template-areas:
        "ic body"
        "act act";
      column-gap: 10px;
      row-gap: 6px;
      align-items: start;
      padding: 10px 11px;
      min-height: var(--tap, 44px);
    }
    .ic {
      grid-area: ic;
    }
    .body {
      grid-area: body;
    }
    .name {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      white-space: normal;
      overflow-wrap: anywhere;
      line-height: 1.45;
    }
    .meta {
      overflow-wrap: anywhere;
    }
    .act {
      grid-area: act;
      justify-self: start;
      padding: 3px 9px;
      border: 1px solid var(--border);
      border-radius: var(--r-sm);
      font-size: 11px;
      opacity: 1;
    }
  }
</style>
