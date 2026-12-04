<script lang="ts">
  import { onMount } from "svelte";
  import { api, cached, TTL, isTauri, type GradeOverview, type SiakadTranscript } from "$lib/api";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { siakad, needsLogin } from "$lib/siakad.svelte";
  import {
    averagePercent,
    gradeLetter,
    gradePoint,
    gradeTone,
    letterGrade,
    letterTone,
    loadAllCourseGrades,
    type CourseGrades,
    type GradeComponent,
  } from "$lib/grades";
  import { parseCourse } from "$lib/format";
  import { activityMeta } from "$lib/activity";
  import { readUi, uiWriter, oneOf, isBoolean, isString } from "$lib/uiState";
  import { keys } from "$lib/memoryKeys";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import ProgressBar from "$lib/components/ProgressBar.svelte";
  import SiakadConnect from "$lib/components/SiakadConnect.svelte";

  let courses = $state<CourseGrades[]>([]);
  let loading = $state(true);
  let error = $state("");
  // Which row is open is a cursor, not a preference: it belongs to this visit.
  // Persisting it also meant storing course ids that may disappear later.
  let expanded = $state<number | null>(null);
  let query = $state(readUi(keys.gradesQuery, "", isString));
  let sort = $state<"grade" | "name" | "weakest">(
    readUi(keys.gradesSort, "grade", oneOf("grade", "name", "weakest"))
  );
  let onlyWeak = $state(readUi(keys.gradesOnlyWeak, false, isBoolean));
  let openUngraded = $state<number | null>(null);

  /* ------------------------------------------------------- academic record */

  let transcript = $state<SiakadTranscript | null>(null);
  let recordLoading = $state(false);
  let recordError = $state("");
  // Distinguishes "not checked yet" from "checked, no session": without it the
  // connect card would flash on every visit while the status call is in flight.
  let recordChecked = $state(false);
  // The summary is always visible; the nine semester tables are not, because
  // they would push the Moodle gradebook below the fold on every visit.
  let openRecord = $state(false);

  // Remember the sort, the filter and the search; not the open rows.
  const persistQuery = uiWriter<string>(keys.gradesQuery, "");
  const persistSort = uiWriter<"grade" | "name" | "weakest">(keys.gradesSort, "grade");
  const persistOnlyWeak = uiWriter<boolean>(keys.gradesOnlyWeak, false);
  $effect(() => {
    persistQuery(query);
    persistSort(sort);
    persistOnlyWeak(onlyWeak);
  });

  /* ------------------------------------------------------------ loading */

  async function load(force = false) {
    loading = true;
    error = "";
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();
      const overview = await cached<GradeOverview[]>({
        key: "grades-overview",
        ttl: TTL.grades,
        force,
        label: "Loading grade list…",
        fetcher: () => api.gradesOverview(),
        onUpdate: () => {},
      });
      courses = await cached<CourseGrades[]>({
        key: "grades:full",
        ttl: TTL.grades,
        force,
        label: "Loading gradebooks…",
        fetcher: () => loadAllCourseGrades(overview),
        onUpdate: (d) => (courses = d),
      });
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  /**
   * SIAKAD is a second, independent source: a Moodle failure must not hide the
   * official transcript, and a SIAKAD expiry must not break the gradebook.
   */
  async function loadRecord(force = false) {
    if (!isTauri()) {
      recordChecked = true;
      return;
    }
    await siakad.refresh();
    recordChecked = true;
    if (!siakad.loggedIn) {
      transcript = null;
      return;
    }
    recordLoading = true;
    recordError = "";
    try {
      transcript = await siakad.transcript(force);
    } catch (e) {
      if (needsLogin(e)) {
        // The portal rejected the cookie even though the stored status still
        // looks valid; trusting it would leave an empty heading behind.
        siakad.expire();
        transcript = null;
      } else {
        recordError = String(e);
      }
    } finally {
      recordLoading = false;
    }
  }

  /* ------------------------------------------------------------ derived */

  const avg = $derived(averagePercent(courses));

  /**
   * Courses with a published number. A course with graded items but no course
   * total stays out of the average and the best/weakest cards: it has no result
   * to rank, and a stand-in would be a guess.
   */
  const scored = $derived(courses.filter((c) => c.percent !== null));
  const best = $derived(
    scored.length > 0 ? scored.reduce((b, c) => (c.percent! > b.percent! ? c : b), scored[0]) : null
  );
  const weakest = $derived(
    scored.length > 0 ? scored.reduce((b, c) => (c.percent! < b.percent! ? c : b), scored[0]) : null
  );
  /**
   * "Awaiting grades" would be misleading here: Moodle gradebooks contain a
   * copy of every activity for *every* class group, so most ungraded items are
   * ones this student will never take. Courses below a comfortable pass mark
   * are the honest, actionable signal instead.
   */
  const needAttention = $derived(scored.filter((c) => (c.percent ?? 0) < 75));

  /** Sum of the credits printed per semester, for the collapsed summary line. */
  const recordSks = $derived(
    transcript ? transcript.semesters.reduce((sum, s) => sum + s.sks, 0) : 0
  );

  /** First number in a printed SIAKAD value, e.g. "3.42 / 4.00" → 3.42. */
  function firstNumber(s: string): number | null {
    const m = /-?\d+(?:[.,]\d+)?/.exec(s);
    if (!m) return null;
    const n = Number(m[0].replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }

  /**
   * Per-semester IPS, and the guard that decides whether it may be drawn.
   *
   * The transcript prints its own IPK. Recomputing it from the letter grades is
   * only trustworthy when the two agree: a curriculum on a different scale, or
   * a semester SIAKAD has not finished posting, would otherwise put a trend on
   * screen that contradicts the number right above it. When they disagree the
   * printed stats stand alone — a plausible-looking wrong line is worse than no
   * line.
   */
  const trend = $derived.by(() => {
    if (!transcript) return { state: "none" as const };
    const ips = new Map<string, number>();
    let points = 0;
    let sks = 0;
    for (const sem of transcript.semesters) {
      let semPoints = 0;
      let semSks = 0;
      for (const c of sem.courses) {
        const p = gradePoint(c.grade);
        // An ungraded row is not a zero: it is simply not part of the average.
        if (p === null) continue;
        semPoints += p * c.sks;
        semSks += c.sks;
      }
      if (semSks > 0) ips.set(sem.label, semPoints / semSks);
      points += semPoints;
      sks += semSks;
    }
    if (sks === 0) return { state: "ungraded" as const };
    const printed = transcript.stats.find((s) => /ipk/i.test(s.label));
    const printedValue = printed ? firstNumber(printed.value) : null;
    if (printedValue === null || Math.abs(points / sks - printedValue) > 0.02) {
      return { state: "mismatch" as const };
    }
    return { state: "ok" as const, ips };
  });

  const nameOf = (courseid: number) => {
    const full = coursesStore.byId(courseid)?.fullname;
    return full ? parseCourse(full).name : `Course #${courseid}`;
  };

  const rows = $derived.by(() => {
    const q = query.trim().toLowerCase();
    let list = courses.filter((c) => {
      // A course without a published total has no result to judge; it is not
      // "at risk" and must not appear under "Needs attention".
      if (onlyWeak && (c.percent === null || c.percent >= 75)) return false;
      if (!q) return true;
      return (
        nameOf(c.courseid).toLowerCase().includes(q) ||
        c.components.some((x) => x.name.toLowerCase().includes(q))
      );
    });
    list = [...list];
    if (sort === "grade") list.sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1));
    if (sort === "weakest") list.sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101));
    if (sort === "name") list.sort((a, b) => nameOf(a.courseid).localeCompare(nameOf(b.courseid)));
    return list;
  });

  /* --------------------------------------------------------- components */

  const gradedOf = (c: CourseGrades) => c.components.filter((x) => x.graded);
  const ungradedOf = (c: CourseGrades) => c.components.filter((x) => !x.graded);
  /** Ungraded because Moodle is holding the score back, not because it is due. */
  const withheldOf = (c: CourseGrades) => c.components.filter((x) => x.hidden && !x.graded);

  /** Weighted total used to size the composition segments. */
  const totalWeight = (c: CourseGrades) => {
    const g = gradedOf(c).reduce((s, x) => s + x.weight, 0);
    return g > 0 ? g : 1;
  };

  const worstFew = (c: CourseGrades): GradeComponent[] =>
    gradedOf(c)
      .filter((x) => (x.lost ?? 0) > 0.05)
      .sort((a, b) => (b.lost ?? 0) - (a.lost ?? 0))
      .slice(0, 3);

  /** Largest loss in a course, used to scale the loss bars. */
  const maxLost = (c: CourseGrades) =>
    Math.max(0.01, ...gradedOf(c).map((x) => x.lost ?? 0));

  const pct1 = (n: number) => `${n.toFixed(1)}%`;
  const toneOf = gradeTone;

  /**
   * Moodle's aggregation status in words, for a tooltip only.
   *
   * These come from the gradebook itself (`used`, `dropped`, `excluded`,
   * `novalue`, `extra`, `unknown`) and explain why a weight may look odd. They
   * are never a score, so they stay out of the cell text.
   */
  const statusNote = (status: string | null): string | undefined => {
    switch (status) {
      case "used":
        return "Counted toward your grade";
      case "dropped":
        return "Dropped by the gradebook's lowest-grade rule";
      case "excluded":
        return "Excluded from your grade";
      case "novalue":
        return "No value yet, so not counted";
      case "extra":
        return "Extra credit";
      case "unknown":
        return "Moodle did not count this item";
      default:
        return undefined;
    }
  };

  /**
   * Tone for a course total. A total Moodle has not published is neutral: it is
   * not a result, so it must not be coloured on the score scale (a withheld or
   * absent total is not a bad grade).
   */
  const totalTone = (c: CourseGrades) => (c.noTotal || c.totalHidden ? "muted" : toneOf(c.percent));

  function toggle(courseid: number) {
    expanded = expanded === courseid ? null : courseid;
    if (openUngraded !== courseid) openUngraded = null;
  }

  onMount(() => {
    shell.setTitle("Grades");
    shell.register(async () => {
      await Promise.all([load(true), loadRecord(true)]);
    });
    load();
    loadRecord();
    return () => shell.unregister();
  });
</script>

<div class="page">
  <div class="page-head">
    <div>
      <p class="eyebrow">Academic ledger</p>
      <h1>Grades</h1>
      <p class="sub">
        {#if avg !== null && scored.length > 0}
          {scored.length} graded courses · average <strong>{pct1(avg)}</strong>
        {:else if !loading}
          No published grades yet
        {/if}
      </p>
    </div>
  </div>

  {#if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {/if}

  <!-- -------------------------------------------------- academic record -->
  <h2 class="section-title">
    <Icon name="book" size={17} variant="seafoam" />
    Academic record
    <Badge tone="muted">SIAKAD</Badge>
  </h2>

  {#if !recordChecked}
    <Skeleton block height={88} />
  {:else if !siakad.loggedIn}
    <SiakadConnect onconnected={() => loadRecord(true)} />
  {:else if recordError}
    <ErrorBanner
      message={recordError}
      onretry={() => loadRecord(true)}
      ondismiss={() => (recordError = "")}
    />
  {:else if recordLoading && !transcript}
    <Skeleton block height={88} />
  {:else if transcript}
    <section class="record alm-plate">
      <div class="record-stats">
        {#each transcript.stats as s (s.label)}
          <div class="rs">
            <p class="rsv mono">{s.value}</p>
            <p class="rsl">{s.label}</p>
          </div>
        {/each}
      </div>

      {#if trend.state === "mismatch"}
        <!-- Per-semester IPS is hidden: the IPK recomputed from the printed
             letter grades does not match the printed IPK within 0.02 (or no
             IPK is printed), so a trend here would contradict the stats above. -->
      {/if}

      {#if transcript.semesters.length > 0}
        <button
          class="record-toggle"
          onclick={() => (openRecord = !openRecord)}
          aria-expanded={openRecord}
        >
          <span class="chev" class:on={openRecord}><Icon name="chevron-right" size={14} /></span>
          <span>{transcript.semesters.length} semesters</span>
          <span class="rt-meta mono">{recordSks} SKS</span>
        </button>

        {#if openRecord}
          <div class="semesters">
            {#each transcript.semesters as sem (sem.label)}
              {@const ips = trend.state === "ok" ? (trend.ips.get(sem.label) ?? null) : null}
              <div class="sem alm-plate alm-plate--quiet">
                <div class="sem-head">
                  <span class="sem-label">{sem.label}</span>
                  <span class="sem-meta">
                    {#if ips !== null}
                      <span class="sem-ips mono">IPS {ips.toFixed(2)}</span>
                    {/if}
                    <span class="sem-sks mono">{sem.sks} SKS</span>
                  </span>
                  {#if ips !== null}
                    <div class="sem-bar">
                      <ProgressBar value={(ips / 4) * 100} height={4} />
                    </div>
                  {/if}
                </div>
                <table class="sem-table">
                  <thead>
                    <tr>
                      <th>Course</th>
                      <th class="num">SKS</th>
                      <th class="num">Grade</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each sem.courses as c (c.no)}
                      {@const letter = letterGrade(c.grade)}
                      <tr>
                        <td class="sem-name">{c.title}</td>
                        <td class="num mono">{c.sks}</td>
                        <td class="num">
                          {#if letter}
                            <span class="grade {letterTone(c.grade)} mono">{letter}</span>
                          {:else}
                            <span class="grade muted mono">—</span>
                          {/if}
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
    </section>
  {/if}

  <!-- ------------------------------------------------------------ stats -->
  <h2 class="section-title">
    <Icon name="chart" size={17} variant="seafoam" />
    Course gradebooks
    <Badge tone="muted">Moodle</Badge>
  </h2>

  {#if scored.length > 0}
    <section class="stats">
      <div class="stat alm-plate">
        <span class="si accent"><Icon name="chart" size={16} variant="seafoam" /></span>
        <div>
          <p class="sv mono">{avg !== null ? pct1(avg) : "—"}</p>
          <p class="sl">Average</p>
        </div>
      </div>
      <div class="stat alm-plate">
        <span class="si success"><Icon name="check-circle" size={16} variant="botanical" /></span>
        <div>
          <p class="sv mono">
            {best ? pct1(best.percent!) : "—"}
            {#if best}<span class="sv-sub">{gradeLetter(best.percent)}</span>{/if}
          </p>
          <p class="sl truncate">{best ? nameOf(best.courseid) : "—"}</p>
        </div>
      </div>
      <div class="stat alm-plate">
        <span class="si danger"><Icon name="alert" size={16} /></span>
        <div>
          <p class="sv mono">
            {weakest ? pct1(weakest.percent!) : "—"}
            {#if weakest}<span class="sv-sub">{gradeLetter(weakest.percent)}</span>{/if}
          </p>
          <p class="sl truncate">{weakest ? nameOf(weakest.courseid) : "—"}</p>
        </div>
      </div>
      <div class="stat alm-plate">
        <span class="si {needAttention.length > 0 ? 'danger' : 'success'}">
          <Icon name={needAttention.length > 0 ? "alert" : "check-circle"} size={16} />
        </span>
        <div>
          <p class="sv mono">{needAttention.length}</p>
          <p class="sl">{needAttention.length > 0 ? "Needs attention" : "Nothing at risk"}</p>
        </div>
      </div>
    </section>
  {/if}

  <!-- --------------------------------------------------------- controls -->
  <div class="controls">
    <div class="search">
      <Icon name="search" size={15} />
      <input placeholder="Search courses or items…" bind:value={query} aria-label="Search grades" />
      {#if query}
        <button class="clear" onclick={() => (query = "")} aria-label="Clear search">
          <Icon name="close" size={13} />
        </button>
      {/if}
    </div>
    <div class="chips">
      {#each [["grade", "Grade"], ["weakest", "Weakest"], ["name", "A–Z"]] as [val, label] (val)}
        <button class="chip" class:on={sort === val} onclick={() => (sort = val as typeof sort)}>
          {label}
        </button>
      {/each}
      <button class="chip" class:on={onlyWeak} onclick={() => (onlyWeak = !onlyWeak)}>
        Needs attention
      </button>
    </div>
  </div>

  <!-- ------------------------------------------------------------- list -->
  {#if loading && courses.length === 0}
    <div class="list">
      {#each [1, 2, 3, 4] as i (i)}<Skeleton block height={60} />{/each}
    </div>
  {:else if rows.length === 0}
    <EmptyState
      icon="chart"
      title={query ? "No matches" : onlyWeak ? "Nothing needs attention" : "No grades yet"}
      message={query
        ? "No course or grade item matches that search."
        : onlyWeak
          ? "Every graded course is at 75% or above."
          : "Grades appear here once your lecturers publish them in Moodle."}
    />
  {:else}
    <div class="list">
      {#each rows as c (c.courseid)}
        {@const letter = gradeLetter(c.percent)}
        {@const isOpen = expanded === c.courseid}
        <div class="row-wrap alm-plate" class:open={isOpen}>
          <button class="grow-row" onclick={() => toggle(c.courseid)} aria-expanded={isOpen}>
            <span class="chev" class:on={isOpen}><Icon name="chevron-right" size={15} /></span>

            <span class="rtitle">
              <span class="cname truncate">{nameOf(c.courseid)}</span>
              <span class="cmeta mono">
                {#if c.points !== null && c.max}
                  {c.points.toFixed(c.points % 1 === 0 ? 0 : 1)} / {c.max}
                {:else if c.totalHidden}
                  total withheld
                {:else}
                  no course total yet
                {/if}
                <span class="sep">·</span>
                {c.gradedCount} of {c.components.length} graded
              </span>
            </span>

            <span class="rbar">
              <span class="track">
                <span
                  class="fill {totalTone(c)}"
                  style="width:{c.percent !== null && !c.totalHidden ? Math.max(0, Math.min(100, c.percent)) : 0}%"
                ></span>
              </span>
            </span>

            <span class="score">
              <span class="pill {totalTone(c)} mono">
                {c.percent !== null ? pct1(c.percent) : "—"}
              </span>
              <span class="letter {totalTone(c)}">{c.noTotal || c.totalHidden ? "" : (letter ?? "")}</span>
            </span>
          </button>

          {#if isOpen}
            <div class="detail">
              {#if c.components.length === 0}
                <p class="muted small">Moodle returned no grade items for this course.</p>
              {:else}
                <!-- composition bar -->
                {#if c.gradedCount > 0}
                  <div class="comp-head">
                    <span class="comp-label">Where your grade comes from</span>
                    <span class="comp-note mono">
                      {c.gradedCount} graded · {pct1(
                        (gradedOf(c).reduce((s, x) => s + x.weight, 0) || 0) * 100
                      )} of graded weight
                    </span>
                  </div>
                  <div class="comp" role="img" aria-label="Weighted composition of your grade">
                    {#each gradedOf(c) as g (g.id)}
                      <span
                        class="seg"
                        style="width:{Math.max(0.5, (g.weight / totalWeight(c)) * 100)}%"
                        title={`${g.name} — ${pct1(g.percent ?? 0)} of ${pct1(g.weight * 100)} graded weight`}
                      >
                        <span
                          class="seg-fill {toneOf(g.percent)}"
                          style="width:{Math.max(0, Math.min(100, g.percent ?? 0))}%"
                        ></span>
                      </span>
                    {/each}
                  </div>
                  <div class="comp-legend">
                    <span class="lg"><span class="dot accent"></span> scored</span>
                    <span class="lg"><span class="dot lost"></span> lost</span>
                  </div>

                  <!-- biggest losses -->
                  {#if worstFew(c).length > 0}
                    <h3 class="dh">Cost you the most</h3>
                    <ul class="losses">
                      {#each worstFew(c) as g (g.id)}
                        <li class="loss">
                          <span class="loss-name truncate">{g.name}</span>
                          <span class="loss-bar">
                            <span
                              class="loss-fill"
                              style="width:{Math.min(100, ((g.lost ?? 0) / maxLost(c)) * 100)}%"
                            ></span>
                          </span>
                          <span class="loss-val mono">−{(g.lost ?? 0).toFixed(1)} pts</span>
                          <span class="loss-pct mono">({pct1(g.percent ?? 0)})</span>
                        </li>
                      {/each}
                    </ul>
                  {/if}
                {/if}

                <!-- graded components -->
                <h3 class="dh">
                  Graded items <span class="cnt mono">{c.gradedCount}</span>
                </h3>
                <p class="hint">
                  <strong>Share</strong> is each item's portion of the graded total; <strong>Adds</strong>
                  is the percentage points it contributes to your final grade.
                </p>
                <table class="items">
                  <thead>
                    <tr>
                      <th class="th-name">Item</th>
                      <th class="th-num th-score">Score</th>
                      <th class="th-num th-share">Share</th>
                      <th class="th-num th-adds">Adds</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each gradedOf(c).sort((a, b) => (b.weight || 0) - (a.weight || 0)) as g (g.id)}
                      {@const meta = activityMeta(g.module ?? "")}
                      <tr>
                        <td class="td-name" data-label="Item">
                          {#if g.href}
                            <a class="item-link" href={g.href}>
                              <span class="gic {meta.tone}"><Icon name={meta.icon} size={12} /></span>
                              <span class="truncate">{g.name}</span>
                              <Icon name="chevron-right" size={11} />
                            </a>
                          {:else}
                            <span class="item-plain">
                              <span class="gic {meta.tone}"><Icon name={meta.icon} size={12} /></span>
                              <span class="truncate">{g.name}</span>
                            </span>
                          {/if}
                        </td>
                        <td class="td-num td-score mono {toneOf(g.percent)}" data-label="Score">
                          {pct1(g.percent ?? 0)}
                          {#if g.points !== null && g.max}
                            <span class="pts">{g.points.toFixed(g.points % 1 === 0 ? 0 : 1)}/{g.max}</span>
                          {/if}
                        </td>
                        <td class="td-num td-share mono" data-label="Share" title={statusNote(g.status)}>{pct1(g.weight * 100)}</td>
                        <td class="td-num td-adds mono" data-label="Adds">{(g.contribution ?? 0).toFixed(1)}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>

                <!-- ungraded components -->
                {#if ungradedOf(c).length > 0}
                  <button
                    class="ungraded-toggle"
                    onclick={() => (openUngraded = openUngraded === c.courseid ? null : c.courseid)}
                    aria-expanded={openUngraded === c.courseid}
                  >
                    <span class="chev sm" class:on={openUngraded === c.courseid}>
                      <Icon name="chevron-right" size={13} />
                    </span>
                    <span>
                      {ungradedOf(c).length} items not graded yet{#if withheldOf(c).length > 0}
                        ({withheldOf(c).length} withheld){/if}
                    </span>
                  </button>

                  {#if openUngraded === c.courseid}
                    <ul class="ungraded">
                      {#each ungradedOf(c) as g (g.id)}
                        {@const meta = activityMeta(g.module ?? "")}
                        <li>
                          {#if g.href}
                            <a class="item-link" href={g.href}>
                              <span class="gic {meta.tone}"><Icon name={meta.icon} size={12} /></span>
                              <span class="truncate">{g.name}</span>
                            </a>
                          {:else}
                            <span class="item-plain">
                              <span class="gic {meta.tone}"><Icon name={meta.icon} size={12} /></span>
                              <span class="truncate">{g.name}</span>
                            </span>
                          {/if}
                          <span class="ug-type mono">{g.hidden ? "hidden" : meta.label}</span>
                        </li>
                      {/each}
                    </ul>
                  {/if}
                {/if}
              {/if}
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

<style>
  .record { overflow:hidden; }
  .record-stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(120px,1fr)); gap:0; padding:18px 18px 16px; }
  .rs { min-width:0; padding:0 14px; border-left:1px solid rgba(80,176,176,0.13); } .rs:first-child { padding-left:0; border-left:0; }
  .rsv { margin:0; font-family:"Cormorant Garamond",serif; font-size:1.5rem; font-weight:600; line-height:1.05; color:#F2F0E8; } .rsv.mono { font-family:"JetBrains Mono",monospace; } .rsl { margin:4px 0 0; font-size:0.61rem; color:#819EAA; font-family:"DM Sans",sans-serif; letter-spacing:0.14em; text-transform:uppercase; }
  .record-toggle { display:flex; align-items:center; gap:8px; width:100%; padding:10px 18px; border:none; border-top:1px solid rgba(80,176,176,0.16); background:transparent; color:#819EAA; font:inherit; font-size:0.7rem; font-weight:600; letter-spacing:0.08em; text-transform:uppercase; text-align:left; cursor:pointer; font-family:"DM Sans",sans-serif; } .record-toggle:hover { color:#F2F0E8; background:#001E50; } .rt-meta { margin-left:auto; font-size:10.5px; color:#5A7A88; font-family:"JetBrains Mono",monospace; }
  .semesters { display:grid; grid-template-columns:repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap:12px; padding:14px 18px 18px; border-top:1px solid rgba(80,176,176,0.16); }
  .sem { min-width:0; padding:10px 12px; border-radius:2px; }
  .sem-head { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:baseline; gap:4px 8px; margin-bottom:6px; } .sem-label { font-family:"Cormorant Garamond",serif; font-size:0.92rem; font-weight:600; color:#F2F0E8; } .sem-meta { display:flex; align-items:baseline; gap:8px; } .sem-ips, .sem-sks { font-size:10px; color:#819EAA; font-family:"JetBrains Mono",monospace; } .sem-bar { grid-column:1 / -1; }
  .sem-table { width:100%; border-collapse:collapse; font-size:0.82rem; } .sem-table thead th { padding:0 0 4px; border-bottom:1px solid rgba(80,176,176,0.22); font-size:9.5px; font-weight:600; text-transform:uppercase; letter-spacing:0.12em; color:#5A7A88; text-align:left; font-family:"DM Sans",sans-serif; } .sem-table th.num, .sem-table td.num { width:44px; text-align:right; font-family:"JetBrains Mono",monospace; } .sem-table tbody td { padding:4px 0; border-bottom:1px solid rgba(242,240,232,0.06); color:#B5C9CB; } .sem-table tbody tr:last-child td { border-bottom:none; } .sem-name { padding-right:8px; overflow-wrap:anywhere; word-break:break-word; font-family:"Cormorant Garamond",serif; } .grade { font-size:11px; font-weight:700; font-family:"JetBrains Mono",monospace; }
  .stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(170px,1fr)); gap:12px; margin-bottom:22px; }
  .stat { display:flex; align-items:center; gap:13px; padding:17px 16px; min-width:0; overflow:hidden; } .stat > div { flex:1; min-width:0; }
  .si { display:grid; place-items:center; width:35px; height:35px; border-radius:1px; background:var(--color-bg-deep,#001030); border:1px solid rgba(128,192,176,0.34); color:#5A7A88; flex:none; transform:rotate(45deg); } .si :global(svg) { transform:rotate(-45deg); }
  .si.accent { color:#50B0B0; } .si.success { color:#50B89A; } .si.danger { color:#D97878; }
  .sv { margin:0; font-family:"Cormorant Garamond",serif; font-size:1.45rem; font-weight:600; color:#F2F0E8; line-height:1.05; } .sv.mono { font-family:"DM Sans",sans-serif; } .sv-sub { font-size:12px; font-weight:600; color:#5A7A88; margin-left:4px; font-family:"DM Sans",sans-serif; } .sl { margin:3px 0 0; font-family:"DM Sans",sans-serif; font-size:0.61rem; font-weight:600; letter-spacing:0.14em; text-transform:uppercase; color:#819EAA; }
  .controls { display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:18px; }
  .search { display:flex; align-items:center; gap:8px; flex:1; min-width:220px; padding:0 12px; height:38px; background:#001030; border:1px solid rgba(128,192,176,.34); border-radius:1px; box-shadow:inset 0 0 0 1px rgba(1,16,48,.7); color:#5A7A88; transition:border-color 140ms ease; } .search:focus-within { border-color:#0098C0; } .search input { flex:1; border:none; background:transparent; color:#F2F0E8; font:inherit; font-size:13.5px; outline:none; min-width:0; } .search input::placeholder { color:#5A7A88; } .clear { display:grid; place-items:center; border:none; background:transparent; color:#5A7A88; cursor:pointer; padding:3px; border-radius:1px; } .clear:hover { color:#F2F0E8; }
  .chips { display:flex; gap:6px; flex-wrap:wrap; } .chip { padding:8px 12px; border-radius:1px; border:1px solid rgba(80,176,176,0.24); background:#001030; color:#819EAA; font:inherit; font-size:0.68rem; font-weight:600; letter-spacing:0.09em; text-transform:uppercase; cursor:pointer; transition:border-color 140ms ease, color 140ms ease, background 140ms ease; font-family:"DM Sans",sans-serif; } .chip:hover { border-color:#0098C0; color:#F2F0E8; } .chip.on { border-color:#007A9A; background:rgba(0,122,154,0.18); color:#50B0B0; box-shadow:inset 0 0 0 1px rgba(80,176,176,.08); } .chip.on::before { content:"✦"; margin-right:5px; color:#80C0B0; font-size:.6rem; vertical-align:1px; }
  .list { display:flex; flex-direction:column; gap:10px; } .row-wrap { overflow:hidden; box-shadow:inset 2px 0 0 rgba(0,122,154,.45), inset 0 0 0 1px rgba(1,16,48,.72), inset 0 0 0 2px rgba(128,192,176,.055), 0 10px 26px rgba(0,8,30,.14); } .row-wrap.open { border-color:#007A9A; box-shadow:inset 3px 0 0 #007A9A, inset 0 0 0 1px rgba(1,16,48,.72), inset 0 0 0 2px rgba(128,192,176,.08), 0 12px 28px rgba(0,8,30,.2); }
  .grow-row { position:relative; z-index:1; display:grid; grid-template-columns:16px minmax(0,1fr) minmax(60px,110px) 96px; align-items:center; gap:12px; width:100%; padding:13px 16px 13px 14px; border:none; background:transparent; color:#F2F0E8; font:inherit; cursor:pointer; text-align:left; } .grow-row:hover { background:#001E50; } .chev { display:grid; place-items:center; color:#5A7A88; transition:transform 140ms ease; } .chev.on { transform:rotate(90deg); } .chev.sm { width:13px; }
  .rtitle { min-width:0; display:flex; flex-direction:column; gap:2px; } .cname { font-family:"Cormorant Garamond",serif; font-size:1.06rem; font-weight:600; color:#F2F0E8; letter-spacing:-0.005em; } .cmeta { font-family:"JetBrains Mono",monospace; font-size:0.65rem; color:#5A7A88; } .sep { opacity:0.6; margin:0 2px; }
  .rbar { display:block; } .track { display:block; height:5px; border-radius:0; background:#001030; border:1px solid rgba(80,176,176,0.16); overflow:hidden; } .fill { display:block; height:100%; border-radius:0; background:#5A7A88; transition:width 140ms ease; } .fill.success { background:#50B89A; } .fill.accent { background:#007A9A; } .fill.warn { background:#D9B85B; } .fill.danger { background:#D97878; }
  .score { display:flex; align-items:center; justify-content:flex-end; gap:7px; } .pill { flex:none; font-size:12px; font-weight:700; padding:3px 8px; border-radius:1px; min-width:56px; text-align:center; font-family:"JetBrains Mono",monospace; box-shadow:inset 0 0 0 1px rgba(128,192,176,.04); } .pill.success { color:#50B89A; background:rgba(80,184,154,0.12); border:1px solid rgba(80,184,154,0.26); } .pill.accent { color:#50B0B0; background:rgba(0,122,154,0.12); border:1px solid rgba(0,122,154,0.28); } .pill.warn { color:#D9B85B; background:rgba(217,184,91,0.1); border:1px solid rgba(217,184,91,0.24); } .pill.danger { color:#D97878; background:rgba(217,120,120,0.1); border:1px solid rgba(217,120,120,0.24); } .pill.muted { color:#819EAA; background:#001030; border:1px solid rgba(80,176,176,0.16); }
  .letter { flex:none; font-size:11px; font-weight:700; width:16px; text-align:left; } .letter.success { color:#50B89A; } .letter.accent { color:#50B0B0; } .letter.warn { color:#D9B85B; } .letter.danger { color:#D97878; } .letter.muted { color:#5A7A88; }
  .detail { position:relative; z-index:1; padding:14px 16px 18px; border-top:1px solid rgba(80,176,176,0.14); }
  .comp-head { display:flex; align-items:baseline; justify-content:space-between; gap:12px; flex-wrap:wrap; margin-bottom:7px; } .comp-label { font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:0.14em; color:#50B0B0; font-family:"DM Sans",sans-serif; } .comp-note { font-size:10.5px; color:#5A7A88; font-family:"JetBrains Mono",monospace; }
  .comp { display:flex; gap:2px; height:16px; border-radius:2px; overflow:hidden; background:#001030; border:1px solid rgba(80,176,176,0.14); } .seg { display:block; height:100%; background:#001E50; overflow:hidden; } .seg:first-child { border-top-left-radius:2px; border-bottom-left-radius:2px; } .seg-fill { display:block; height:100%; background:#5A7A88; } .seg-fill.success { background:#50B89A; } .seg-fill.accent { background:#007A9A; } .seg-fill.warn { background:#D9B85B; } .seg-fill.danger { background:#D97878; }
  .comp-legend { display:flex; gap:12px; margin-top:6px; font-size:10.5px; color:#5A7A88; font-family:"DM Sans",sans-serif; } .lg { display:inline-flex; align-items:center; gap:5px; } .dot { width:8px; height:8px; border-radius:2px; display:inline-block; } .dot.accent { background:#007A9A; } .dot.lost { background:#001030; border:1px solid rgba(80,176,176,0.22); }
  .dh { display:flex; align-items:center; gap:8px; margin:16px 0 8px; font-family:"DM Sans",sans-serif; font-size:0.68rem; font-weight:600; text-transform:uppercase; letter-spacing:0.18em; color:#50B0B0; } .cnt { font-size:10px; color:#5A7A88; background:#001030; border:1px solid rgba(80,176,176,0.14); padding:1px 6px; border-radius:1px; font-family:"JetBrains Mono",monospace; }
  .hint { margin:0 0 12px; font-size:11px; line-height:1.55; color:#5A7A88; max-width:74ch; font-family:"DM Sans",sans-serif; } .hint strong { color:#819EAA; font-weight:600; }
  .losses { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:5px; } .loss { display:grid; grid-template-columns:minmax(0,1fr) minmax(50px,120px) 62px 52px; align-items:center; gap:12px; font-size:12px; } .loss-name { color:#F2F0E8; font-family:"Cormorant Garamond",serif; } .loss-bar { display:block; height:4px; border-radius:1px; background:#001030; border:1px solid rgba(80,176,176,0.14); overflow:hidden; } .loss-fill { display:block; height:100%; border-radius:1px; background:#D97878; opacity:0.8; } .loss-val { font-size:11px; color:#D97878; text-align:right; font-family:"JetBrains Mono",monospace; } .loss-pct { font-size:10.5px; color:#5A7A88; text-align:right; font-family:"JetBrains Mono",monospace; }
  .items { width:100%; table-layout:fixed; border-collapse:collapse; font-size:12.5px; } .items thead th { font-family:"DM Sans",sans-serif; font-size:0.62rem; font-weight:600; text-transform:uppercase; letter-spacing:0.14em; color:#5A7A88; padding:0 0 5px; border-bottom:1px solid rgba(80,176,176,0.22); text-align:left; }
  .th-name { width:auto; } .th-score, .td-score { width:84px; } .th-share, .td-share { width:58px; } .th-adds, .td-adds { width:50px; } .th-num { text-align:right !important; }
  .items tbody tr { border-bottom:1px solid rgba(242,240,232,0.06); } .items tbody tr:last-child { border-bottom:none; } .items td { padding:6px 0; vertical-align:middle; } .td-name { width:auto; overflow:hidden; } .td-num { text-align:right; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:#B5C9CB; font-family:"JetBrains Mono",monospace; } .pts { font-size:9.5px; color:#5A7A88; margin-left:4px; }
  .item-link, .item-plain { display:flex; align-items:center; gap:6px; min-width:0; color:#B5C9CB; text-decoration:none; } .item-link:hover { color:#50B0B0; text-decoration:none; }
  .gic { display:grid; place-items:center; width:18px; height:18px; border-radius:2px; background:#001030; border:1px solid rgba(80,176,176,0.18); color:#5A7A88; flex:none; } .gic.accent { color:#50B0B0; } .gic.info { color:#50B0C0; } .gic.warn { color:#D9B85B; } .gic.success { color:#50B89A; } .gic.danger { color:#D97878; }
  .ungraded-toggle { display:flex; align-items:center; gap:7px; margin-top:12px; padding:7px 0; border:none; background:transparent; color:#819EAA; font:inherit; font-size:12px; font-weight:600; cursor:pointer; width:100%; text-align:left; font-family:"DM Sans",sans-serif; } .ungraded-toggle:hover { color:#F2F0E8; }
  .ungraded { list-style:none; margin:0; padding:0; display:grid; grid-template-columns:repeat(auto-fill, minmax(240px,1fr)); gap:3px 16px; } .ungraded li { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 0; font-size:12px; min-width:0; border-bottom:1px solid rgba(242,240,232,0.04); } .ug-type { font-size:9.5px; color:#5A7A88; flex:none; font-family:"JetBrains Mono",monospace; } .small { font-size:12.5px; margin:8px 0; }
  .success { color:#50B89A; } .accent { color:#50B0B0; } .warn { color:#D9B85B; } .danger { color:#D97878; } .muted { color:#819EAA; }
  @media (max-width:760px) { .grow-row { grid-template-columns:16px minmax(0,1fr) 96px; } .rbar { display:none; } .loss { grid-template-columns:minmax(0,1fr) 62px; } .loss-bar, .loss-pct { display:none; } }
  @media (max-width:560px) {
    .items, .items tbody { display:block; } .items thead { display:none; }
    .items tbody tr { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:4px 12px; padding:12px; margin-bottom:8px; border:1px solid rgba(80,176,176,0.22); border-radius:1px; background:#001E50; }
    .items tbody tr:last-child { margin-bottom:0; border-bottom:1px solid rgba(80,176,176,0.22); }
    .items tbody td { width:auto; padding:0; } .td-name { grid-column:1 / -1; min-width:0; overflow:hidden; } .td-name .truncate { min-width:0; }
    .td-num, .td-num.mono { display:flex; flex-wrap:wrap; align-items:baseline; gap:4px; text-align:left; white-space:normal; overflow:visible; }
    .td-num::before { content:attr(data-label); font-family:"DM Sans",sans-serif; font-variant-numeric:normal; font-size:10.5px; font-weight:550; color:#819EAA; } .pts { display:none; }
    .stats { grid-template-columns:repeat(2, minmax(0,1fr)); } .semesters { grid-template-columns:1fr; } .sem-name { min-width:0; overflow-wrap:anywhere; }
    .loss { grid-template-columns:minmax(0,1fr) minmax(40px, auto) auto auto; gap:8px; } .loss-bar, .loss-pct { display:block; }
    .controls { flex-wrap:nowrap; overflow-x:auto; gap:8px; padding-bottom:2px; } .search { flex:1 1 170px; min-width:140px; } .chips { flex:none; flex-wrap:nowrap; } .chip { flex:none; white-space:nowrap; }
  }
  @media (max-width:420px) { .th-score, .td-score { width:54px; } .th-share, .td-share { width:48px; } .th-adds, .td-adds { width:42px; } .items { font-size:12px; } .pts { display:none; } }
</style>