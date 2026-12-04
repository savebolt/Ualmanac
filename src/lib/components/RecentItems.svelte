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
      <a class="ri" href={activityHref(it.courseid, { id: it.cmid, modname: it.modname })}>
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
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--panel);
    color: inherit;
    text-decoration: none;
    transition:
      border-color var(--t-fast),
      background var(--t-fast);
  }
  .ri:hover {
    border-color: var(--border-strong);
    background: var(--panel-2);
    text-decoration: none;
  }
  .ri:hover .go {
    color: var(--accent);
  }

  .ic {
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: var(--r-sm);
    background: var(--panel-2);
    color: var(--faint);
    flex: none;
  }
  .ic.accent {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .ic.info {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 14%, transparent);
  }
  .ic.warn {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 14%, transparent);
  }
  .ic.success {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 14%, transparent);
  }
  .ic.danger {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 14%, transparent);
  }

  .txt {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-size: 13px;
    font-weight: 550;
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