<script lang="ts">
  /**
   * "Continue where you left off" strip.
   *
   * Moodle's recently-accessed block already gives us `cmid`, `courseid` and
   * `modname`, so every row can link straight to its native activity page.
   */
  import type { RecentItem } from "$lib/api";
  import { activityMeta } from "$lib/activity";
  import { activityHref } from "$lib/activityRoutes";
  import { fmtRelative, parseCourse } from "$lib/format";
  import Skeleton from "./Skeleton.svelte";
  import Icon from "./Icon.svelte";

  let {
    items,
    loading = false,
    limit = 6,
  }: { items: RecentItem[]; loading?: boolean; limit?: number } = $props();

  const shown = $derived(items.slice(0, limit));
</script>

{#if loading}
  <div class="wrap">
    {#each [1, 2, 3] as i (i)}<Skeleton block height={38} />{/each}
  </div>
{:else if shown.length > 0}
  <div class="wrap">
    {#each shown as it (it.cmid)}
      {@const meta = activityMeta(it.modname)}
      {@const course = it.coursename ? parseCourse(it.coursename).name : ""}
      <a class="ri alm-row" href={activityHref(it.courseid, { id: it.cmid, modname: it.modname })}>
        <span class="ic {meta.tone}"><Icon name={meta.icon} size={14} /></span>
        <span class="txt">
          <span class="name truncate">{it.name}</span>
          <span class="sub">
            <span class="type">{meta.label}</span>
            {#if course}
              <span class="dot">·</span>
              <span class="course truncate">{course}</span>
            {/if}
          </span>
        </span>
        <span class="when mono">{fmtRelative(it.timeaccess)}</span>
        <span class="go"><Icon name="chevron-right" size={13} /></span>
      </a>
    {/each}
  </div>
{/if}

<style>
  .wrap {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .ri {
    display: grid;
    grid-template-columns: 30px minmax(0, 1fr) auto 16px;
    align-items: center;
    gap: var(--sp-3);
    padding: 9px var(--sp-4);
    color: inherit;
    text-decoration: none;
    transition:
      border-color var(--t-fast),
      background var(--t-fast),
      box-shadow var(--t-fast);
  }
  .ri:hover {
    border-color: var(--color-accent-bright, #0098C0);
    background: #001e50;
    box-shadow: inset 0 0 0 1px rgba(0,152,192,0.08);
    text-decoration: none;
  }
  .ri:hover .go {
    color: var(--color-seafoam, #50B0B0);
  }

  .ic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 1px;
    background: var(--color-bg-deep, #001030);
    border: 1px solid rgba(80,176,176,0.2);
    color: var(--faint);
    flex: none;
  }
  .ic.accent {
    color: var(--color-seafoam-light, #80C0B0);
    background: rgba(0,122,154,0.12);
  }
  .ic.info {
    color: var(--color-seafoam, #50B0B0);
    background: rgba(80,176,176,0.1);
  }
  .ic.warn {
    color: var(--warn);
    background: rgba(217,184,91,0.1);
  }
  .ic.success {
    color: var(--success);
    background: rgba(80,184,154,0.1);
  }
  .ic.danger {
    color: var(--danger);
    background: rgba(217,120,120,0.1);
  }

  .txt {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 0.98rem;
    font-weight: 600;
    color: var(--text-strong);
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: 11px;
    color: var(--faint);
  }
  .type {
    flex: none;
  }
  .dot {
    flex: none;
  }
  .course {
    min-width: 0;
  }

  .when {
    flex: none;
    font-size: 10.5px;
    color: var(--faint);
    white-space: nowrap;
  }
  .go {
    display: grid;
    place-items: center;
    color: var(--faint);
    transition: color var(--t-fast);
  }

  /* Phone: the relative time leaves the right column and sits under the name,
     so it cannot squeeze it. Icon and chevron span both rows. */
  @media (max-width: 560px) {
    .ri {
      grid-template-columns: 24px minmax(0, 1fr) 16px;
      grid-template-areas:
        "ic txt go"
        "ic when go";
      gap: 2px var(--sp-2);
      padding: 8px var(--sp-3);
    }
    .ic {
      grid-area: ic;
      width: 24px;
      height: 24px;
    }
    .txt {
      grid-area: txt;
    }
    .when {
      grid-area: when;
      font-size: 10px;
    }
    .go {
      grid-area: go;
    }
  }
</style>