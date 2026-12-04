<script lang="ts">
  import type { Course } from "$lib/api";
  import { stripHtml, parseCourse } from "$lib/format";
  import ProgressRing from "./ProgressRing.svelte";
  import Icon from "./Icon.svelte";
  import Ornament from "./Ornament.svelte";

  let { course }: { course: Course } = $props();

  const parsed = $derived(parseCourse(course.fullname));
  const summary = $derived(stripHtml(course.summary).slice(0, 140));
</script>

<a class="card" href="/courses/{course.id}">
  <span class="corner-orn"><Ornament variant="star4" size={14} /></span>
  <div class="top">
    <div class="titles">
      <p class="name">{parsed.name}</p>
      <p class="sub">
        {#if course.coursecategory}
          <span class="cat">{course.coursecategory}</span>
        {/if}
        {#if parsed.termLabel && parsed.year}
          <span class="term mono">{parsed.termLabel}</span>
        {/if}
      </p>
    </div>
    {#if course.hasprogress && typeof course.progress === "number"}
      <ProgressRing value={course.progress} size={44} stroke={4} />
    {/if}
  </div>

  {#if summary}
    <p class="summary">{summary}</p>
  {:else}
    <p class="summary empty">No description</p>
  {/if}

  <div class="foot">
    {#if course.isfavourite}
      <span class="star" title="Favourite">★</span>
    {/if}
    <span class="more">Open <Icon name="chevron-right" size={13} /></span>
  </div>
</a>

<style>
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 20px;
    background: var(--color-bg-card, #001A4D);
    border: 1px solid var(--color-border-primary, #0E3A6E);
    border-radius: 6px;
    color: inherit;
    text-decoration: none;
    transition: border-color 150ms ease, background 150ms ease;
    min-height: 160px;
    overflow: hidden;
  }
  .card:hover {
    border-color: var(--color-accent-bright, #0098C0);
    background: #00205E;
    text-decoration: none;
  }

  .corner-orn {
    position: absolute;
    top: 10px;
    right: 12px;
    opacity: 0.15;
    color: var(--color-seafoam-light, #80C0B0);
    pointer-events: none;
  }

  .top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .titles { min-width: 0; flex: 1; }
  .name {
    margin: 0;
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.1rem;
    font-weight: 600;
    color: var(--color-text-primary, #F2F0E8);
    line-height: 1.25;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    padding-right: 18px;
  }
  .sub {
    display: flex;
    align-items: center;
    gap: 7px;
    margin: 6px 0 0;
    min-width: 0;
  }
  .cat {
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 10.5px;
    font-weight: 500;
    letter-spacing: 0.04em;
    color: var(--color-text-secondary, #B5C9CB);
    padding: 1px 7px;
    border-radius: 2px;
    background: var(--color-bg-deep, #001030);
    border: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .term {
    font-size: 10px;
    color: var(--color-text-muted, #819EAA);
    letter-spacing: 0.03em;
    flex: none;
  }

  .summary {
    margin: 0;
    flex: 1;
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 12.5px;
    line-height: 1.6;
    color: var(--color-text-secondary, #B5C9CB);
    display: -webkit-box;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .summary.empty {
    color: var(--color-text-muted, #819EAA);
    font-style: italic;
  }

  .foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: auto;
  }
  .star { color: var(--color-warning, #D9B85B); font-size: 13px; }
  .more {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 11.5px;
    font-weight: 600;
    color: var(--color-seafoam, #50B0B0);
    opacity: 0;
    transition: opacity 150ms ease;
  }
  .card:hover .more { opacity: 1; }

  @media (max-width: 560px) {
    .card { padding: 16px; gap: 8px; min-height: 0; }
    .name { font-size: 1rem; overflow-wrap: anywhere; }
    .sub { flex-wrap: wrap; gap: 4px 8px; }
    .cat { min-width: 0; max-width: 100%; }
    .more { opacity: 1; }
    .foot { min-height: 0; }
  }
</style>
