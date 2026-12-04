<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { coursesStore } from "$lib/courses.svelte";
  import { deadlinesStore, groupDeadlines, nextDeadline, countOverdue, countDueThisWeek, countdown } from "$lib/deadlines.svelte";
  import { profileStore } from "$lib/profile.svelte";
  import { shell } from "$lib/shell.svelte";
  import { theme } from "$lib/theme.svelte";
  import { siakad, needsLogin } from "$lib/siakad.svelte";
  import {
    api,
    cached,
    TTL,
    type RecentItem,
    type SiakadEdom,
    type SiakadFee,
    type SiakadKrs,
    type SiakadKrsCourse,
  } from "$lib/api";
  import { fmtDate, fmtTime, parseCourse, termSortValue } from "$lib/format";
  import { setIntent } from "$lib/viewIntent";

  import Skeleton from "$lib/components/Skeleton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import DeadlineItem from "$lib/components/DeadlineItem.svelte";
  import ProgressBar from "$lib/components/ProgressBar.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import RecentItems from "$lib/components/RecentItems.svelte";
  import Ornament from "$lib/components/Ornament.svelte";
  import AlmanacScene from "$lib/components/AlmanacScene.svelte";

  let error = $state("");
  let tick = $state(Date.now());
  let recent = $state<RecentItem[]>([]);
  let recentLoading = $state(true);

  /* ------------------------------------------------------------- siakad */

  let krs = $state<SiakadKrs | null>(null);
  let fees = $state<SiakadFee[]>([]);
  let edom = $state<SiakadEdom | null>(null);

  const groups = $derived(groupDeadlines(deadlinesStore.list, tick));
  /** What the dashboard actually renders; the rest is reachable from Calendar. */
  const DASH_GROUPS = 3;
  const DASH_ITEMS = 4;
  const visibleGroups = $derived(groups.slice(0, DASH_GROUPS));
  const hiddenGroups = $derived(groups.slice(DASH_GROUPS));
  /** Deadlines that exist but are not rendered here at all. */
  const hiddenCount = $derived(hiddenGroups.reduce((n, g) => n + g.items.length, 0));
  const next = $derived(nextDeadline(deadlinesStore.list, tick));
  const overdue = $derived(countOverdue(deadlinesStore.list, tick));
  const upcomingWeek = $derived(countDueThisWeek(deadlinesStore.list, tick));
  const avgProgress = $derived(
    (() => {
      const withP = coursesStore.list.filter((c) => c.hasprogress && typeof c.progress === "number");
      if (withP.length === 0) return 0;
      return Math.round(withP.reduce((s, c) => s + (c.progress ?? 0), 0) / withP.length);
    })()
  );

  const unpaid = $derived(fees.filter((f) => f.remaining > 0));
  const unpaidTotal = $derived(unpaid.reduce((s, f) => s + f.remaining, 0));

  /** The dashboard lists the plan; a long term is a table, not a strip. */
  const BILL_ROWS = 5;
  const shownFees = $derived(fees.slice(0, BILL_ROWS));
  const hiddenFees = $derived(Math.max(0, fees.length - BILL_ROWS));

  /**
   * SIAKAD prints the academic period as one row of the KRS status table; only
   * that row belongs above the course list, the rest are totals and limits.
   */
  const termRow = $derived(
    (krs?.status ?? []).find((s) => /tahun/i.test(s.label)) ?? null
  );

  /**
   * The shorthand the KRS table itself prints. Empty cells are dropped instead
   * of leaving a dangling separator, because the portal omits some of them per
   * curriculum.
   */
  function courseMeta(c: SiakadKrsCourse): string {
    return [c.code, c.class, c.sks > 0 ? `${c.sks} SKS` : "", c.lecturer]
      .filter((part) => part && part.trim().length > 0)
      .join(" · ");
  }

  /**
   * Each statistic opens the page slice it counts, so the number is not a dead
   * end. Calendar and Courses are told which view to land on through
   * `lib/viewIntent.ts` (an in-memory one-shot), not a query string: the layout
   * stores every URL, so a param would keep re-applying the filter on later
   * visits to the same history entry.
   */
  function openCalendar(filter: "week" | "overdue") {
    setIntent("calendar", { filter, view: "agenda" });
    void goto("/calendar");
  }

  function openCourses(sort?: "progress") {
    if (sort) setIntent("courses", { sort });
    void goto("/courses");
  }

  type BadgeTone = "neutral" | "accent" | "success" | "warn" | "danger" | "info" | "muted";
  const TONES: Record<string, BadgeTone> = {
    success: "success",
    warning: "warn",
    danger: "danger",
    info: "info",
  };
  const krsTone = $derived(TONES[krs?.approvalTone ?? ""] ?? "neutral");
  const edomTone = $derived(edomToneOf(edom));
  const edomLabel = $derived(
    edom?.state === "pending" ? "Pending" : edom?.state === "done" ? "Done" : "Unknown"
  );

  function edomToneOf(e: SiakadEdom | null): BadgeTone {
    if (e?.state === "pending") return "warn";
    if (e?.state === "done") return "success";
    return "muted";
  }

  const rupiah = (n: number) => `Rp ${n.toLocaleString("id-ID")}`;

  async function load(force = false) {
    error = "";
    try {
      await Promise.all([
        coursesStore.load(force),
        deadlinesStore.load(force, theme.settings.showPastDeadlines),
        loadRecent(force),
        loadSiakad(force),
      ]);
    } catch (e) {
      error = String(e);
    }
  }

  /**
   * SIAKAD is a second source and entirely optional here: not connected, or an
   * expired hour, means the strip stays hidden rather than the dashboard
   * failing. Each of the three reads is independent for the same reason.
   */
  async function loadSiakad(force = false) {
    await siakad.refresh();
    // Signed out is not the same as empty: the parsed pages survive the hour on
    // disk, so the strip keeps showing the last term instead of vanishing. These
    // reads never hit the portal (`*Cached` peeks only), so nothing can reject.
    if (!siakad.loggedIn) {
      const [k, f, e] = await Promise.all([
        siakad.krsCached(),
        siakad.feesCached(),
        siakad.edomCached(),
      ]);
      krs = k;
      fees = f ?? [];
      edom = e;
      return;
    }
    const [k, f, e] = await Promise.allSettled([
      siakad.krs(force),
      siakad.fees(force),
      siakad.edom(force),
    ]);
    // A rejected cookie shows up here, not in `refresh()`: Rust's status is
    // timer-based, so it can still claim a session the portal already dropped.
    // One `needs_login` is enough to hide the strip and offer a sign-in again.
    if ([k, f, e].some((r) => r.status === "rejected" && needsLogin(r.reason))) {
      siakad.expire();
    }
    krs = k.status === "fulfilled" ? k.value : null;
    fees = f.status === "fulfilled" ? f.value : [];
    edom = e.status === "fulfilled" ? e.value : null;
  }

  /** Recently visited activities. Purely a convenience, so failures stay quiet. */
  async function loadRecent(force = false) {
    recentLoading = true;
    try {
      recent = await cached<RecentItem[]>({
        key: "recent-items",
        ttl: TTL.recent,
        force,
        fetcher: () => api.recentItems(),
        onUpdate: (d) => (recent = d),
      });
    } catch {
      /* leave the strip hidden rather than erroring the whole dashboard */
    } finally {
      recentLoading = false;
    }
  }

  onMount(() => {
    shell.setTitle("Dashboard");
    shell.register(() => load(true));
    load();

    // Keeps the countdowns live without re-fetching.
    const t = setInterval(() => (tick = Date.now()), 30_000);
    return () => {
      clearInterval(t);
      shell.unregister();
    };
  });

  // The store repairs a placeholder name, so an empty string here means the site
  // gave us nothing usable at all; the greeting then stays neutral.
  const firstName = $derived(profileStore.data?.fullname?.trim().split(/\s+/)[0] || "there");
  const loadingFirst = $derived(
    (!coursesStore.loadedOnce || !deadlinesStore.loadedOnce) && (coursesStore.loading || deadlinesStore.loading)
  );

  /**
   * The most recent term that actually has progress, so the dashboard leads
   * with the current semester instead of stale ones.
   */
  const activeCourses = $derived.by(() => {
    const rows = coursesStore.list.map((course) => ({ course, parsed: parseCourse(course.fullname) }));
    const withTerm = rows.filter((r) => r.parsed.year !== null);
    if (withTerm.length === 0) return rows.slice(0, 6).map((r) => r.course);

    const newest = withTerm.reduce(
      (best, r) => (termSortValue(r.parsed) > termSortValue(best.parsed) ? r : best),
      withTerm[0]
    );
    const sameTerm = withTerm.filter((r) => r.parsed.termKey === newest.parsed.termKey);
    // If the newest term has nothing in progress, fall back to anything active.
    const active = sameTerm.filter((r) => (r.course.progress ?? 0) > 0);
    const chosen = active.length > 0 ? active : sameTerm;
    return chosen.map((r) => r.course);
  });

  const activeTermLabel = $derived.by(() => {
    const rows = coursesStore.list.map((c) => parseCourse(c.fullname)).filter((p) => p.year !== null);
    if (rows.length === 0) return "";
    return rows.reduce((best, p) => (termSortValue(p) > termSortValue(best) ? p : best), rows[0]).termLabel;
  });
</script>

<div class="page">
  {#if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {/if}

  <!-- ---------------------------------------------------------- hero -->
  <section class="hero">
    <div class="hero-art">
      <AlmanacScene />
    </div>

    <div class="hero-content">
      <div class="hello">
        <p class="eyebrow">{fmtDate(Math.floor(tick / 1000))} <span aria-hidden="true">✦</span> Seasonal studies</p>
        <h1>The learning<br /><em>almanac.</em></h1>
        <p class="greeting">Good day, {firstName}.</p>
        <p class="sub">
          {#if overdue > 0}
            You have <strong class="danger-t">{overdue}</strong> overdue and <strong>{upcomingWeek}</strong> due this week.
          {:else if upcomingWeek > 0}
            <strong>{upcomingWeek}</strong> {upcomingWeek === 1 ? "task" : "tasks"} due in the next 7 days. You're on track.
          {:else}
            Nothing due this week. Enjoy the calm.
          {/if}
        </p>
        <div class="hero-signature" aria-hidden="true">
          <span></span><Ornament variant="star4" size={12} /><span></span>
        </div>
      </div>

      <div class="next-card" class:calm={!next}>
        <div class="nc-ornament" aria-hidden="true"><Ornament variant="moon" size={38} /></div>
        <p class="nc-label">Next under the moon</p>
        {#if next}
          <p class="nc-name">{next.name.replace(/\s+is due$/i, "")}</p>
          <div class="nc-meta">
            <span>{fmtDate(next.timesort)} · {fmtTime(next.timesort)}</span>
            {#if next.course?.fullname}
              <span class="nc-course truncate">{next.course.fullname}</span>
            {/if}
          </div>
          <div class="nc-foot">
            <Badge tone="accent"><Icon name="clock" size={12} /> {countdown(next.timesort, tick)}</Badge>
          </div>
        {:else}
          <p class="nc-empty">No upcoming deadlines</p>
          <p class="nc-sub">You're all caught up.</p>
        {/if}
      </div>
    </div>
  </section>

  <!-- --------------------------------------------------------- stats -->
  <section class="stats">
    <button class="stat" onclick={() => openCourses()} title="Open all courses">
      <span class="si seafoam"><Icon name="courses" size={16} variant="seafoam" /></span>
      <div>
        <p class="sv mono">{coursesStore.list.length}</p>
        <p class="sl">Courses</p>
      </div>
      <span class="sg"><Icon name="chevron-right" size={13} /></span>
    </button>
    <button class="stat" onclick={() => openCalendar("week")} title="Open deadlines due in the next 7 days">
      <span class="si seafoam"><Icon name="calendar" size={16} variant="seafoam" /></span>
      <div>
        <p class="sv mono">{upcomingWeek}</p>
        <p class="sl">Due this week</p>
      </div>
      <span class="sg"><Icon name="chevron-right" size={13} /></span>
    </button>
    <button class="stat" onclick={() => openCalendar("overdue")} title="Open overdue deadlines">
      <span class="si seafoam"><Icon name="alert" size={16} variant="seafoam" /></span>
      <div>
        <p class="sv mono">{overdue}</p>
        <p class="sl">Overdue</p>
      </div>
      <span class="sg"><Icon name="chevron-right" size={13} /></span>
    </button>
    <button class="stat" onclick={() => openCourses("progress")} title="Open courses sorted by progress">
      <span class="si accent"><Icon name="chart" size={16} variant="accent" /></span>
      <div>
        <p class="sv mono">{avgProgress}%</p>
        <p class="sl">Avg progress</p>
      </div>
      <span class="sg"><Icon name="chevron-right" size={13} /></span>
    </button>
  </section>

  <!-- ----------------------------------------------------------- siakad -->
  {#if krs || fees.length > 0 || edom}
    <h2 class="section-title">
      <Icon name="book" size={16} /> This term
      <Badge tone="muted">SIAKAD</Badge>
      {#if siakad.showingCached}
        <!-- The hour ran out; the strip is a disk read, so say so and point at
             the one place that can start a new session. -->
        <a class="cached-link" href="/settings">
          <Badge tone="muted">Cached · sign in to refresh</Badge>
        </a>
      {/if}
    </h2>
    <section class="sk-strip">
      {#if krs}
        <div class="sk sk-wide">
          <div class="sk-head">
            <p class="skl">Study plan</p>
            <div class="skrow">
              <Badge tone={krsTone}>{krs.approval || "Unknown"}</Badge>
              <span class="skm mono">{krs.totalSks} SKS</span>
            </div>
          </div>
          {#if termRow}
            <p class="skn">{termRow.label}: {termRow.value}</p>
          {/if}
          {#if krs.courses.length > 0}
            <div class="crow-wrap krs-rows">
              {#each krs.courses as c, i (i)}
                <div class="crow crow-krs">
                  <span class="crow-name">{c.title}</span>
                  <span class="crow-meta mono">{courseMeta(c)}</span>
                </div>
              {/each}
            </div>
          {:else}
            <p class="skn">No courses on this study plan</p>
          {/if}
        </div>
      {/if}

      <div class="sk sk-wide">
        <p class="skl">Bills</p>
        {#if unpaid.length > 0}
          <p class="skv mono">{rupiah(unpaidTotal)}</p>
          <p class="skn">
            {unpaid.length} unpaid {unpaid.length === 1 ? "bill" : "bills"}
          </p>
        {:else if fees.length > 0}
          <p class="skv">Settled</p>
          <p class="skn">All {fees.length} bills are paid</p>
        {:else}
          <p class="skv">—</p>
          <p class="skn">No bills listed</p>
        {/if}
        {#if fees.length > 0}
          <table class="bill-table">
            <thead>
              <tr>
                <th>Period</th>
                <th>Kind</th>
                <th class="num">Remaining</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {#each shownFees as f (f.no)}
                <tr>
                  <td class="mono">{f.period}</td>
                  <td class="bill-kind">{f.kind}</td>
                  <!-- Tone follows the amount owed, not SIAKAD's status word:
                       the portal prints several spellings for the same state. -->
                  <td
                    class="num mono"
                    class:rem-warn={f.remaining > 0}
                    class:rem-ok={f.remaining <= 0}
                  >
                    {rupiah(f.remaining)}
                  </td>
                  <td class="bill-status">{f.status}</td>
                </tr>
              {/each}
            </tbody>
          </table>
          {#if hiddenFees > 0}
            <p class="skn">+{hiddenFees} more</p>
          {/if}
        {/if}
      </div>

      {#if edom}
        <div class="sk">
          <p class="skl">Evaluations</p>
          <div class="skrow">
            <Badge tone={edomTone}>{edomLabel}</Badge>
          </div>
          <p class="skn">
            {#if edom.message?.trim()}
              <!-- SIAKAD's own sentence, in Indonesian; it names the exact
                   evaluations that are open, which a generic line cannot. -->
              {edom.message}
            {:else if edom.state === "pending"}
              Course evaluations are waiting
            {:else if edom.state === "done"}
              All course evaluations are filled in
            {:else}
              SIAKAD gave no evaluation status
            {/if}
          </p>
        </div>
      {/if}
    </section>
  {/if}

  <!-- ---------------------------------------------------- recent visits -->
  {#if recentLoading || recent.length > 0}
    <h2 class="section-title">
      <span class="si seafoam"><Icon name="clock" size={16} variant="seafoam" /></span>
      Recent visits
      {#if recent.length > 0}<span class="tcount mono">{recent.length}</span>{/if}
    </h2>
    <RecentItems items={recent} loading={recentLoading} limit={6} />
  {/if}

  <!-- ----------------------------------------------------- deadlines -->
  <h2 class="section-title">
    <span class="si seafoam"><Icon name="calendar" size={16} variant="seafoam" /></span>
    Deadlines
    <a class="more-link" href="/calendar">View all <Icon name="chevron-right" size={13} /></a>
  </h2>

  {#if loadingFirst}
    <div class="dls"><Skeleton block height={56} /><Skeleton block height={56} /><Skeleton block height={56} /></div>
  {:else if deadlinesStore.list.length === 0}
    <EmptyState
      icon="inbox"
      title="No deadlines found"
      message={theme.settings.showPastDeadlines
        ? "Your Moodle calendar has no events in this window."
        : "No deadlines in the current term. Turn on \"Show past\" in Calendar to see earlier semesters."}
    />
  {:else}
    <div class="groups">
      {#each visibleGroups as g (g.key)}
        {@const shown = g.items.slice(0, DASH_ITEMS)}
        <div class="group">
          <div class="gh">
            <span class="gl">{g.label}</span>
            <span class="gc mono">{shown.length}</span>
          </div>
          <div class="dls">
            {#each shown as d (d.id)}
              <DeadlineItem deadline={d} tone={g.tone} now={tick} />
            {/each}
          </div>
          {#if g.items.length > shown.length}
            <a class="more-row" href="/calendar">
              and {g.items.length - shown.length} more in {g.label}
              <span class="mr-go"><Icon name="chevron-right" size={12} /></span>
            </a>
          {/if}
        </div>
      {/each}
      {#if hiddenCount > 0}
        <a class="more-row" href="/calendar">
          {hiddenCount} more {hiddenCount === 1 ? "deadline" : "deadlines"} in Calendar
          <span class="mr-go"><Icon name="chevron-right" size={12} /></span>
        </a>
      {/if}
    </div>
  {/if}

  <!-- -------------------------------------------------------- courses -->
  <h2 class="section-title">
    <span class="si seafoam"><Icon name="courses" size={16} variant="seafoam" /></span>
    Courses
    <a class="more-link" href="/courses">All {coursesStore.list.length} <Icon name="chevron-right" size={13} /></a>
  </h2>

  {#if loadingFirst}
    <div class="crow-stack">
      {#each [1, 2, 3] as i (i)}<Skeleton block height={40} />{/each}
    </div>
  {:else if coursesStore.list.length === 0}
    <EmptyState icon="book" title="No courses yet" message="Once you're enrolled in Moodle, your courses appear here." />
  {:else}
    <div class="crow-wrap">
      {#each activeCourses as c (c.id)}
        {@const p = parseCourse(c.fullname)}
        <a class="crow" href="/courses/{c.id}">
          <span class="crow-name truncate">{p.name}</span>
          {#if c.hasprogress && typeof c.progress === "number"}
            <ProgressBar value={c.progress} width={64} />
            <span class="crow-pct mono">{Math.round(c.progress)}%</span>
          {:else}
            <span class="crow-pct mono faint">—</span>
          {/if}
          <span class="crow-go"><Icon name="chevron-right" size={13} /></span>
        </a>
      {/each}
    </div>
  {/if}
</div>

<style>
  .hero { display:grid; grid-template-columns:minmax(300px,.88fr) 1.12fr; min-height:360px; margin-bottom:28px; position:relative; background:#001030; border:5px solid #006080; outline:1px solid rgba(128,192,176,.35); outline-offset:5px; overflow:hidden; }
  .hero::after { content:""; position:absolute; inset:0; border:1px solid rgba(128,192,176,.28); pointer-events:none; z-index:3; }
  .hero-art { min-width:0; min-height:360px; overflow:hidden; border-right:1px solid rgba(128,192,176,.35); }
  .hero-art :global(.almanac-scene) { object-fit:cover; }
  .hero-content { display:flex; flex-direction:column; position:relative; padding:32px; }
  .hello { flex:1; display:flex; flex-direction:column; justify-content:center; padding:0 0 26px; }
  .eyebrow { display:flex; align-items:center; gap:10px; margin:0 0 18px; font-size:.65rem; font-weight:600; letter-spacing:.18em; text-transform:uppercase; color:#80C0B0; }
  .eyebrow span { color:#F2F0E8; font-size:10px; }
  .hello h1 { margin:0; font-size:clamp(3.2rem,4.4vw,4.7rem); font-weight:400; letter-spacing:-.045em; line-height:.78; color:#F2F0E8; }
  .hello h1 em { font-weight:400; color:#80C0B0; }
  .greeting { margin:22px 0 0; font-family:var(--font-display); font-size:1.25rem; font-style:italic; color:#F2F0E8; }
  .sub { max-width:48ch; margin:8px 0 0; font-size:.88rem; color:#B5C9CB; line-height:1.6; }
  .sub strong { color:#F2F0E8; font-weight:600; } .danger-t { color:#D97878; }
  .hero-signature { display:flex; align-items:center; gap:10px; width:140px; margin-top:22px; color:#50B0B0; }
  .hero-signature span { height:1px; flex:1; background:rgba(80,176,176,.4); }
  .next-card { position:relative; display:grid; grid-template-columns:minmax(0,1fr) auto; column-gap:20px; padding:18px 20px 18px 22px; background:#001E50; border-top:1px solid #007A9A; border-left:3px solid #007A9A; }
  .nc-ornament { position:absolute; right:18px; top:14px; color:#80C0B0; opacity:.7; }
  .nc-label { grid-column:1/-1; margin:0 0 7px; padding-right:45px; font-size:.62rem; font-weight:600; letter-spacing:.18em; text-transform:uppercase; color:#50B0B0; }
  .nc-name { grid-column:1/-1; margin:0; padding-right:45px; font-family:var(--font-display); font-size:1.25rem; font-weight:500; color:#F2F0E8; line-height:1.25; }
  .nc-meta { display:flex; flex-direction:column; gap:3px; margin-top:8px; font-size:.7rem; color:#819EAA; min-width:0; }
  .nc-course { opacity:.85; }
  .nc-foot { display:flex; align-items:flex-end; margin-top:8px; }
  .nc-empty { margin:8px 0 0; font-family:var(--font-display); font-size:1.2rem; font-weight:500; color:#F2F0E8; }
  .nc-sub { margin:2px 0 0; font-size:.8rem; color:#819EAA; }
  .stats { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:0; margin:0 0 42px; border:4px solid #006080; outline:1px solid rgba(128,192,176,.35); outline-offset:4px; background:#001030; }
  .stat { position:relative; display:flex; align-items:center; gap:12px; padding:18px 16px; border:0; border-right:1px solid rgba(80,176,176,.22); background:linear-gradient(180deg,rgba(128,192,176,.035),transparent 55%); color:inherit; font:inherit; text-align:left; cursor:pointer; transition:background 140ms ease; min-width:0; overflow:hidden; }
  .stat:last-child { border-right:0; }
  .stat:hover { background:#001E50; }
  .stat:hover .sg, .stat:focus-visible .sg { color:#50B0B0; opacity:1; }
  .stat:focus-visible { outline:2px solid #80C8D0; outline-offset:-3px; }
  .sg { margin-left:auto; display:inline-flex; color:#5A7A88; opacity:0; flex:none; transition:color 140ms ease, opacity 140ms ease; }
  .si { display:grid; place-items:center; width:34px; height:34px; border:1px solid rgba(128,192,176,.35); color:#80C0B0; flex:none; transform:rotate(45deg); }
  .si :global(svg) { transform:rotate(-45deg); }
  .si.accent { color:#80C0B0; }
  .stat > div { flex:1; min-width:0; }
  .sv { margin:0; font-family:var(--font-display); font-size:1.75rem; font-weight:500; color:#F2F0E8; line-height:1; }
  .sv.mono { font-family:var(--font-display); font-weight:500; }
  .sl { margin:4px 0 0; font-size:.61rem; font-weight:600; letter-spacing:.14em; text-transform:uppercase; color:#819EAA; }
  .sk-strip { position:relative; display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:0; padding:4px; background:#001030; border:1px solid rgba(128,192,176,.34); box-shadow:inset 0 0 0 1px rgba(80,176,176,.08); overflow:hidden; }
  .sk { min-width:0; padding:16px 18px; border-right:1px solid rgba(80,176,176,.14); } .sk:last-child { border-right:none; }
  .skl { display:flex; align-items:center; gap:7px; margin:0; font-size:.66rem; font-weight:600; text-transform:uppercase; letter-spacing:.18em; color:#50B0B0; }
  .skl::before { content:""; width:7px; height:7px; background:currentColor; clip-path:polygon(50% 0,59% 41%,100% 50%,59% 59%,50% 100%,41% 59%,0 50%,41% 41%); flex:none; }
  .skrow { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:6px; }
  .skv { margin:8px 0 0; font-family:var(--font-display); font-size:1.25rem; font-weight:500; color:#F2F0E8; line-height:1.15; } .skv.mono { font-family:var(--font-mono); font-size:1rem; } .skm { font-size:.72rem; color:#819EAA; font-family:var(--font-mono); } .skn { margin:4px 0 0; font-size:.82rem; color:#B5C9CB; }
  .sk-wide { grid-column:1/-1; border-right:none; border-bottom:1px solid rgba(80,176,176,.14); } .sk-wide:last-child { border-bottom:none; }
  .sk-head { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; } .sk-head .skrow { margin-top:0; } .cached-link { margin-left:auto; text-decoration:none; }
  .krs-rows { margin-top:10px; } .crow.crow-krs { grid-template-columns:minmax(0,1fr); gap:2px; background:transparent; } .crow.crow-krs:hover { background:transparent; }
  .crow-meta { font-size:.72rem; color:#819EAA; font-family:var(--font-mono); overflow-wrap:anywhere; }
  .bill-table { width:100%; margin-top:12px; border-collapse:collapse; font-size:.82rem; table-layout:fixed; }
  .bill-table thead th { padding:0 0 6px; border-bottom:1px solid rgba(80,176,176,.22); font-size:.62rem; font-weight:600; text-transform:uppercase; letter-spacing:.16em; color:#819EAA; text-align:left; white-space:nowrap; }
  .bill-table thead th:first-child { width:26%; } .bill-table thead th:nth-child(2) { width:30%; } .bill-table thead th:nth-child(3) { width:24%; } .bill-table thead th:nth-child(4) { width:20%; padding-left:12px; }
  .bill-table th.num, .bill-table td.num { text-align:right; white-space:nowrap; padding-left:12px; padding-right:12px; font-family:var(--font-mono); }
  .bill-table td { padding:8px 0; border-bottom:1px solid rgba(242,240,232,.06); color:#B5C9CB; } .bill-table tbody tr:last-child td { border-bottom:none; }
  .bill-kind { padding-right:8px; overflow-wrap:anywhere; font-family:var(--font-display); font-size:.95rem; color:#F2F0E8; }
  .bill-status { padding-left:8px; color:#819EAA; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; font-size:.72rem; }
  .rem-warn { color:#D9B85B !important; } .rem-ok { color:#50B89A !important; }
  .tcount { font-size:9.5px; font-weight:600; color:#819EAA; background:#001030; border:1px solid rgba(80,176,176,.20); padding:1px 6px; }
  .more-link { margin-left:auto; display:inline-flex; align-items:center; gap:2px; font-size:.72rem; font-weight:600; letter-spacing:.06em; text-transform:uppercase; color:#819EAA; text-decoration:none; } .more-link:hover { color:#80C0B0; }
  .groups { display:flex; flex-direction:column; gap:22px; } .gh { display:flex; align-items:center; gap:8px; margin-bottom:9px; padding-bottom:5px; border-bottom:1px solid rgba(80,176,176,.10); }
  .gl { display:flex; align-items:center; gap:6px; font-size:.62rem; font-weight:600; text-transform:uppercase; letter-spacing:.18em; color:#80C0B0; } .gl::before { content:""; width:6px; height:6px; background:currentColor; clip-path:polygon(50% 0,59% 41%,100% 50%,59% 59%,50% 100%,41% 59%,0 50%,41% 41%); flex:none; } .gc { font-size:10.5px; color:#819EAA; font-family:var(--font-mono); }
  .dls { display:flex; flex-direction:column; gap:8px; }
  .more-row { display:inline-flex; align-items:center; gap:3px; margin-top:7px; font-size:.64rem; font-weight:600; letter-spacing:.09em; text-transform:uppercase; color:#819EAA; text-decoration:none; } .more-row:hover { color:#80C0B0; } .mr-go { display:inline-flex; transition:transform 140ms ease; } .more-row:hover .mr-go { transform:translateX(2px); }
  .crow-stack { display:flex; flex-direction:column; gap:8px; }
  .crow-wrap { position:relative; border:1px solid rgba(128,192,176,.34); background:#001030; box-shadow:inset 0 0 0 1px rgba(80,176,176,.07); overflow:hidden; }
  .crow { display:grid; grid-template-columns:minmax(0,1fr) 64px 38px 16px; align-items:center; gap:12px; padding:12px 16px 12px 18px; border-bottom:1px solid rgba(80,176,176,.14); background:linear-gradient(90deg,rgba(128,192,176,.025),transparent 48%); color:inherit; text-decoration:none; transition:background 140ms ease, box-shadow 140ms ease; }
  .crow:last-child { border-bottom:none; } .crow:hover { background:#001E50; box-shadow:inset 2px 0 0 #007A9A; } .crow:hover .crow-go { color:#80C0B0; }
  .crow-name { font-family:var(--font-display); font-size:1rem; font-weight:500; color:#F2F0E8; } .crow-pct { font-size:11px; color:#819EAA; text-align:right; font-family:var(--font-mono); } .crow-go { color:#819EAA; transition:color 140ms ease; }
  @media (min-width:1400px) { .hero { min-height:420px; } .hero-art { min-height:420px; } .hero-content { padding:40px; } }
  @media (max-width:1050px) { .hero { grid-template-columns:minmax(260px,.8fr) 1.2fr; } .hero-content { padding:26px; } .hello h1 { font-size:3.5rem; } .stats { grid-template-columns:repeat(2,minmax(0,1fr)); } .stat:nth-child(2) { border-right:0; } .stat:nth-child(-n+2) { border-bottom:1px solid rgba(80,176,176,.22); } }
  @media (max-width:760px) { .hero { grid-template-columns:1fr; } .hero-art { height:240px; min-height:0; border-right:0; border-bottom:1px solid rgba(128,192,176,.35); } .hero-art :global(.almanac-scene) { object-fit:cover; object-position:center 40%; } .hero-content { padding:28px; } .hello { padding-bottom:24px; } .hello h1 { font-size:4rem; } }
  @media (max-width:560px) { .hero { margin-bottom:22px; border-width:4px; } .hero-art { height:190px; } .hero-content { padding:22px 18px; } .hello h1 { font-size:3.25rem; } .eyebrow { align-items:flex-start; flex-wrap:wrap; font-size:.58rem; margin-bottom:16px; } .greeting { font-size:1.1rem; margin-top:18px; } .sub { font-size:.85rem; } .next-card { padding:16px; } .nc-name { font-size:1.1rem; } .stats { margin-bottom:28px; } .stat { gap:11px; padding:16px 12px; } .si { width:28px; height:28px; } .sv { font-size:1.4rem; } .sl { font-size:.56rem; } .sg { display:none; } .sk { border-right:none; border-bottom:1px solid rgba(80,176,176,.14); } .sk:last-child { border-bottom:none; } .crow { grid-template-columns:minmax(0,1fr) 64px auto 16px; gap:8px; padding:10px 12px; } }
</style>
