<script lang="ts">
  import type { CalendarEvent } from "$lib/calendar";
  import type { Deadline } from "$lib/api";
  import { dayKey, eventTone, parseDayKey } from "$lib/calendar";
  import { isOverdue } from "$lib/deadlines.svelte";
  import { fmtDateShort } from "$lib/format";
  import DeadlineItem from "./DeadlineItem.svelte";
  import Icon from "./Icon.svelte";

  let {
    dateKey,
    events,
    now,
    nextEvent = null,
    onjump,
    ontoggle,
    reveal = 0,
  }: {
    dateKey: string;
    events: CalendarEvent[];
    now: number;
    nextEvent?: CalendarEvent | null;
    onjump?: () => void;
    /** Ticks a row off from inside the panel. */
    ontoggle?: (deadline: Deadline, done: boolean) => void;
    /** Bumped by the page on every cell pick, so re-picking the shown day reopens. */
    reveal?: number;
  } = $props();

  /**
   * Below 560px the panel is a bottom sheet, which needs a way out that does not
   * depend on the page: the grab handle and the scrim both set this. It starts
   * shut and opens on a pick (the page bumps `reveal`), so the sheet is only
   * ever in the way after the reader asked for a day. Above the breakpoint
   * `.shut` carries no rule, so the plain side panel ignores the flag entirely
   * and stays visible.
   */
  let dismissed = $state(true);
  /**
   * The last selection the effect saw. Plain locals (not `$state`) on purpose:
   * this is bookkeeping, and copying a prop into a plain local at declaration
   * would only capture its first value.
   */
  let seenKey = "";
  let seenReveal = -1;
  $effect(() => {
    const key = dateKey;
    const rev = reveal;
    if (seenReveal < 0) {
      seenReveal = rev;
      seenKey = key;
      return;
    }
    if (rev !== seenReveal) {
      // An explicit pick always shows the day.
      seenReveal = rev;
      seenKey = key;
      dismissed = false;
    } else if (key !== seenKey) {
      // The month moved without a pick: get the sheet out of the way.
      seenKey = key;
      dismissed = true;
    }
  });

  const dateTs = $derived(parseDayKey(dateKey));
  const isToday = $derived(dateKey === dayKey(now));
  const heading = $derived(
    new Date(dateTs).toLocaleDateString(undefined, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    }),
  );

  /** Old deadlines fade out, the same way the agenda's "Past" group does. */
  function toneFor(event: CalendarEvent): "danger" | "warn" | "accent" | "neutral" | "muted" {
    if (event.done || event.completed) return "muted";
    if (event.ts < now && !isOverdue(event.deadline, now)) return "muted";
    return eventTone(event, now);
  }
</script>

{#if !dismissed}
  <button class="scrim" aria-label="Close day panel" onclick={() => (dismissed = true)}></button>
{/if}

<aside class="panel" class:shut={dismissed} aria-label="Events on {heading}">
  <button class="grab" aria-label="Close day panel" onclick={() => (dismissed = true)}>
    <span class="bar"></span>
  </button>

  <div class="head">
    <div class="grow">
      <p class="date">{heading}</p>
      <p class="count" aria-live="polite">
        {events.length}
        {events.length === 1 ? "event" : "events"}
        {#if isToday}<span class="today">· today</span>{/if}
      </p>
    </div>
  </div>

  {#if events.length > 0}
    <div class="list">
      {#each events as event (event.deadline.id)}
        <DeadlineItem
          deadline={event.deadline}
          tone={toneFor(event)}
          {now}
          done={event.done}
          completed={event.completed}
          canToggle={!!ontoggle}
          ontoggle={(done) => ontoggle?.(event.deadline, done)}
        />
      {/each}
    </div>
  {:else}
    <div class="empty">
      <div class="glyph"><Icon name="calendar" size={18} /></div>
      <p class="etitle">No events</p>
      <p class="emsg">No events scheduled on this day.</p>
      {#if nextEvent && onjump}
        <button class="jump" onclick={onjump}>
          Next: {fmtDateShort(nextEvent.deadline.timesort)}
          <Icon name="arrow-right" size={13} />
        </button>
      {/if}
    </div>
  {/if}
</aside>

<style>
  .panel { align-self:start; position:sticky; top:0; display:flex; flex-direction:column; gap:12px; min-width:0; background:#001E50; border:1px solid rgba(80,176,176,0.28); border-radius:6px; padding:16px; }
  .scrim, .grab { display:none; }
  .head { display:flex; align-items:flex-start; gap:12px; padding-bottom:12px; border-bottom:1px solid rgba(80,176,176,0.14); } .grow { min-width:0; }
  .date { margin:0; font-family:"Cormorant Garamond",serif; font-size:1.05rem; font-weight:600; color:#F2F0E8; line-height:1.35; }
  .count { margin:2px 0 0; font-size:0.72rem; color:#819EAA; font-family:"JetBrains Mono",monospace; } .today { color:#50B0B0; }
  .list { display:flex; flex-direction:column; gap:8px; }
  .empty { display:flex; flex-direction:column; align-items:center; gap:5px; padding:30px 16px; text-align:center; border:1px dashed rgba(80,176,176,0.28); border-radius:6px; background:rgba(0,30,80,0.42); }
  .glyph { display:grid; place-items:center; width:34px; height:34px; border-radius:999px; background:#001030; border:1px solid rgba(80,176,176,0.22); color:#5A7A88; margin-bottom:2px; }
  .etitle { margin:0; font-family:"Cormorant Garamond",serif; font-size:0.95rem; font-weight:600; color:#F2F0E8; } .emsg { margin:0; font-size:0.78rem; color:#819EAA; max-width:30ch; line-height:1.45; font-family:"DM Sans",sans-serif; }
  .jump { display:inline-flex; align-items:center; gap:5px; margin-top:8px; padding:6px 11px; border:1px solid rgba(80,176,176,0.28); border-radius:4px; background:#001030; color:#50B0B0; font:inherit; font-size:0.72rem; font-weight:600; cursor:pointer; transition:border-color 140ms ease, background 140ms ease; }
  .jump:hover { border-color:#007A9A; background:rgba(0,122,154,0.14); }
  @media (max-width:980px) { .panel { position:static; } }
  @media (max-width:560px) {
    .scrim { display:block; position:fixed; inset:0; z-index:59; border:0; padding:0; background:rgba(1,20,63,0.55); cursor:pointer; }
    .panel { position:fixed; inset:auto 0 0 0; z-index:60; max-height:72dvh; overflow-y:auto; padding:0 16px calc(16px + env(safe-area-inset-bottom, 0px)); border-radius:6px 6px 0 0; border-top:1px solid #007A9A; background:#001E50; box-shadow:0 -8px 36px rgba(0,8,30,0.55); gap:12px; }
    .panel.shut { display:none; }
    .grab { display:grid; place-items:center; position:sticky; top:0; z-index:1; width:100%; height:22px; padding:0; border:0; background:#001E50; cursor:pointer; flex:none; }
    .bar { width:36px; height:4px; border-radius:999px; background:rgba(80,176,176,0.28); } .head { padding-top:0; }
  }
</style>