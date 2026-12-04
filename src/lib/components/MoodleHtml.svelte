<script lang="ts">
  /**
   * Renders Moodle-authored HTML (page bodies, labels) with the app's own type
   * scale, and keeps the webview where it is: every link goes to the system
   * browser instead of navigating the app away.
   */
  import { api } from "$lib/api";
  import { renderMoodleHtml, type MoodleFile } from "$lib/moodleHtml";

  let {
    html,
    files = [],
    base,
  }: { html?: string; files?: MoodleFile[]; base?: string } = $props();

  const clean = $derived(renderMoodleHtml(html, files, base));

  let host = $state<HTMLDivElement | null>(null);

  $effect(() => {
    const node = host;
    if (!node) return;
    const onclick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest?.("a");
      const href = link?.getAttribute("href");
      if (!href) return;
      e.preventDefault();
      api.openExternal(href);
    };
    node.addEventListener("click", onclick);
    return () => node.removeEventListener("click", onclick);
  });
</script>

{#if clean}
  <div class="md" bind:this={host}>{@html clean}</div>
{/if}

<style>
  .md {
    font-size: 14px;
    line-height: 1.7;
    color: var(--text);
    max-width: 78ch;
    overflow-wrap: anywhere;
  }
  .md :global(> :first-child) {
    margin-top: 0;
  }
  .md :global(> :last-child) {
    margin-bottom: 0;
  }
  .md :global(p) {
    margin: 0 0 0.9em;
  }
  .md :global(h1),
  .md :global(h2),
  .md :global(h3),
  .md :global(h4),
  .md :global(h5) {
    margin: 1.5em 0 0.5em;
    font-family: var(--font-display);
    line-height: 1.3;
    letter-spacing: -0.01em;
    color: var(--text-strong);
  }
  .md :global(h1) {
    font-size: 22px;
  }
  .md :global(h2) {
    font-size: 18px;
  }
  .md :global(h3) {
    font-size: 15.5px;
  }
  .md :global(h4),
  .md :global(h5) {
    font-size: 14px;
  }
  .md :global(a) {
    color: var(--accent);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .md :global(a:hover) {
    color: var(--accent-2);
  }
  .md :global(ul),
  .md :global(ol) {
    margin: 0 0 0.9em;
    padding-left: 1.5em;
  }
  .md :global(li) {
    margin-bottom: 0.25em;
  }
  .md :global(blockquote) {
    margin: 1.1em 0;
    padding: 2px 0 2px 14px;
    border-left: 2px solid var(--border-strong);
    color: var(--muted);
  }
  .md :global(img) {
    max-width: 100%;
    height: auto;
    display: block;
    margin: 0.6em 0;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--panel-2);
  }
  .md :global(table) {
    width: 100%;
    margin: 1em 0;
    border-collapse: collapse;
    font-size: 13px;
  }
  .md :global(th),
  .md :global(td) {
    padding: 6px 9px;
    border: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
  }
  .md :global(th) {
    background: var(--panel-2);
    font-weight: 650;
    color: var(--text-strong);
  }
  .md :global(code),
  .md :global(pre) {
    font-family: var(--font-mono);
    font-size: 12.5px;
  }
  .md :global(code) {
    padding: 1px 4px;
    background: var(--panel-2);
    border-radius: var(--r-sm);
  }
  .md :global(pre) {
    margin: 1em 0;
    padding: 10px 12px;
    background: var(--panel-2);
    border-radius: var(--r-sm);
    overflow-x: auto;
    line-height: 1.55;
  }
  .md :global(pre code) {
    padding: 0;
    background: none;
  }
  .md :global(hr) {
    margin: 1.6em 0;
    border: 0;
    border-top: 1px solid var(--border);
  }

  /* Moodle pages are authored for a desktop editor: a table with six columns or
     a 1200px screenshot is normal there and wider than a 360dp phone. The body
     text already wraps anywhere; below 560 the tables stop trying to fit and
     scroll inside themselves instead, and images never exceed the column. This
     is the one place every activity page gets that treatment, so no route has
     to repeat it. */
  @media (max-width: 560px) {
    .md {
      font-size: 13.5px;
      line-height: 1.65;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .md :global(table) {
      display: block;
      overflow-x: auto;
      max-width: 100%;
      width: auto;
      -webkit-overflow-scrolling: touch;
    }
    .md :global(img) {
      max-width: 100%;
      height: auto;
    }
    .md :global(pre) {
      max-width: 100%;
      overflow-x: auto;
    }
    .md :global(ul),
    .md :global(ol) {
      padding-left: 1.15em;
    }
    .md :global(blockquote) {
      padding-left: 10px;
    }
  }
</style>