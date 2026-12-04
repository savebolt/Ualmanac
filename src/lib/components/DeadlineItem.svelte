<script lang="ts">
  import type { Deadline } from "$lib/api";
  import { countdown, isOverdue } from "$lib/deadlines.svelte";
  import { fmtDateShort, fmtTime } from "$lib/format";
  import { stripHtml } from "$lib/format";
  import { deadlineHref, openDeadline } from "$lib/deadlineLink";
  import Icon from "./Icon.svelte";
  import Badge from "./Badge.svelte";

  let {
    deadline,
    tone = "neutral",
    compact = false,
    now = Date.now(),
    done = false,
    completed = false,
    canToggle = false,
    ontoggle,
  }: {
    deadline: Deadline;
    tone?: "danger" | "warn" | "accent" | "info" | "neutral" | "muted";
    compact?: boolean;
    now?: number;
    done?: boolean;
    completed?: boolean;
    canToggle?: boolean;
    ontoggle?: (done: boolean) => void;
  } = $props();

  const overdue = $derived(deadline.timesort > 0 && isOverdue(deadline, now));
  const finished = $derived(done || completed);
  const undated = $derived(!deadline.timesort);
  const toggleable = $derived(canToggle && !completed);
  const isPast = $derived(tone === "muted");
  const nativeHref = $derived(deadlineHref(deadline));
  const blurb = $derived(stripHtml(deadline.description));
  let expanded = $state(false);
  const when = $derived(`${fmtDateShort(deadline.timesort)} · ${fmtTime(deadline.timesort)}`);
  function open() { if (nativeHref) return; openDeadline(deadline); }
</script>

<div class="item {tone}" class:overdue class:past={isPast} class:done={finished}>
  <div class="lead">
    {#if toggleable}
      <button class="tick" class:on={done} role="checkbox" aria-checked={done} aria-label={done ? "Mark as not done" : "Mark as done"} title={done ? "Mark as not done" : "Mark as done"} onclick={() => ontoggle?.(!done)}>
        {#if done}<Icon name="check" size={12} />{/if}
      </button>
    {:else if completed}
      <span class="tick on static" aria-label="Completed in Moodle"><Icon name="check" size={12} /></span>
    {:else}
      <span class="pip"></span>
    {/if}
  </div>
  <div class="main">
    <p class="name">{deadline.name.replace(/\s+is due$/i, "")}</p>
    {#if !compact}
      <div class="meta">
        {#if undated}<span class="when mono"><Icon name="clock" size={12} /> No due date</span>{:else}<span class="when mono"><Icon name="clock" size={12} /> {when}</span>{/if}
        {#if deadline.course?.fullname}<span class="course truncate">{deadline.course.fullname}</span>{/if}
      </div>
    {/if}
    {#if blurb && !compact}
      <button class="desc" class:open={expanded} aria-expanded={expanded} onclick={() => (expanded = !expanded)}>{blurb}</button>
    {/if}
  </div>
  <div class="tail">
    {#if completed}<Badge tone="muted">Complete</Badge>{:else if done}<Badge tone="muted">Done</Badge>{:else if undated}<Badge tone="neutral">No due date</Badge>{:else}<Badge tone={overdue ? "danger" : tone}>{countdown(deadline.timesort, now)}</Badge>{/if}
    {#if nativeHref}<a class="open" href={nativeHref} title="Open in app" aria-label="Open in app"><Icon name="chevron-right" size={14} /></a>{:else if deadline.url}<button class="open" onclick={open} title="Open in Moodle" aria-label="Open in Moodle"><Icon name="external" size={14} /></button>{/if}
  </div>
</div>

<style>
  .item {
    display: flex; align-items: center; flex-wrap: wrap;
    gap: 12px; padding: 13px 16px;
    background: #001030; border: 1px solid rgba(80,176,176,0.28);
    border-radius: 0; transition: border-color 160ms, background 160ms;
  }
  .item:hover { border-color: #0098C0; background: #00205E; }
  .lead { display: grid; place-items: center; flex: none; }
  .pip { width: 7px; height: 7px; border-radius: 50%; background: #5A7A88; }
  .danger .pip { background: #D97878; } .warn .pip { background: #D9B85B; }
  .accent .pip { background: #007A9A; } .info .pip { background: #50B0B0; }
  .past { opacity: 0.62; } .past .pip { background: #5A7A88; }
  .past .name { font-weight: 500; color: var(--color-text-primary); }
  .done { opacity: 0.7; } .done .name { color: var(--color-text-muted); }
  .tick {
    display: grid; place-items: center; width: 20px; height: 20px; padding: 0;
    border: 1px solid rgba(80,176,176,0.38); border-radius: 2px;
    background: #001030; color: #001030; cursor: pointer;
    transition: all 160ms;
  }
  .tick:hover { border-color: #0098C0; } .tick.on { border-color: var(--color-accent-primary); background: var(--color-accent-primary); color: white; } .tick.static { cursor: default; }
  .main { flex: 1 1 160px; min-width: 0; }
  .name { margin: 0; font-family: var(--font-display); font-size: 0.92rem; font-weight: 500; color: #F2F0E8; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { display: flex; align-items: center; flex-wrap: wrap; gap: 2px 12px; margin-top: 3px; font-size: 0.72rem; color: #819EAA; min-width: 0; overflow: hidden; }
  .when { display: inline-flex; align-items: center; gap: 4px; flex: none; white-space: nowrap; }
  .course { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: 0.85; }
  .desc { display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin: 4px 0 0; padding: 0; border: 0; background: transparent; color: #819EAA; font: inherit; font-size: 0.74rem; line-height: 1.45; text-align: left; cursor: pointer; }
  .desc.open { display: block; -webkit-line-clamp: unset; line-clamp: unset; } .desc:hover { color: #F2F0E8; }
  .tail { display: flex; align-items: center; gap: 8px; flex: none; margin-left: auto; }
  .open { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 2px; border: 1px solid transparent; background: transparent; color: #5A7A88; cursor: pointer; transition: all 160ms; text-decoration: none; }
  .open:hover { color: #80C0B0; background: rgba(0,122,154,0.16); border-color: rgba(80,176,176,0.28); }
  @media (max-width: 620px) { .course { display: none; } }
  @media (max-width: 560px) {
    .item { gap: 8px; padding: 10px 12px; } .main { min-width: 0; } .meta { flex-wrap: wrap; gap: 1px 8px; font-size: 0.70rem; }
    .when { flex: 0 1 auto; min-width: 0; } .desc { font-size: 0.70rem; }
  }
</style>
