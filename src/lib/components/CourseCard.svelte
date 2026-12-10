<script lang="ts">
  import type { Course } from "$lib/api";
  import { stripHtml, parseCourse } from "$lib/format";
  import ProgressRing from "./ProgressRing.svelte";
  import Icon from "./Icon.svelte";
  import Ornament from "./Ornament.svelte";
  import CourseArt from "./CourseArt.svelte";
  import { courseFamily } from "$lib/courseFamily";

  let { course }: { course: Course } = $props();

  const parsed = $derived(parseCourse(course.fullname));
  const summary = $derived(stripHtml(course.summary).slice(0, 140));
  const family = $derived(courseFamily(parsed.name, course.coursecategory));
</script>

<a class="card alm-plate" href="/courses/{course.id}">
  <span class="watermark" aria-hidden="true"><Ornament variant="branch" size={18} /></span>

  <div class="art" aria-hidden="true">
    <CourseArt name={parsed.name} {family} />
  </div>

  <div class="kicker">
    <span class="kmark" aria-hidden="true"><Ornament variant="star4" size={9} /></span>
    <span class="kcat">{course.coursecategory ?? "Course"}</span>
    {#if parsed.termLabel && parsed.year}
      <span class="krule" aria-hidden="true"></span>
      <span class="kterm mono">{parsed.termLabel}</span>
    {/if}
  </div>

  <div class="top">
    <div class="titles">
      <p class="name">{parsed.name}</p>
    </div>
    {#if course.hasprogress && typeof course.progress === "number"}
      <ProgressRing value={course.progress} size={46} stroke={3.5} />
    {/if}
  </div>

  {#if summary}
    <p class="summary">{summary}</p>
  {:else}
    <p class="summary empty">No description</p>
  {/if}

  <div class="foot">
    {#if course.isfavourite}
      <span class="star" title="Favourite">★ Favourite</span>
    {/if}
    <span class="more">Open course <Icon name="chevron-right" size={13} /></span>
  </div>
</a>

<style>
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 11px;
    padding: 18px 20px 16px;
    color: inherit;
    text-decoration: none;
    transition: border-color 150ms ease, background 150ms ease, box-shadow 150ms ease;
    min-height: 184px;
    overflow: hidden;
  }
  .card::after { opacity: 0.4; }
  .card:hover {
    border-color: var(--color-accent-bright, #0098C0);
    background:
      linear-gradient(180deg, rgba(0,152,192,0.07), transparent 42%),
      var(--color-bg-card, #001A4D);
    box-shadow:
      inset 0 0 0 1px rgba(1,16,48,0.72),
      inset 0 0 0 2px rgba(128,192,176,0.08),
      0 14px 30px rgba(0,8,30,0.24);
    text-decoration: none;
  }
  .card:focus-visible { outline-offset: 3px; }

  .watermark {
    position: absolute;
    right: 12px;
    bottom: 8px;
    z-index: 0;
    color: var(--color-seafoam-light, #80C0B0);
    opacity: 0.10;
    pointer-events: none;
    transform: rotate(-12deg);
  }

  .kicker {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    color: var(--color-text-muted, #819EAA);
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .art {
    position: relative;
    z-index: 0;
    margin: -18px -20px 0;
    border-bottom: 1px solid rgba(80,176,176,0.16);
    background: var(--color-bg-deep, #001030);
    overflow: hidden;
  }
  .kmark { display:inline-flex; color: var(--color-seafoam, #50B0B0); flex:none; }
  .kcat { color: var(--color-seafoam-light, #80C0B0); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .krule { width:14px; height:1px; background:rgba(80,176,176,0.32); flex:none; }
  .kterm { font-size:9px; letter-spacing:0.04em; color:var(--color-text-muted, #819EAA); flex:none; }

  .top {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .titles { min-width: 0; flex: 1; }
  .name {
    margin: 0;
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.32rem;
    font-weight: 600;
    color: var(--color-text-primary, #F2F0E8);
    line-height: 1.14;
    letter-spacing: -0.012em;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    padding-right: 4px;
  }

  .summary {
    position: relative;
    z-index: 1;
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
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-top: auto;
    padding-top: 10px;
    border-top: 1px solid rgba(80,176,176,0.16);
  }
  .star {
    color: var(--color-warning, #D9B85B);
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .more {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--color-seafoam, #50B0B0);
    opacity: 0.7;
    transition: opacity 150ms ease, color 150ms ease;
  }
  .card:hover .more { opacity: 1; color: var(--color-seafoam-light, #80C0B0); }

  @media (max-width: 560px) {
    .card { padding: 15px 16px 14px; gap: 9px; min-height: 0; }
    .art { margin: -15px -16px 0; }
    .name { font-size: 1.18rem; overflow-wrap: anywhere; }
    .kicker { flex-wrap: wrap; gap: 3px 6px; }
    .kterm { font-size: 8.5px; }
    .more { opacity: 1; }
    .foot { min-height: 0; }
  }
</style>
