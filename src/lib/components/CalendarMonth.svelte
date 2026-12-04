<script lang="ts">
  import type { CalendarEvent, MonthCell } from "$lib/calendar";
  import { dayKey, eventTone, monthMatrix, shiftMonth, weekdayLabels } from "$lib/calendar";
  import { fmtTime } from "$lib/format";

  let {
    year,
    month,
    eventsByDay,
    selectedKey,
    todayKey,
    now,
    onselect,
    onopen,
    weekStart = 1,
  }: {
    year: number;
    month: number;
    eventsByDay: Map<string, CalendarEvent[]>;
    selectedKey: string;
    todayKey: string;
    now: number;
    onselect: (key: string) => void;
    onopen: (event: CalendarEvent) => void;
    weekStart?: number;
  } = $props();

  const cells = $derived(monthMatrix(year, month, weekStart));
  /** Six weeks of seven cells; rows exist because ARIA needs them. */
  const rows = $derived(
    Array.from({ length: 6 }, (_, i) => cells.slice(i * 7, i * 7 + 7)),
  );
  const labels = $derived(weekdayLabels(weekStart));
  const monthName = $derived(
    new Date(year, month, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" }),
  );

  let gridEl: HTMLDivElement | undefined = $state();

  /** Focus follows the roving selection, including across a month swap. */
  function focusCell(key: string, tries = 0) {
    requestAnimationFrame(() => {
      const el = gridEl?.querySelector<HTMLElement>(`[data-key="${key}"]`);
      if (el) el.focus();
      else if (tries < 3) focusCell(key, tries + 1);
    });
  }

  function pick(cell: MonthCell) {
    onselect(cell.key);
    focusCell(cell.key);
  }

  function openFirst(cell: MonthCell) {
    const list = eventsByDay.get(cell.key) ?? [];
    if (list.length) onopen(list[0]);
  }

  function keydown(event: KeyboardEvent, cell: MonthCell) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openFirst(cell);
      return;
    }

    if (event.key === "Home") {
      event.preventDefault();
      onselect(todayKey);
      focusCell(todayKey);
      return;
    }

    if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      const key = dayKey(shiftMonth(cell.ts, event.key === "PageUp" ? -1 : 1));
      onselect(key);
      focusCell(key);
      return;
    }

    let delta = 0;
    if (event.key === "ArrowLeft") delta = -1;
    else if (event.key === "ArrowRight") delta = 1;
    else if (event.key === "ArrowUp") delta = -7;
    else if (event.key === "ArrowDown") delta = 7;
    else return;

    event.preventDefault();
    const index = cells.findIndex((c) => c.key === cell.key);
    const next = cells[Math.max(0, Math.min(cells.length - 1, index + delta))];
    if (next) pick(next);
  }

  function chipTitle(event: CalendarEvent): string {
    const parts = [fmtTime(event.deadline.timesort), event.deadline.name];
    if (event.deadline.course?.fullname) parts.push(event.deadline.course.fullname);
    return parts.join(" · ");
  }

  function cellLabel(cell: MonthCell, count: number): string {
    const date = new Date(cell.ts).toLocaleDateString(undefined, {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    return `${date}, ${count} ${count === 1 ? "event" : "events"}`;
  }
</script>

<div class="wrap">
  <div class="grid" role="grid" aria-label={monthName} bind:this={gridEl}>
    <div class="row" role="row">
      {#each labels as label, i (label)}
        <div class="wd" class:we={i >= 5} role="columnheader">{label}</div>
      {/each}
    </div>

    {#each rows as row, r (r)}
      <div class="row" role="row">
        {#each row as cell (cell.key)}
          {@const dayEvents = eventsByDay.get(cell.key) ?? []}
          <div
            class="cell"
            class:out={!cell.inMonth}
            class:weekend={cell.weekend}
            class:today={cell.key === todayKey}
            class:sel={cell.key === selectedKey}
            role="gridcell"
            aria-selected={cell.key === selectedKey}
            aria-current={cell.key === todayKey ? "date" : undefined}
            aria-label={cellLabel(cell, dayEvents.length)}
            tabindex={cell.key === selectedKey ? 0 : -1}
            data-key={cell.key}
            onclick={() => pick(cell)}
            onkeydown={(event) => keydown(event, cell)}
          >
            <div class="top">
              <span class="num mono">{cell.day}</span>
              {#if dayEvents.length > 0}
                <span class="count mono">{dayEvents.length}</span>
              {/if}
            </div>

            <div class="chips">
              {#each dayEvents.slice(0, 2) as event (event.deadline.id)}
                <button
                  type="button"
                  class="ev {eventTone(event, now)}"
                  class:opening={event.opens}
                  title={chipTitle(event)}
                  tabindex="-1"
                  onclick={(e) => {
                    e.stopPropagation();
                    onopen(event);
                  }}
                >
                  <span class="dot"></span>
                  <span class="ct">{event.deadline.name.replace(/\s+is due$/i, "")}</span>
                </button>
              {/each}
              {#if dayEvents.length > 2}
                <span class="more mono">+{dayEvents.length - 2}</span>
              {/if}
            </div>

            <!-- Phone stand-in for the chips: at most three dots, same tones.
                 Purely decorative — the cell's aria-label carries the count. -->
            <div class="dots" aria-hidden="true">
              {#each dayEvents.slice(0, 3) as event (event.deadline.id)}
                <span class="d {eventTone(event, now)}" class:hollow={event.opens}></span>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    {/each}
  </div>

  <div class="legend" aria-hidden="true">
    <span class="lg danger"><i></i>Overdue</span>
    <span class="lg warn"><i></i>Today</span>
    <span class="lg accent"><i></i>Next 3 days</span>
    <span class="lg opening"><i></i>Opens</span>
  </div>
</div>

<style>
  .wrap { min-width:0; }
  .grid { display:flex; flex-direction:column; gap:1px; background:rgba(80,176,176,0.22); border:1px solid rgba(128,192,176,0.34); border-radius:1px; box-shadow:inset 0 0 0 1px rgba(1,16,48,.7), 0 14px 34px rgba(0,8,30,.18); overflow:hidden; user-select:none; }
  .row { display:grid; grid-template-columns:repeat(7, minmax(0,1fr)); gap:1px; }
  .wd { padding:7px 9px; background:#001030; color:#50B0B0; font-family:"DM Sans",sans-serif; font-size:0.61rem; font-weight:600; letter-spacing:0.18em; text-transform:uppercase; }
  .wd.we { color:#5A7A88; }
  .cell { display:flex; flex-direction:column; gap:3px; min-width:0; height:clamp(84px, 9.5vh, 100px); overflow:hidden; padding:5px 6px 6px; background:#001E50; cursor:pointer; outline:none; transition:background 140ms ease, border-color 140ms ease; border:1px solid transparent; }
  .cell:hover { background:#00205E; border-color:rgba(80,176,176,0.22); }
  .cell.out { background:rgba(0,16,48,0.7); } .cell.out .num { color:#5A7A88; } .cell.weekend .num { color:#819EAA; }
  .cell.today { background:#00205E; border-color:#007A9A; } .cell.today .num { color:#50B0B0; font-weight:700; }
  .cell.sel { background:#0A2456; box-shadow:inset 0 0 0 1px #007A9A; }
  .cell:focus-visible { box-shadow:inset 0 0 0 2px #80C8D0; } .cell.sel:focus-visible { box-shadow:inset 0 0 0 2px #80C8D0; }
  .top { display:flex; align-items:center; justify-content:space-between; gap:4px; min-height:15px; }
  .num { font-size:0.72rem; line-height:1; color:#F2F0E8; font-family:"DM Sans",sans-serif; font-weight:600; } .count { display:none; padding:0 4px; border-radius:1px; background:#001030; border:1px solid rgba(80,176,176,0.22); font-size:9px; line-height:14px; color:#819EAA; }
  .chips { display:flex; flex-direction:column; gap:1px; min-width:0; overflow:hidden; }
  .ev { --dot:#5A7A88; display:flex; align-items:center; gap:5px; min-width:0; width:100%; padding:2px 4px; border:0; border-radius:1px; background:transparent; color:#B5C9CB; font:inherit; font-size:10.5px; font-weight:550; line-height:1.35; text-align:left; cursor:pointer; transition:background 140ms ease; }
  .ev:hover { background:rgba(80,176,176,0.12); } .ev.danger { --dot:#D97878; } .ev.warn { --dot:#D9B85B; } .ev.accent { --dot:#50B0B0; } .ev.opening .dot { background:transparent; box-shadow:inset 0 0 0 1.5px var(--dot); }
  .dot { width:5px; height:5px; flex:none; border-radius:1px; background:var(--dot); } .ct { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:"DM Sans",sans-serif; } .more { padding-left:9px; font-size:9.5px; color:#5A7A88; font-family:"JetBrains Mono",monospace; } .dots { display:none; }
  .legend { display:flex; align-items:center; gap:16px; flex-wrap:wrap; margin-top:8px; color:#5A7A88; font-size:10.5px; font-family:"DM Sans",sans-serif; }
  .lg { display:inline-flex; align-items:center; gap:5px; } .lg i { width:6px; height:6px; border-radius:1px; background:#5A7A88; } .lg.danger i { background:#D97878; } .lg.warn i { background:#D9B85B; } .lg.accent i { background:#50B0B0; } .lg.opening i { background:transparent; box-shadow:inset 0 0 0 1.5px #5A7A88; }
  @media (max-width:760px) {
    .wd { padding:6px 4px; text-align:center; font-size:9.5px; } .cell { height:56px; padding:4px 3px; align-items:center; } .top { width:100%; justify-content:center; gap:3px; } .chips { flex-direction:row; flex-wrap:wrap; justify-content:center; gap:2px; } .ev { width:auto; padding:2px; } .ct, .more { display:none; } .count { display:inline-block; } .legend { gap:12px; }
  }
  @media (max-width:560px) {
    .wd { padding:5px 2px; font-size:9px; letter-spacing:0.04em; } .cell { height:44px; gap:2px; padding:4px 2px 3px; } .num { font-size:11px; } .chips, .count { display:none; }
    .dots { display:flex; align-items:center; justify-content:center; gap:3px; min-height:4px; }
    .d { width:4px; height:4px; flex:none; border-radius:50%; background:#5A7A88; } .d.danger { background:#D97878; } .d.warn { background:#D9B85B; } .d.accent { background:#50B0B0; }
    .d.hollow { background:transparent; box-shadow:inset 0 0 0 1.5px #5A7A88; } .d.accent.hollow { box-shadow:inset 0 0 0 1.5px #50B0B0; } .d.warn.hollow { box-shadow:inset 0 0 0 1.5px #D9B85B; } .d.danger.hollow { box-shadow:inset 0 0 0 1.5px #D97878; } .legend { gap:8px; font-size:10px; }
  }
</style>