<script lang="ts">
  /**
   * Shared header for every activity page: breadcrumb, type chip, title,
   * and a "open in Moodle" escape hatch.
   */
  import Icon from "./Icon.svelte";
  import Badge from "./Badge.svelte";
  import { activityMeta } from "$lib/activity";

  let {
    courseid,
    coursename,
    modname,
    title,
    url,
    onopen,
  }: {
    courseid: number;
    coursename?: string;
    modname: string;
    title: string;
    url?: string;
    onopen?: () => void;
  } = $props();

  const meta = $derived(activityMeta(modname));
</script>

<nav class="crumbs">
  <a href="/courses">Courses</a>
  <Icon name="chevron-right" size={13} />
  <a href="/courses/{courseid}" class="truncate">{coursename ?? `Course ${courseid}`}</a>
  <Icon name="chevron-right" size={13} />
  <span class="truncate">{title}</span>
</nav>

<header class="head">
  <div class="titles">
    <!-- A row even when one chip, so a page adding dates or state to the
         header does not have to change the layout contract below. -->
    <div class="chips">
      <Badge tone={meta.tone}>
        <Icon name={meta.icon} size={12} /> {meta.label}
      </Badge>
    </div>
    <h1>{title}</h1>
  </div>
  {#if url}
    <button class="open" onclick={onopen} title="Open this activity in Moodle">
      <Icon name="external" size={14} /> Moodle
    </button>
  {/if}
</header>

<style>
  .crumbs {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--faint);
    margin-bottom: var(--sp-4);
    min-width: 0;
  }
  .crumbs a {
    color: var(--muted);
    text-decoration: none;
    white-space: nowrap;
  }
  /* "Courses" is a fixed label, not a flexible one: without this it shrinks
     and wraps mid-word on a narrow screen. */
  .crumbs a:first-of-type {
    flex: none;
  }
  .crumbs a:hover {
    color: var(--accent);
  }

  .head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-4);
    margin-bottom: var(--sp-5);
  }
  .titles {
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-3);
  }
  /* A meta strip rather than a bare badge: the type, the due date and the
     status all land here, and a narrow screen may scroll them sideways instead
     of wrapping the title around them. */
  .chips {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
    max-width: 100%;
  }
  h1 {
    font-size: 22px;
    line-height: 1.3;
    overflow-wrap: anywhere;
  }
  .open {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    font-weight: 550;
    cursor: pointer;
    white-space: nowrap;
    flex: none;
  }
  .open:hover {
    color: var(--accent);
    border-color: var(--accent);
  }

  /* Below 560 there is no room for a title and an escape hatch side by side:
     the title takes the full line and the meta strip scrolls on its own. The
     chips keep their intrinsic width (`flex: none`) so they overflow the strip
     rather than squeezing their text, and the strip clips that overflow
     instead of widening the page. */
  @media (max-width: 560px) {
    .head {
      flex-direction: column;
      align-items: stretch;
      gap: var(--sp-3);
      margin-bottom: var(--sp-4);
    }
    .titles {
      width: 100%;
    }
    .chips {
      width: 100%;
      overflow-x: auto;
      overflow-y: hidden;
      scrollbar-width: none;
      -webkit-overflow-scrolling: touch;
    }
    .chips::-webkit-scrollbar {
      display: none;
    }
    .chips > :global(*) {
      flex: none;
    }
    h1 {
      font-size: 19px;
    }
    .open {
      align-self: flex-start;
      min-height: var(--tap, 44px);
    }
  }
</style>
