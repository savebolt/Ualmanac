<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { api, forget, type CourseModule, type CourseSection, type Deadline } from "$lib/api";
  import { coursesStore, loadCourseContents } from "$lib/courses.svelte";
  import { deadlinesStore } from "$lib/deadlines.svelte";
  import { shell } from "$lib/shell.svelte";
  import { fmtBytes, fmtDate, stripHtml } from "$lib/format";
  import { activityMeta, fileMeta, completionMeta } from "$lib/activity";
  import { activityHref, hasNativePage } from "$lib/activityRoutes";
  import { nav } from "$lib/nav.svelte";
  import { loadOpenSections, saveOpenSections } from "$lib/courseMemory";
  import { readUi, uiWriter, oneOf, isString } from "$lib/uiState";
  import { keys } from "$lib/memoryKeys";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import ProgressRing from "$lib/components/ProgressRing.svelte";
  import DeadlineItem from "$lib/components/DeadlineItem.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import MoodleHtml from "$lib/components/MoodleHtml.svelte";

  const id = $derived(Number(page.params.id));
  const course = $derived(coursesStore.byId(id));

  let sections = $state<CourseSection[]>([]);
  let loading = $state(true);
  let error = $state("");
  let openSections = $state<Set<number>>(new Set());
  // Per-row toggle state: the cmid in flight, and the last Moodle refusal.
  let markingId = $state<number | null>(null);
  let markError = $state("");
  /**
   * The course id the guard effect below has already reset and loaded for.
   * Reactive on purpose: the persistence effect above has to notice the reset
   * and only then start writing the new course's filter and search.
   */
  let loadedFor = $state(-1);
  // First paint only. SvelteKit reuses this component for another course id, so
  // the guard effect further down re-reads both per id it is asked to show.
  const initialId = Number(page.params.id);
  let filter = $state<"all" | "todo" | "files">(
    readUi(keys.courseFilter(initialId), "all", oneOf("all", "todo", "files"))
  );
  let query = $state(readUi(keys.courseQuery(initialId), "", isString));

  // The filter and the search belong to this course; keep them for next time.
  const persistFilter = $derived(uiWriter<"all" | "todo" | "files">(keys.courseFilter(id), "all"));
  const persistQuery = $derived(uiWriter<string>(keys.courseQuery(id), ""));
  $effect(() => {
    // Until the guard has run for this id, `filter` and `query` still hold the
    // previous course's choices; writing them here would seed this course's keys.
    if (loadedFor !== id) return;
    persistFilter(filter);
    persistQuery(query);
  });

  /* ------------------------------------------------------------ derived */

  const allModules = $derived(sections.flatMap((s) => s.modules ?? []));

  const stats = $derived({
    activities: allModules.length,
    files: allModules.reduce((n, m) => n + (m.contents?.length ?? 0), 0),
    // Only real completion counts; a failed attempt (state 3) was not done.
    done: allModules.filter((m) => isComplete(m.completiondata)).length,
    assignments: allModules.filter((m) => m.modname === "assign").length,
  });

  /** Completed means finished and passed — state 0 is open, 3 is failed. */
  function isComplete(data: { state?: number } | null | undefined): boolean {
    return data?.state === 1 || data?.state === 2;
  }

  /**
   * Whether Moodle already holds a completion for this row, for the toggle only.
   *
   * Unlike `isComplete`, a failed attempt (state 3) counts: it is recorded, so
   * the action offered is "mark as not done". `isComplete` stays the definition
   * of "done" used by the counts and the To-do filter.
   */
  function isMarked(data: { state?: number } | null | undefined): boolean {
    const state = data?.state;
    return state === 1 || state === 2 || state === 3;
  }

  const courseDeadlines = $derived(
    deadlinesStore.list.filter((d) => d.course?.id === id).sort((a, b) => a.timesort - b.timesort)
  );

  /** Sections after search + filter, with empty sections pruned. */
  const visible = $derived(
    sections
      .map((s) => ({
        ...s,
        modules: (s.modules ?? []).filter((m) => {
          // Untracked activities stay on the list — they are not "done".
          if (filter === "todo" && isComplete(m.completiondata)) return false;
          if (filter === "files" && !(m.contents && m.contents.length > 0)) return false;
          if (!query.trim()) return true;
          const q = query.toLowerCase();
          return (
            m.name.toLowerCase().includes(q) ||
            (m.contents ?? []).some((f) => (f.filename ?? "").toLowerCase().includes(q))
          );
        }),
      }))
      .filter((s) => s.modules.length > 0)
  );

  /* ------------------------------------------------------------ actions */

  async function load() {
    // A switch mid-flight must not land its sections in the new course; the
    // guard below and this token agree on which course is being shown.
    const courseid = id;
    loading = true;
    error = "";
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();
      if (deadlinesStore.list.length === 0) await deadlinesStore.load();
      const loaded = await loadCourseContents(courseid);
      if (courseid !== id) return;
      sections = loaded;
      openSections = resolveOpen(loaded, courseid);
    } catch (e) {
      if (courseid === id) error = String(e);
    } finally {
      if (courseid === id) loading = false;
    }
  }

  /**
   * Which sections to show expanded.
   *
   * First visit: the first section that has something in it, as before. Later
   * visits: whatever was left open, even if that is nothing at all. If every
   * remembered id has disappeared (course rebuilt by the lecturer), fall back
   * to the default instead of showing a wall of closed sections.
   */
  function resolveOpen(list: CourseSection[], courseid: number): Set<number> {
    const saved = loadOpenSections(courseid);
    if (saved === null) {
      const first = list.find((s) => (s.modules ?? []).length > 0) ?? list[0];
      return new Set(first ? [first.id] : []);
    }
    const live = new Set(list.map((s) => s.id));
    const kept = saved.filter((sid) => live.has(sid));
    if (kept.length === 0 && saved.length > 0) {
      const first = list.find((s) => (s.modules ?? []).length > 0) ?? list[0];
      return new Set(first ? [first.id] : []);
    }
    return new Set(kept);
  }

  function toggle(sectionId: number) {
    const next = new Set(openSections);
    if (next.has(sectionId)) next.delete(sectionId);
    else next.add(sectionId);
    openSections = next;
    saveOpenSections(id, next);
  }

  function openUrl(url?: string) {
    if (url) api.openExternal(url);
  }

  /** Native pages for the types we can render; everything else opens Moodle. */
  function openModule(m: { id: number; modname: string; url?: string }) {
    if (hasNativePage(m.modname)) {
      nav.go(activityHref(id, m as any));
    } else {
      openUrl(m.url);
    }
  }

  /**
   * Flips a manually tracked activity and patches the module in place, so the
   * list, the "completed" count and the To-do filter all follow without a
   * refetch. The row is replaced immutably; the cache is dropped anyway so a
   * revisit reads fresh.
   */
  async function toggleDone(m: CourseModule) {
    if (markingId !== null) return;
    const courseid = id;
    // The payload as it was, so a refusal can put it back exactly as it was.
    const before = m.completiondata ?? null;
    // State 3 is "complete, failed": still a completion, so the action on offer
    // is to clear it. Decided on state, never on the rendered label.
    const wasMarked = isMarked(before);
    markingId = m.id;
    markError = "";
    // Optimistic: the row, the completed count and the To-do filter all follow
    // without a refetch. Only `state` (and the time it was earned) changes — the
    // tracking flags stay whatever the server reported for this row.
    patchCompletion(m.id, {
      ...(before ?? {}),
      state: wasMarked ? 0 : 1,
      // Moodle timestamps are Unix seconds, like every other time field here.
      timecompleted: wasMarked ? undefined : Math.floor(Date.now() / 1000),
    });
    try {
      const { status } = await api.markActivityDone(m.id, !wasMarked);
      if (!status) {
        // Moodle answered without throwing but stored nothing: undo the patch
        // rather than keep a state the server does not have.
        patchCompletion(m.id, before);
        markError = wasMarked
          ? "Moodle did not clear this activity; it is still marked done."
          : "Moodle did not record this activity; it is still not marked done.";
        return;
      }
      // `forget` drops the disk copy too; `invalidate` alone would let the old
      // sections come back for the rest of the TTL. The course-wide completion
      // read is dropped for the same reason: activity pages read it first.
      await Promise.all([forget(`contents:${courseid}`), forget(`completion:${courseid}`)]);
    } catch (e) {
      // Moodle answers with `[cannotmanualctrack]` or similar; show it verbatim.
      patchCompletion(m.id, before);
      markError = String(e);
    } finally {
      markingId = null;
    }
  }

  /** Replaces one module's completion payload; the row object is never mutated. */
  function patchCompletion(cmid: number, data: CourseModule["completiondata"]) {
    sections = sections.map((s) => ({
      ...s,
      modules: (s.modules ?? []).map((x) => (x.id === cmid ? { ...x, completiondata: data } : x)),
    }));
  }

  onMount(() => {
    shell.register(load);
    return () => shell.unregister();
  });

  /**
   * Loads the course the URL points at, and reloads when SvelteKit reuses this
   * component for another one (`/courses/1` → `/courses/2`, or Back/Forward).
   *
   * `course` follows the param, so without this effect the header would name
   * the new course while the sections, the open set and the rows underneath
   * still belonged to the previous one. Everything per course is reset here.
   */
  $effect(() => {
    const courseid = id;
    if (loadedFor === courseid) return;
    loadedFor = courseid;

    // Nothing from the previous course may survive the switch. The scroll
    // offset is not here: it is kept by `nav`, keyed by URL.
    sections = [];
    openSections = new Set<number>();
    error = "";
    markError = "";
    markingId = null;
    loading = true;
    filter = readUi(keys.courseFilter(courseid), "all", oneOf("all", "todo", "files"));
    query = readUi(keys.courseQuery(courseid), "", isString);
    shell.setTitle(coursesStore.byId(courseid)?.fullname ?? "Course");
    void load();
  });

  $effect(() => {
    if (course) shell.setTitle(course.fullname);
  });
</script>

<div class="page">
  <nav class="crumbs">
    <a href="/courses">Courses</a>
    <Icon name="chevron-right" size={13} />
    <span class="truncate">{course?.shortname ?? course?.fullname ?? `#${id}`}</span>
  </nav>

  {#if error}
    <ErrorBanner message={error} onretry={load} ondismiss={() => (error = "")} />
  {/if}

  <!-- ---------------------------------------------------------- header -->
  {#if course}
    <header class="head">
      <div class="grow">
        <p class="eyebrow">Course folio</p>
        <h1>{course.fullname}</h1>
        <div class="hmeta">
          {#if course.coursecategory}<span>{course.coursecategory}</span>{/if}
          {#if course.shortname && course.shortname !== course.fullname}
            <span class="mono faint-code">{course.shortname}</span>
          {/if}
        </div>
        {#if stripHtml(course.summary)}
          <p class="summary">{stripHtml(course.summary)}</p>
        {/if}
      </div>

      <div class="aside">
        {#if course.hasprogress && typeof course.progress === "number"}
          <ProgressRing value={course.progress} size={64} stroke={5} label="Course progress" />
        {/if}
        {#if course.viewurl}
          <button class="openbtn" onclick={() => openUrl(course.viewurl)}>
            <Icon name="external" size={14} /> Open in Moodle
          </button>
        {/if}
      </div>
    </header>

    <!-- Concrete counts, not vague prose. -->
    {#if !loading && allModules.length > 0}
      <div class="counts">
        <span class="cnt"><b class="mono">{stats.activities}</b> activities</span>
        <span class="sep">·</span>
        <span class="cnt"><b class="mono">{stats.files}</b> files</span>
        {#if stats.assignments > 0}
          <span class="sep">·</span>
          <span class="cnt"><b class="mono">{stats.assignments}</b> assignments</span>
        {/if}
        {#if stats.done > 0}
          <span class="sep">·</span>
          <span class="cnt done"><b class="mono">{stats.done}</b> completed</span>
        {/if}
      </div>
    {/if}
  {/if}

  <div class="cols">
    {#if markError}
      <p class="markerr"><Icon name="alert" size={13} />{markError}</p>
    {/if}
    <!-- ------------------------------------------------------ materials -->
    <div class="main-col">
      {#if !loading && sections.length > 0}
        <div class="toolbar">
          <div class="search">
            <Icon name="search" size={15} />
            <input placeholder="Find an activity or file…" bind:value={query} aria-label="Search materials" />
            {#if query}
              <button class="clear" onclick={() => (query = "")} aria-label="Clear search">
                <Icon name="close" size={13} />
              </button>
            {/if}
          </div>
          <div class="chips">
            {#each [["all", "All"], ["todo", "To do"], ["files", "Files"]] as [val, label] (val)}
              <button class="chip" class:on={filter === val} onclick={() => (filter = val as typeof filter)}>
                {label}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      {#if loading}
        <div class="secs">
          {#each [1, 2, 3] as i (i)}
            <Skeleton block height={52} />
          {/each}
        </div>
      {:else if sections.length === 0}
        <EmptyState icon="book" title="No materials" message="This course has no visible sections." />
      {:else if visible.length === 0}
        <EmptyState
          icon="search"
          title="Nothing matches"
          message={query
            ? `No activity or file named "${query}".`
            : filter === "todo"
              ? "Every activity here is already complete."
              : "No activities in this course carry downloadable files."}
        />
      {:else}
        <div class="secs">
          {#each visible as s (s.id)}
            {@const total = (s.modules ?? []).length}
            <section class="sec alm-plate alm-plate--quiet" class:open={openSections.has(s.id)}>
              <button class="sec-head" onclick={() => toggle(s.id)} aria-expanded={openSections.has(s.id)}>
                <span class="chev" class:open={openSections.has(s.id)}>
                  <Icon name="chevron-right" size={15} />
                </span>
                <span class="sec-name">{s.name || `Section ${s.section}`}</span>
                <span class="sec-count mono">{total}</span>
              </button>

              {#if openSections.has(s.id)}
                <ul class="mods">
                  {#each s.modules as m (m.id)}
                    {@const meta = activityMeta(m.modname)}
                    {@const comp = completionMeta(m.completiondata)}
                    {#if m.modname === "label"}
                      {#if m.description}
                        <li class="mod label">
                          <MoodleHtml html={m.description} files={m.contents ?? []} base={m.url} />
                        </li>
                      {/if}
                    {:else}
                      <li class="mod">
                        <!-- One visual line: the open target holds icon + name +
                             chevron, and the metadata sits directly under it as a
                             sibling. The toggle cannot nest inside a <button>, so
                             it lives in that sibling row and is laid out by flex. -->
                        <div class="mod-head">
                          <button class="mod-main" onclick={() => openModule(m)}>
                            <span class="micon {meta.tone}">
                              <Icon name={meta.icon} size={15} />
                            </span>
                            <span class="mname">{m.name}</span>
                            {#if hasNativePage(m.modname)}
                              <span class="mgo native"><Icon name="chevron-right" size={14} /></span>
                            {:else if m.url}
                              <span class="mgo"><Icon name="external" size={13} /></span>
                            {/if}
                          </button>
                          <div class="msub">
                            <span class="mtype">{meta.label}</span>
                            {#if m.contents && m.contents.length > 0}
                              <span class="mdot">·</span>
                              <span class="mono">
                                {m.contents.length} file{m.contents.length > 1 ? "s" : ""}
                              </span>
                            {/if}
                            {#if comp}
                              <span class="mdot">·</span>
                              {#if comp.manual}
                                <button
                                  class="mcomp t-{comp.tone}"
                                  class:busy={markingId === m.id}
                                  disabled={markingId !== null}
                                  aria-label={`Mark ${m.name} as ${isMarked(m.completiondata) ? "not done" : "done"}`}
                                  onclick={() => toggleDone(m)}
                                >
                                  <Icon name={comp.icon} size={11} />{comp.label}
                                </button>
                              {:else}
                                <span class="mcomp t-{comp.tone}">
                                  <Icon name={comp.icon} size={11} />{comp.label}
                                </span>
                              {/if}
                            {/if}
                          </div>
                        </div>

                        {#if m.contents && m.contents.length > 0}
                          <ul class="files">
                            {#each m.contents as f, i (i)}
                              {@const fm = fileMeta(f.mimetype, f.filename)}
                              <li>
                                <button class="file" onclick={() => openUrl(f.fileurl)} disabled={!f.fileurl}>
                                  <span class="ficon {fm.tone}"><Icon name={fm.icon} size={13} /></span>
                                  <span class="truncate fname">{f.filename ?? "file"}</span>
                                  {#if f.filesize}<span class="fs mono">{fmtBytes(f.filesize)}</span>{/if}
                                </button>
                              </li>
                            {/each}
                          </ul>
                        {/if}
                      </li>
                    {/if}
                  {/each}
                </ul>
              {/if}
            </section>
          {/each}
        </div>
      {/if}
    </div>

    <!-- --------------------------------------------------------- rail -->
    <aside class="rail-col">
      {#if courseDeadlines.length > 0}
        <div class="panel alm-plate">
          <h2 class="ph">
            <Icon name="calendar" size={14} variant="seafoam" /> Deadlines
            <span class="pc mono">{courseDeadlines.length}</span>
          </h2>
          <div class="dls">
            {#each courseDeadlines.slice(0, 6) as d (d.id)}
              <DeadlineItem deadline={d} tone="accent" compact />
            {/each}
          </div>
        </div>
      {/if}

      {#if course}
        <div class="panel alm-plate alm-plate--quiet">
          <h2 class="ph"><Icon name="info" size={14} variant="seafoam" /> Course</h2>
          <dl class="facts">
            {#if course.startdate && course.startdate > 0}
              <dt>Starts</dt>
              <dd class="mono">{fmtDate(course.startdate)}</dd>
            {/if}
            {#if course.enddate && course.enddate > 0}
              <dt>Ends</dt>
              <dd class="mono">{fmtDate(course.enddate)}</dd>
            {/if}
            <dt>Course ID</dt>
            <dd class="mono">{course.id}</dd>
            {#if course.isfavourite}
              <dt>Favourite</dt>
              <dd><Badge tone="accent">Starred</Badge></dd>
            {/if}
          </dl>
        </div>
      {/if}
    </aside>
  </div>
</div>

<style>
  .crumbs {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--faint);
    margin-bottom: var(--sp-4);
    min-width: 0;
  }
  .crumbs a {
    color: var(--muted);
    text-decoration: none;
  }
  .crumbs a:hover {
    color: var(--accent);
  }

  .head {
    display: flex;
    gap: var(--sp-5);
    align-items: flex-start;
    margin-bottom: var(--sp-3);
  }
  .head h1 {
    font-size: 22px;
    line-height: 1.3;
  }
  .hmeta {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    flex-wrap: wrap;
    margin-top: 5px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .faint-code {
    font-size: 10.5px;
    color: var(--faint);
    max-width: 46ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .summary {
    margin: var(--sp-3) 0 0;
    font-size: 13px;
    line-height: 1.6;
    color: var(--muted);
    max-width: 72ch;
  }
  .aside {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-3);
    flex: none;
  }
  .openbtn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 12px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    font-weight: 550;
    cursor: pointer;
    white-space: nowrap;
  }
  .openbtn:hover {
    color: var(--accent);
    border-color: var(--accent);
  }

  .counts {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    font-size: 12px;
    color: var(--muted);
    margin-bottom: var(--sp-5);
  }
  .cnt b {
    color: var(--text-strong);
    font-weight: 700;
  }
  .cnt.done b {
    color: var(--success);
  }
  .sep {
    color: var(--faint);
  }

  .cols {
    display: grid;
    grid-template-columns: 1fr minmax(240px, 300px);
    gap: var(--sp-5);
    align-items: start;
  }
  .main-col {
    min-width: 0;
  }

  .toolbar {
    display: flex;
    gap: var(--sp-3);
    flex-wrap: wrap;
    margin-bottom: var(--sp-4);
  }
  .search {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex: 1;
    min-width: 200px;
    padding: 0 12px;
    height: 36px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    color: var(--faint);
    transition: border-color var(--t-fast);
  }
  .search:focus-within {
    border-color: var(--accent);
  }
  .search input {
    flex: 1;
    border: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    font-size: 13px;
    outline: none;
    min-width: 0;
  }
  .search input::placeholder {
    color: var(--faint);
  }
  .clear {
    display: grid;
    place-items: center;
    border: none;
    background: transparent;
    color: var(--faint);
    cursor: pointer;
    padding: 3px;
    border-radius: var(--r-sm);
  }
  .clear:hover {
    color: var(--text);
  }
  .chips {
    display: flex;
    gap: 6px;
  }
  .chip {
    padding: 7px 11px;
    border-radius: 1px;
    border: 1px solid rgba(80,176,176,0.24);
    background: #001030;
    color: var(--muted);
    font: inherit;
    font-size: 10.5px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    cursor: pointer;
    transition:
      border-color var(--t-fast),
      color var(--t-fast),
      background var(--t-fast);
  }
  .chip:hover {
    border-color: var(--border-strong);
    color: var(--text);
  }
  .chip.on {
    border-color: #007A9A;
    background: rgba(0,122,154,0.18);
    color: var(--color-seafoam, #50B0B0);
    box-shadow: inset 0 0 0 1px rgba(80,176,176,.08);
  }

  .secs {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .sec {
    overflow: hidden;
  }
  .sec::after { opacity: 0.26; }
  .sec.open { border-color: rgba(0,152,192,0.5); }
  .sec-head {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    padding: 13px 16px;
    border: none;
    background: transparent;
    color: var(--text-strong);
    font: inherit;
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.08rem;
    font-weight: 600;
    cursor: pointer;
    text-align: left;
  }
  .sec-head:hover {
    background: #001E50;
  }
  .chev {
    display: grid;
    place-items: center;
    color: var(--color-seafoam, #50B0B0);
    transition: transform var(--t-fast);
  }
  .chev.open {
    transform: rotate(90deg);
  }
  .sec-name {
    flex: 1;
    min-width: 0;
  }
  .sec-count {
    font-size: 9.5px;
    color: var(--muted);
    background: #001030;
    padding: 1px 6px;
    border: 1px solid rgba(80,176,176,0.24);
    border-radius: 1px;
  }

  .mods {
    list-style: none;
    margin: 0;
    padding: 0 8px 8px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .mod {
    border-radius: var(--r-sm);
    /* Positioned only as the anchor for the 44px marker hit area on mobile:
       the hit area is a ::before on the toggle itself, and `overflow: hidden`
       would clip it, so the row does not clip. */
    position: relative;
  }
  /* A label is a note between activities, not an activity: no chip, no row. */
  .mod.label {
    padding: 4px 12px 8px;
  }
  .mod.label :global(.md) {
    font-size: 13px;
    color: var(--muted);
  }
  .mod-main {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    /* 9px top / 3px bottom: the 9px bottom is taken back by the sub-line's
       -6px top margin, so the row keeps its old height. */
    padding: 9px 10px 3px;
    border: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    cursor: pointer;
    text-align: left;
    border-radius: var(--r-sm);
  }
  .mod-main:hover:not(:disabled) {
    background: var(--panel-2);
  }
  .mod-main:disabled {
    cursor: default;
  }
  /* The open target spans the row; the sub-line carries the marker as a
     sibling, so neither button nests inside the other. The only positioned
     ancestor is `.mod` (see its rule), which also contains the sub-line. */
  .mod-head {
    min-width: 0;
  }
  /* The open target's text is a single line; it truncates inside the row. */
  .mname {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Type-coloured glyph chip: the fastest way to scan a long list. */
  .micon {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: 1px;
    flex: none;
    background: #001030;
    border: 1px solid rgba(80,176,176,0.18);
    color: var(--muted);
  }
  .micon.warn {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 15%, transparent);
  }
  .micon.danger {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 15%, transparent);
  }
  .micon.success {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 15%, transparent);
  }
  .micon.info {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 15%, transparent);
  }
  .micon.accent {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 15%, transparent);
  }

  /* Sub-line: type · file count · completion marker, a flex sibling of the
     open button. Indented 50px = icon 28 + gap 12 + button padding 10, so it
     starts under the name. Negative top margin pulls it tight to the name
     (the button's own bottom padding is 9px; -6px leaves 3px), which keeps
     the row at its previous height now that this line is in normal flow. */
  .msub {
    display: flex;
    align-items: center;
    gap: 5px;
    margin: -6px 0 0 50px;
    padding-right: 10px;
    font-size: 10.5px;
    line-height: 1.35;
    color: var(--faint);
  }
  .mtype {
    color: var(--muted);
  }
  .mdot {
    opacity: 0.6;
  }
  .mcomp {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
    white-space: nowrap;
    color: var(--muted);
  }
  /* SVG carries explicit width/height, so flex:none is enough. */
  .mcomp :global(svg) {
    flex: none;
  }
  .mcomp.t-success {
    color: var(--success);
  }
  .mcomp.t-danger {
    color: var(--danger);
  }
  .mcomp.t-muted {
    color: var(--faint);
  }
  /* Only manual rows are buttons, so only they read as one. */
  button.mcomp {
    position: relative;
    margin: -7px 0;
    padding: 7px 0;
    border: none;
    background: none;
    font: inherit;
    font-size: inherit;
    color: inherit;
    cursor: pointer;
    text-decoration: underline;
    text-decoration-style: dotted;
    text-decoration-color: color-mix(in srgb, currentColor 45%, transparent);
    text-underline-offset: 2px;
  }
  button.mcomp:hover:not(:disabled) {
    text-decoration-style: solid;
  }
  button.mcomp:disabled {
    cursor: default;
    opacity: 0.5;
  }
  button.mcomp.busy {
    opacity: 0.6;
  }
  .markerr {
    display: flex;
    align-items: center;
    gap: 6px;
    grid-column: 1 / -1;
    margin: 0 0 var(--sp-3);
    padding: 8px 12px;
    border: 1px solid var(--danger);
    border-radius: var(--r-sm);
    background: color-mix(in srgb, var(--danger) 10%, transparent);
    color: var(--danger);
    font-size: 12px;
  }
  .mgo {
    color: var(--faint);
    flex: none;
    opacity: 0;
    transition: opacity var(--t-fast);
  }  .mgo.native {
    opacity: 0.5;
    color: var(--accent);
  }
  .mod-main:hover .mgo {
    opacity: 1;
  }

  .files {
    list-style: none;
    margin: 0 0 4px;
    padding: 0 0 0 41px;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .file {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    width: 100%;
    padding: 5px 8px;
    border: none;
    background: transparent;
    color: var(--muted);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    border-radius: var(--r-sm);
    text-align: left;
  }
  .file:hover:not(:disabled) {
    background: var(--panel-2);
    color: var(--accent);
  }
  .ficon {
    display: grid;
    place-items: center;
    flex: none;
    color: var(--faint);
  }
  .ficon.danger {
    color: var(--danger);
  }
  .ficon.accent {
    color: var(--accent);
  }
  .ficon.info {
    color: var(--info);
  }
  .ficon.success {
    color: var(--success);
  }
  .ficon.warn {
    color: var(--warn);
  }
  .fname {
    flex: 1;
    min-width: 0;
  }
  .fs {
    margin-left: auto;
    font-size: 10.5px;
    color: var(--faint);
    flex: none;
  }

  /* ------------------------------------------------------------ rail */
  .rail-col {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    position: sticky;
    top: var(--sp-4);
  }
  .panel {
    padding: var(--sp-4);
  }
  .panel::after { opacity: 0.28; }
  .ph {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 12px;
    padding-bottom: 8px;
    border-bottom: 1px solid rgba(80,176,176,0.16);
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.05rem;
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0;
    color: var(--text-strong);
  }
  .ph :global(svg) { color: var(--color-seafoam, #50B0B0); }
  .pc {
    margin-left: auto;
    padding: 1px 6px;
    border: 1px solid rgba(80,176,176,0.22);
    border-radius: 1px;
    background: #001030;
    font-size: 9.5px;
    color: var(--muted);
  }
  .dls {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .facts {
    position: relative;
    z-index: 1;
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 7px var(--sp-3);
    margin: 0;
    font-size: 12px;
  }
  .facts dt {
    color: var(--faint);
  }
  .facts dd {
    margin: 0;
    color: var(--text);
    text-align: right;
  }

  @media (max-width: 940px) {
    .cols {
      grid-template-columns: 1fr;
    }
    .rail-col {
      position: static;
    }
  }
  @media (max-width: 700px) {
    .head {
      flex-direction: column-reverse;
      align-items: flex-start;
    }
    .aside {
      flex-direction: row;
    }
    /* Still a 10.5px text button, but a thumb-sized hit area. */
    button.mcomp::before {
      content: "";
      position: absolute;
      inset: 50% 0 auto;
      height: 44px;
      transform: translateY(-50%);
    }
  }
</style>
