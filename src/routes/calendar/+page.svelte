<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { deadlinesStore, isOverdue, weekWindow } from "$lib/deadlines.svelte";
  import { shell } from "$lib/shell.svelte";
  import { theme } from "$lib/theme.svelte";
  import { siakad, needsLogin } from "$lib/siakad.svelte";
  import { notify } from "$lib/notify.svelte";
  import { byWeekday, meetingTime, parseMeetings, type ClassMeeting } from "$lib/schedule";
  import type { SiakadCourse, Deadline } from "$lib/api";
  import { readUi, uiWriter, oneOf } from "$lib/uiState";
  import { takeIntent } from "$lib/viewIntent";
  import { keys } from "$lib/memoryKeys";
  import {
    bucketByDay,
    dayKey,
    deadlineKey,
    doneKeys,
    groupCalendarEvents,
    isFinished,
    nextEventAfter,
    parseDayKey,
    pickMonthDay,
    recoverCompleted,
    toCalendarEvent,
    undatedAssignments,
    type CalendarEvent,
  } from "$lib/calendar";
  import { deadlineHref, openDeadline } from "$lib/deadlineLink";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import DeadlineItem from "$lib/components/DeadlineItem.svelte";
  import CalendarMonth from "$lib/components/CalendarMonth.svelte";
  import CalendarDayPanel from "$lib/components/CalendarDayPanel.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import Badge from "$lib/components/Badge.svelte";

  let error = $state("");
  const filterGuard = oneOf("upcoming", "week", "overdue", "done", "all");
  const viewGuard = oneOf("month", "agenda");
  // A dashboard statistic arrives with the slice it counted already selected.
  // The intent is taken once here, before the remembered values, and then the
  // usual `persistFilter` / `persistView` effects own the choice.
  const intent = takeIntent("calendar") ?? {};
  let filter = $state<"upcoming" | "week" | "overdue" | "done" | "all">(
    intent.filter ?? readUi(keys.calendarFilter, "upcoming", filterGuard)
  );
  let view = $state<"month" | "agenda">(
    intent.view ?? readUi(keys.calendarView, "month", viewGuard)
  );
  let tick = $state(Date.now());

  /* ---------------------------------------------------- class schedule */

  let classes = $state<SiakadCourse[]>([]);

  /**
   * A course can meet more than once a week; SIAKAD records that as repeated
   * `day, time, room` lines, so each line becomes its own slot here.
   */
  const week = $derived.by(() => {
    const all: ClassMeeting[] = [];
    const courseOf = new Map<ClassMeeting, SiakadCourse>();
    for (const c of classes) {
      const lines = c.meetings.length > 0 ? c.meetings : [c.schedule];
      for (const m of parseMeetings(lines)) {
        all.push(m);
        courseOf.set(m, c);
      }
    }
    return byWeekday(all).map((group) => ({
      day: group.day,
      items: group.items.map((m) => {
        const course = courseOf.get(m);
        return {
          meeting: m,
          title: course?.title ?? "",
          lecturer: course?.lecturer ?? "",
          // SIAKAD's own order — the chips are code/class/credits in whatever
          // arrangement the curriculum prints, so they are passed through.
          meta: course?.meta ?? [],
        };
      }),
    }));
  });

  const boot = new Date();
  let year = $state(boot.getFullYear());
  let month = $state(boot.getMonth());
  let selectedKey = $state(dayKey(boot.getTime()));

  // Remember the chosen view across page switches and launches. A value that
  // matches the default is removed instead of written, so opening Calendar
  // once does not create localStorage keys.
  const persistFilter = uiWriter<"upcoming" | "week" | "overdue" | "done" | "all">(keys.calendarFilter, "upcoming");
  const persistView = uiWriter<"month" | "agenda">(keys.calendarView, "month");
  $effect(() => persistFilter(filter));
  $effect(() => persistView(view));

  const showPast = $derived(theme.settings.showPastDeadlines);
  const todayKey = $derived(dayKey(tick));
  const today = $derived(new Date(tick));

  /** Local "done" marks, keyed the same way Rust keys the reminder state. */
  const doneSet = $derived(doneKeys(notify.done));

  /** Action-feed rows, with the local done flag attached. */
  const feedEvents = $derived(
    deadlinesStore.list.map((d) => {
      const key = deadlineKey(d);
      return toCalendarEvent(d, tick, { done: key ? doneSet.has(key) : false });
    })
  );

  /**
   * Assignments Moodle dropped from the action feed because they are complete.
   * Without this the calendar only ever shows work that still needs doing.
   */
  const recovered = $derived(
    recoverCompleted(deadlinesStore.calendarEvents, feedEvents, tick, {
      // `tick` is milliseconds, so the day length must be too.
      from: tick - (showPast ? 3 * 365 : 45) * 86_400_000,
      to: tick + 180 * 86_400_000,
    })
  );

  /** Assignments with no due date at all; they cannot sit on a dated grid. */
  const undated = $derived(undatedAssignments(deadlinesStore.assignments, tick));
  const undatedVisible = $derived(
    filter === "done"
      ? undated.filter((d) => doneSet.has(deadlineKey(d) ?? ""))
      : undated
  );

  const allEvents = $derived([...feedEvents, ...recovered]);

  const events = $derived(
    filter === "week"
      ? allEvents.filter((e) => e.ts >= tick && e.ts < weekWindow(tick).to)
      : allEvents.filter((e) => {
          if (filter === "upcoming") return e.ts >= tick;
          if (filter === "overdue") return e.overdue && !isFinished(e);
          if (filter === "done") return isFinished(e);
          return true;
        })
  );

  /**
   * The month being shown can be empty for two very different reasons: nothing
   * happened in it, or the active filter removed everything. Only the second
   * deserves an explanation, plus the one-click switch that fixes it.
   */
  const monthPrefix = $derived(`${year}-${String(month + 1).padStart(2, "0")}`);
  const monthOf = (e: CalendarEvent) => e.key.startsWith(monthPrefix);
  const monthTotal = $derived(allEvents.filter(monthOf).length);
  const monthVisible = $derived(events.filter(monthOf).length);

  const byDay = $derived(bucketByDay(events));
  const selectedEvents = $derived(byDay.get(selectedKey) ?? []);
  const next = $derived(nextEventAfter(events.filter((e) => !isFinished(e)), selectedKey));
  const groups = $derived(groupCalendarEvents(events, tick));

  const monthName = $derived(
    new Date(year, month, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" })
  );
  const pastHidden = $derived(
    !showPast &&
      (year < today.getFullYear() || (year === today.getFullYear() && month < today.getMonth()))
  );

  /**
   * An empty month is worth explaining when the data exists but the filter removed
   * it: either this month has events the filter hides, or the whole window does.
   * `pastHidden` already owns the "turn on Show past" case.
   */
  const filteredEmpty = $derived(
    !pastHidden &&
      filter !== "all" &&
      monthVisible === 0 &&
      (monthTotal > 0 || (events.length === 0 && allEvents.length > 0)),
  );
  /**
   * These filters empty the whole agenda too, so the switch lives in its empty
   * state. "Done" is excluded because an empty Done list is an answer, not a
   * filter problem — it gets its own message.
   */
  const filterHidesAll = $derived(
    filter !== "all" && filter !== "done" && groups.length === 0 && allEvents.length > 0,
  );

  function filterLabel(value: typeof filter): string {
    switch (value) {
      case "week":
        return "This week";
      case "overdue":
        return "Overdue";
      case "done":
        return "Done";
      case "upcoming":
        return "Upcoming";
      default:
        return "All";
    }
  }

  /** History: past due for longer than the overdue window. */
  const pastCount = $derived(
    allEvents.filter((e) => e.ts < tick && !e.overdue && !isFinished(e)).length
  );
  /** Window-wide overdue count; only shown under "All", where it is the scope. */
  const windowOverdue = $derived(allEvents.filter((e) => e.overdue && !isFinished(e)).length);
  /** How many rows are finished, so the Done chip can carry a count. */
  const doneCount = $derived(allEvents.filter(isFinished).length);

  async function load(force = false) {
    error = "";
    const classesTask = loadClasses(force);
    // Both extras are best-effort and must not hold the calendar hostage: the
    // action feed renders first, completed rows and undated tasks follow.
    void deadlinesStore.loadCalendarEvents(force, showPast);
    void deadlinesStore.loadAssignments(force);
    try {
      await deadlinesStore.load(force, showPast);
    } catch (e) {
      error = String(e);
    }
    await classesTask;
  }

  /**
   * Ticks a deadline off, or back on. The key matches what the reminder
   * scheduler stores, so this also cancels the pending alarms for that item.
   */
  async function toggleDone(deadline: Deadline, done: boolean) {
    const key = deadlineKey(deadline);
    if (!key) return;
    try {
      await notify.markDone(key, done);
    } catch (e) {
      error = String(e);
    }
  }

  /**
   * The weekly schedule is extra context, not the point of this page: when
   * SIAKAD is not connected or the hour ran out, the panel simply disappears.
   */
  async function loadClasses(force = false) {
    await siakad.refresh();
    if (!siakad.loggedIn) {
      // Signed out is not the same as empty: the parsed week survives the hour
      // on disk. `coursesCached` only peeks, so nothing can reject and flip the
      // shared sync indicator.
      classes = await siakad.coursesCached();
      return;
    }
    try {
      classes = await siakad.courses(force);
    } catch (e) {
      classes = [];
      if (needsLogin(e)) siakad.expire();
    }
  }

  async function togglePast() {
    await theme.update({ showPastDeadlines: !showPast });
    // The window changed, so refetch with the new range.
    await load(true);
  }

  /**
   * The day panel is a bottom sheet below 560px and starts shut there. Every
   * deliberate pick bumps this counter, so tapping the day already shown
   * reopens it instead of being a no-op.
   */
  let reveal = $state(0);

  function selectKey(key: string) {
    selectedKey = key;
    reveal += 1;
    const d = new Date(parseDayKey(key));
    if (d.getFullYear() !== year || d.getMonth() !== month) {
      year = d.getFullYear();
      month = d.getMonth();
    }
  }

  function shiftMonth(delta: number) {
    const d = new Date(year, month + delta, 1);
    year = d.getFullYear();
    month = d.getMonth();
    selectedKey = pickMonthDay(year, month, byDay, tick);
  }

  function goToday() {
    const d = new Date(tick);
    year = d.getFullYear();
    month = d.getMonth();
    selectedKey = dayKey(tick);
    // "Today" is a pick too, so the phone sheet opens on it.
    reveal += 1;
  }

  function jumpToNext() {
    if (next) selectKey(next.key);
  }

  function openEvent(event: CalendarEvent) {
    const href = deadlineHref(event.deadline);
    if (href) void goto(href);
    else openDeadline(event.deadline);
  }

  // Switching to "Overdue" should land on something overdue instead of an
  // empty today. Only runs when the filter actually changes.
  let lastFilter: typeof filter | undefined;
  $effect(() => {
    const current = filter;
    if (!deadlinesStore.loadedOnce) return;
    if (current === lastFilter) return;
    lastFilter = current;
    if (current !== "overdue") return;
    if ((byDay.get(selectedKey)?.length ?? 0) > 0) return;
    const latest = events.filter((e) => e.overdue).sort((a, b) => b.ts - a.ts)[0];
    if (latest) selectKey(latest.key);
  });

  onMount(() => {
    shell.setTitle("Calendar");
    shell.register(() => load(true));
    load();
    const t = setInterval(() => (tick = Date.now()), 30_000);
    return () => {
      clearInterval(t);
      shell.unregister();
    };
  });
</script>

<div class="page">
  <div class="page-head">
    <div>
      <p class="eyebrow">Seasonal calendar</p>
      <h1>Calendar</h1>
      <p class="sub">
        {events.length} {events.length === 1 ? "event" : "events"}
        {#if filter === "all" && doneCount > 0}
          · <span class="dn">{doneCount} done</span>
        {/if}
        {#if windowOverdue > 0 && filter === "all"}
          · <span class="od">{windowOverdue} overdue</span>
        {/if}
      </p>
    </div>

    <button
      class="past-toggle"
      class:on={showPast}
      role="switch"
      aria-checked={showPast}
      onclick={togglePast}
      title="Fetch and show deadlines from past semesters"
    >
      <span class="knob"></span>
      <span class="pt-label"><Icon name="clock" size={14} /> Show past</span>
      {#if showPast && pastCount > 0}<span class="pt-count mono">{pastCount}</span>{/if}
    </button>
  </div>

  {#if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {/if}

  <!-- --------------------------------------------------- class schedule -->
  {#if week.length > 0}
    <h2 class="section-title">
      <Icon name="book" size={16} /> Class schedule
      <Badge tone="muted">SIAKAD</Badge>
    </h2>
    <div class="week">
      {#each week as day (day.day)}
        <div class="wday alm-plate alm-plate--quiet">
          <p class="wd-name mono">{day.day}</p>
          <ul class="wlist">
            {#each day.items as item (item.title + item.meeting.raw)}
              <li class="witem">
                <span class="wt mono">{meetingTime(item.meeting)}</span>
                <span class="wn truncate">{item.title}</span>
                {#if item.meeting.room}
                  <span class="wr truncate">{item.meeting.room}</span>
                {/if}
                {#if item.lecturer || item.meta.length > 0}
                  <span class="wmeta">
                    {#if item.lecturer}
                      <span class="wl truncate">{item.lecturer}</span>
                    {/if}
                    {#if item.meta.length > 0}
                      <span class="wtags">
                        {#each item.meta as tag}<span class="wtag mono">{tag}</span>{/each}
                      </span>
                    {/if}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        </div>
      {/each}
    </div>
  {/if}

  <div class="toolbar">
    <div class="chips">
      {#each [["upcoming", "Upcoming"], ["week", "This week"], ["overdue", "Overdue"], ["done", "Done"], ["all", "All"]] as [val, label] (val)}
        <button
          class="chip"
          class:on={filter === val}
          onclick={() => (filter = val as typeof filter)}
        >
          {label}
          {#if val === "done" && doneCount > 0}
            <span class="chip-count mono">{doneCount}</span>
          {/if}
        </button>
      {/each}
    </div>

    <div class="seg" role="group" aria-label="Calendar view">
      <button class:on={view === "month"} aria-pressed={view === "month"} onclick={() => (view = "month")}>
        Month
      </button>
      <button class:on={view === "agenda"} aria-pressed={view === "agenda"} onclick={() => (view = "agenda")}>
        Agenda
      </button>
    </div>
  </div>

  {#if deadlinesStore.loading && !deadlinesStore.loadedOnce}
    {#if view === "month"}
      <div class="calwrap">
        <div class="grid-skel">
          {#each Array(42) as _, i (i)}<Skeleton block height={64} />{/each}
        </div>
        <div class="side-skel"><Skeleton lines={5} /></div>
      </div>
    {:else}
      <div class="dls">
        {#each [1, 2, 3, 4, 5] as i (i)}<Skeleton block height={56} />{/each}
      </div>
    {/if}
  {:else if allEvents.length === 0}
    <EmptyState
      icon="calendar"
      title="No events"
      message={showPast
        ? "No deadlines in this view."
        : "No upcoming deadlines. Turn on \"Show past\" to see earlier semesters."}
    >
      {#snippet action()}
        {#if !showPast}
          <button class="past-link" onclick={togglePast}>Show past deadlines</button>
        {/if}
      {/snippet}
    </EmptyState>
  {:else if view === "month"}
    <div class="monthbar">
      <div class="nav">
        <button class="iconbtn" onclick={() => shiftMonth(-1)} aria-label="Previous month">
          <Icon name="arrow-left" size={15} />
        </button>
        <h2 class="mname" aria-live="polite">{monthName}</h2>
        <button class="iconbtn" onclick={() => shiftMonth(1)} aria-label="Next month">
          <Icon name="arrow-right" size={15} />
        </button>
      </div>
      <button class="todaybtn" onclick={goToday}>Today</button>
    </div>

    {#if pastHidden}
      <div class="hint">
        <Icon name="clock" size={14} />
        <span>Past deadlines are hidden in this month.</span>
        <button onclick={togglePast}>Show past</button>
      </div>
    {:else if filteredEmpty}
      <div class="hint">
        <Icon name="clock" size={14} />
        <span>
          {#if monthTotal > 0}
            {monthTotal} {monthTotal === 1 ? "event falls" : "events fall"} in {monthName}, but the
            {filterLabel(filter)} filter hides {monthTotal === 1 ? "it" : "them"}.
          {:else}
            The {filterLabel(filter)} filter hides every loaded event, so no month has anything to show.
          {/if}
        </span>
        <button onclick={() => (filter = "all")}>Show all events</button>
      </div>
    {/if}

    {#if undatedVisible.length > 0}
      <div class="hint">
        <Icon name="clock" size={14} />
        <span>
          {undatedVisible.length} assignment{undatedVisible.length === 1 ? "" : "s"} have no due date,
          so they cannot be placed on a day.
        </span>
        <button onclick={() => (view = "agenda")}>Show in Agenda</button>
      </div>
    {/if}

    <div class="calwrap">
      <div class="cal-main">
        <CalendarMonth
          {year}
          {month}
          eventsByDay={byDay}
          {selectedKey}
          {todayKey}
          now={tick}
          onselect={selectKey}
          onopen={openEvent}
        />
      </div>

      <CalendarDayPanel
        dateKey={selectedKey}
        events={selectedEvents}
        now={tick}
        nextEvent={next}
        onjump={jumpToNext}
        ontoggle={toggleDone}
        {reveal}
      />
    </div>
  {:else if groups.length === 0 && undatedVisible.length === 0}
    {#if filterHidesAll}
      <EmptyState
        icon="calendar"
        title="Nothing in this filter"
        message={`The ${filterLabel(filter)} filter hides every event in this window. The events themselves are loaded.`}
      >
        {#snippet action()}
          <button class="past-link" onclick={() => (filter = "all")}>Show all events</button>
        {/snippet}
      </EmptyState>
    {:else}
      <EmptyState
        icon="calendar"
        title={filter === "overdue" ? "Nothing overdue" : filter === "done" ? "Nothing done yet" : "No events"}
        message={filter === "overdue"
          ? "You're all caught up — nothing past due."
          : filter === "done"
            ? "Handed-in and ticked-off assignments will collect here."
            : filter === "week"
              ? "Nothing due in the next 7 days. The rest of the term is shown under All."
              : showPast
                ? "No deadlines in this view."
                : "No upcoming deadlines. Turn on \"Show past\" to see earlier semesters."}
      />
    {/if}
  {:else}
    <div class="groups">
      {#each groups as g (g.key)}
        <section>
          <div class="gh">
            <span class="gl">{g.label}</span>
            <span class="gc mono">{g.events.length}</span>
          </div>
          <div class="dls">
            {#each g.events as e (e.deadline.id)}
              <DeadlineItem
                deadline={e.deadline}
                tone={g.tone}
                now={tick}
                done={e.done}
                completed={e.completed}
                canToggle
                ontoggle={(done) => toggleDone(e.deadline, done)}
              />
            {/each}
          </div>
        </section>
      {/each}

      {#if undatedVisible.length > 0}
        <section>
          <div class="gh">
            <span class="gl">No due date</span>
            <span class="gc mono">{undatedVisible.length}</span>
          </div>
          <div class="dls">
            {#each undatedVisible as d (d.id)}
              <DeadlineItem
                deadline={d}
                tone="neutral"
                now={tick}
                done={doneSet.has(deadlineKey(d) ?? "")}
                canToggle
                ontoggle={(done) => toggleDone(d, done)}
              />
            {/each}
          </div>
        </section>
      {/if}
    </div>
  {/if}
</div>

<style>
  .od { color:#D97878; } .dn { color:#50B0B0; }
  .chip-count { margin-left:5px; font-size:9.5px; padding:0 5px; border-radius:1px; background:rgba(80,176,176,0.14); border:1px solid rgba(80,176,176,.16); }
  .week { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px,1fr)); gap:10px; margin-bottom:20px; }
  .wday { min-width:0; padding:14px 16px 12px; }
  .wday::after { opacity:0.24; }
  .wd-name { display:flex; align-items:center; gap:7px; margin:0 0 9px; padding-bottom:7px; border-bottom:1px solid rgba(80,176,176,0.16); font-family:"DM Sans",sans-serif; font-size:0.66rem; font-weight:600; text-transform:uppercase; letter-spacing:0.18em; color:#50B0B0; }
  .wd-name::before { content:""; width:7px; height:7px; background:currentColor; clip-path:polygon(50% 0,59% 41%,100% 50%,59% 59%,50% 100%,41% 59%,0 50%,41% 41%); flex:none; }
  .wlist { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:7px; }
  .witem { display:flex; flex-direction:column; gap:1px; min-width:0; }
  .wt { font-family:"JetBrains Mono",monospace; font-size:0.68rem; color:#007A9A; }
  .wn { font-family:"Cormorant Garamond",serif; font-size:0.92rem; color:#F2F0E8; font-weight:500; }
  .wr { font-size:0.72rem; color:#5A7A88; font-family:"DM Sans",sans-serif; }
  .wmeta { display:flex; align-items:baseline; flex-wrap:wrap; gap:4px; margin-top:2px; min-width:0; font-size:0.72rem; color:#819EAA; }
  .wl { min-width:0; } .wtags { display:inline-flex; flex-wrap:wrap; gap:3px; }
  .wtag { padding:0 4px; border:1px solid rgba(80,176,176,0.24); border-radius:1px; font-size:9.5px; line-height:1.55; color:#819EAA; font-family:"JetBrains Mono",monospace; background:#001030; box-shadow:inset 0 0 0 1px rgba(128,192,176,.04); }
  .past-toggle { display:inline-flex; align-items:center; gap:9px; padding:7px 12px 7px 9px; border-radius:1px; border:1px solid rgba(80,176,176,0.28); background:#001030; color:#819EAA; font:inherit; font-size:0.68rem; font-weight:600; letter-spacing:0.07em; text-transform:uppercase; cursor:pointer; transition:border-color 140ms ease, color 140ms ease, background 140ms ease; font-family:"DM Sans",sans-serif; }
  .past-toggle:hover { border-color:#007A9A; color:#F2F0E8; } .past-toggle.on { border-color:#007A9A; color:#50B0B0; background:rgba(0,122,154,0.14); box-shadow:inset 0 0 0 1px rgba(80,176,176,.08); }
  .knob { width:12px; height:12px; border-radius:1px; border:2px solid currentColor; flex:none; transition:background 140ms ease; } .past-toggle.on .knob { background:#007A9A; border-color:#50B0B0; }
  .pt-label { display:inline-flex; align-items:center; gap:5px; } .pt-count { font-size:9.5px; padding:1px 6px; border-radius:1px; background:rgba(0,122,154,0.22); border:1px solid rgba(80,176,176,.18); font-family:"JetBrains Mono",monospace; }
  .toolbar { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:14px; }
  .chips { display:flex; gap:6px; flex-wrap:wrap; }
  .chip { padding:8px 12px; border-radius:1px; border:1px solid rgba(80,176,176,0.24); background:#001030; color:#819EAA; font:inherit; font-size:0.68rem; font-weight:600; letter-spacing:0.09em; text-transform:uppercase; cursor:pointer; transition:border-color 140ms ease, color 140ms ease, background 140ms ease; font-family:"DM Sans",sans-serif; }
  .chip:hover { border-color:#0098C0; color:#F2F0E8; } .chip.on { border-color:#007A9A; background:rgba(0,122,154,0.18); color:#50B0B0; box-shadow:inset 0 0 0 1px rgba(80,176,176,.08); } .chip.on::before { content:"✦"; margin-right:5px; color:#80C0B0; font-size:.6rem; vertical-align:1px; }
  .seg { display:inline-flex; padding:2px; gap:2px; border:1px solid rgba(80,176,176,0.28); border-radius:2px; background:#001030; }
  .seg button { padding:5px 11px; border:0; border-radius:1px; background:transparent; color:#819EAA; font:inherit; font-size:0.66rem; font-weight:600; letter-spacing:0.07em; text-transform:uppercase; cursor:pointer; transition:background 140ms ease, color 140ms ease; font-family:"DM Sans",sans-serif; } .seg button:hover { color:#F2F0E8; } .seg button.on { background:#001E50; border:1px solid rgba(80,176,176,0.22); color:#F2F0E8; }
  .monthbar { display:flex; align-items:center; justify-content:space-between; gap:12px; margin-bottom:12px; }
  .nav { display:flex; align-items:center; gap:6px; min-width:0; }
  .iconbtn { display:grid; place-items:center; width:28px; height:28px; border:1px solid rgba(80,176,176,0.28); border-radius:1px; background:#001030; color:#819EAA; cursor:pointer; transition:border-color 140ms ease, color 140ms ease; }
  .iconbtn:hover { border-color:#007A9A; color:#F2F0E8; }
  .mname { margin-left:8px; font-family:"Cormorant Garamond",serif; font-size:1.25rem; font-weight:500; letter-spacing:-0.01em; white-space:nowrap; color:#F2F0E8; }
  .todaybtn { padding:5px 11px; border:1px solid rgba(80,176,176,0.28); border-radius:1px; background:#001030; color:#819EAA; font:inherit; font-size:0.66rem; font-weight:600; letter-spacing:0.07em; text-transform:uppercase; cursor:pointer; transition:border-color 140ms ease, color 140ms ease; font-family:"DM Sans",sans-serif; }
  .todaybtn:hover { border-color:#007A9A; color:#F2F0E8; }
  .hint { display:flex; align-items:center; gap:8px; margin-bottom:12px; padding:10px 14px; border:1px dashed rgba(80,176,176,0.28); border-radius:1px; background:rgba(0,30,80,0.55); color:#B5C9CB; font-size:0.82rem; font-family:"DM Sans",sans-serif; }
  .hint button { margin-left:auto; padding:3px 10px; border:1px solid rgba(80,176,176,0.28); border-radius:1px; background:#001030; color:#50B0B0; font:inherit; font-size:0.75rem; font-weight:600; cursor:pointer; } .hint button:hover { border-color:#007A9A; }
  .calwrap { display:grid; grid-template-columns:minmax(0,1fr) 312px; align-items:start; gap:20px; }
  .cal-main { min-width:0; } .grid-skel { display:grid; grid-template-columns:repeat(7, minmax(0,1fr)); gap:2px; } .side-skel { padding-top:8px; }
  .past-link { padding:6px 12px; border:1px solid rgba(128,192,176,0.30); border-radius:1px; background:#001030; color:#50B0B0; font:inherit; font-size:0.68rem; font-weight:600; letter-spacing:0.07em; text-transform:uppercase; cursor:pointer; }
  .past-link:hover { border-color:#007A9A; }
  .groups { display:flex; flex-direction:column; gap:20px; } .gh { display:flex; align-items:center; gap:8px; margin-bottom:8px; }
  .gl { font-family:"DM Sans",sans-serif; font-size:0.68rem; font-weight:600; text-transform:uppercase; letter-spacing:0.18em; color:#50B0B0; }
  .gc { font-size:11px; color:#5A7A88; font-family:"JetBrains Mono",monospace; } .dls { display:flex; flex-direction:column; gap:8px; }
  @media (max-width:1080px) { .calwrap { grid-template-columns:minmax(0,1fr) 280px; gap:16px; } }
  @media (max-width:980px) { .calwrap { grid-template-columns:minmax(0,1fr); } }
  @media (max-width:620px) { .mname { font-size:1.1rem; } .toolbar { align-items:flex-start; } .wtags { display:none; } }
  @media (max-width:560px) {
    .toolbar { flex-direction:column; align-items:stretch; gap:8px; margin-bottom:8px; }
    .chips { flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; padding-bottom:2px; } .chips::-webkit-scrollbar { display:none; } .chip { flex:none; padding:7px 12px; } .seg { align-self:flex-start; }
    .monthbar { gap:8px; margin-bottom:8px; } .nav { gap:4px; flex:1; } .iconbtn { width:26px; height:26px; flex:none; }
    .mname { margin-left:2px; font-size:0.95rem; min-width:0; overflow:hidden; text-overflow:ellipsis; } .todaybtn { flex:none; }
    .hint { align-items:flex-start; flex-wrap:wrap; font-size:0.82rem; } .hint button { margin-left:0; }
  }
</style>