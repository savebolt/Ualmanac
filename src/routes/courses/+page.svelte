<script lang="ts">
  import { onMount } from "svelte";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { readUi, uiWriter, oneOf, isBoolean, isString } from "$lib/uiState";
  import { takeIntent } from "$lib/viewIntent";
  import { keys } from "$lib/memoryKeys";
  import { parseCourse, termSortValue } from "$lib/format";
  import CourseCard from "$lib/components/CourseCard.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Icon from "$lib/components/Icon.svelte";

  let query = $state(readUi(keys.coursesQuery, "", isString));
  const sortGuard = oneOf("name", "progress", "recent");
  // A dashboard statistic can arrive with the sort it counted already chosen;
  // the intent is read once, then `persistSort` remembers the result.
  let sort = $state<"name" | "progress" | "recent">(
    takeIntent("courses")?.sort ?? readUi(keys.coursesSort, "name", sortGuard)
  );
  let onlyActive = $state(readUi(keys.coursesOnlyActive, false, isBoolean));
  let groupByTerm = $state(readUi(keys.coursesGroupByTerm, true, isBoolean));
  let error = $state("");

  // The list keeps the view the student chose, even after leaving the page.
  const persistQuery = uiWriter<string>(keys.coursesQuery, "");
  const persistSort = uiWriter<"name" | "progress" | "recent">(keys.coursesSort, "name");
  const persistOnlyActive = uiWriter<boolean>(keys.coursesOnlyActive, false);
  const persistGroupByTerm = uiWriter<boolean>(keys.coursesGroupByTerm, true);
  $effect(() => {
    persistQuery(query);
    persistSort(sort);
    persistOnlyActive(onlyActive);
    persistGroupByTerm(groupByTerm);
  });

  type Row = { course: (typeof coursesStore.list)[number]; parsed: ReturnType<typeof parseCourse> };

  const filtered = $derived(
    coursesStore.list
      .map((course) => ({ course, parsed: parseCourse(course.fullname) }))
      .filter(({ course, parsed }) => {
        if (onlyActive && !(course.hasprogress && (course.progress ?? 0) > 0)) return false;
        if (!query.trim()) return true;
        const q = query.toLowerCase();
        return (
          course.fullname.toLowerCase().includes(q) ||
          course.shortname?.toLowerCase().includes(q) ||
          course.coursecategory?.toLowerCase().includes(q) ||
          parsed.name.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (sort === "progress") return (b.course.progress ?? 0) - (a.course.progress ?? 0);
        if (sort === "recent") return (b.course.startdate ?? 0) - (a.course.startdate ?? 0);
        return a.parsed.name.localeCompare(b.parsed.name);
      })
  );

  /** Semester buckets, newest term first. */
  const groups = $derived.by(() => {
    const map = new Map<string, { label: string; weight: number; rows: Row[] }>();
    for (const row of filtered) {
      const { termKey, termLabel } = row.parsed;
      const existing = map.get(termKey);
      if (existing) existing.rows.push(row);
      else
        map.set(termKey, {
          label: termLabel,
          weight: termSortValue(row.parsed),
          rows: [row],
        });
    }
    return [...map.values()].sort((a, b) => b.weight - a.weight);
  });

  const currentTerm = $derived(groups[0]?.label ?? null);

  async function load(force = false) {
    error = "";
    try {
      await coursesStore.load(force);
    } catch (e) {
      error = String(e);
    }
  }

  onMount(() => {
    shell.setTitle("Courses");
    shell.register(() => load(true));
    load();
    return () => shell.unregister();
  });
</script>

<div class="page">
  <div class="page-head">
    <div>
      <p class="eyebrow">Course catalogue</p>
      <h1>Courses</h1>
      <p class="sub">
        {coursesStore.list.length} enrolled
        {#if currentTerm}· current term <strong>{currentTerm}</strong>{/if}
        {#if filtered.length !== coursesStore.list.length}· {filtered.length} shown{/if}
      </p>
    </div>
  </div>

  {#if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {/if}

  <div class="controls">
    <div class="search">
      <Icon name="search" size={15} />
      <input placeholder="Search courses…" bind:value={query} aria-label="Search courses" />
      {#if query}
        <button class="clear" onclick={() => (query = "")} aria-label="Clear search">
          <Icon name="close" size={13} />
        </button>
      {/if}
    </div>

    <div class="chips">
      <button class="chip" class:on={groupByTerm} onclick={() => (groupByTerm = !groupByTerm)}>
        By semester
      </button>
      <button class="chip" class:on={onlyActive} onclick={() => (onlyActive = !onlyActive)}>
        In progress
      </button>
      {#each [["name", "A–Z"], ["progress", "Progress"], ["recent", "Recent"]] as [val, label] (val)}
        <button class="chip" class:on={sort === val} onclick={() => (sort = val as typeof sort)}>
          {label}
        </button>
      {/each}
    </div>
  </div>

  {#if coursesStore.loading && !coursesStore.loadedOnce}
    <div class="grid">
      {#each [1, 2, 3, 4, 5, 6] as i (i)}<Skeleton block height={168} />{/each}
    </div>
  {:else if filtered.length === 0}
    <EmptyState
      icon="search"
      title="No courses match"
      message={query ? `Nothing found for "${query}".` : "No courses in this filter."}
    />
  {:else if groupByTerm}
    <div class="terms">
      {#each groups as g (g.label)}
        <section>
          <div class="term-head">
            <span class="term-name">{g.label}</span>
            <span class="term-count mono">{g.rows.length}</span>
            <span class="rule"></span>
          </div>
          <div class="grid">
            {#each g.rows as { course } (course.id)}
              <CourseCard {course} />
            {/each}
          </div>
        </section>
      {/each}
    </div>
  {:else}
    <div class="grid">
      {#each filtered as { course } (course.id)}
        <CourseCard {course} />
      {/each}
    </div>
  {/if}
</div>

<style>
  .controls { display:flex; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:18px; }
  .search { display:flex; align-items:center; gap:8px; flex:1; min-width:220px; padding:0 14px; height:40px; background:#001030; border:1px solid rgba(128,192,176,.34); border-radius:1px; box-shadow:inset 0 0 0 1px rgba(1,16,48,.7); color:#5A7A88; transition:border-color 140ms ease; }
  .search:focus-within { border-color:#0098C0; box-shadow:inset 0 0 0 1px rgba(0,152,192,.14); }
  .search input { flex:1; border:none; background:transparent; color:#F2F0E8; font:inherit; font-size:13.5px; outline:none; min-width:0; font-family:"DM Sans",sans-serif; }
  .search input::placeholder { color:#5A7A88; }
  .clear { display:grid; place-items:center; border:none; background:transparent; color:#5A7A88; cursor:pointer; padding:3px; border-radius:1px; } .clear:hover { color:#F2F0E8; }
  .chips { display:flex; gap:6px; flex-wrap:wrap; }
  .chip { padding:8px 12px; border-radius:1px; border:1px solid rgba(80,176,176,0.24); background:#001030; color:#819EAA; font:inherit; font-size:0.68rem; font-weight:600; letter-spacing:0.09em; text-transform:uppercase; cursor:pointer; transition:border-color 140ms ease, color 140ms ease, background 140ms ease; font-family:"DM Sans",sans-serif; }
  .chip:hover { border-color:#0098C0; color:#F2F0E8; }
  .chip.on { border-color:#007A9A; background:rgba(0,122,154,0.18); color:#50B0B0; box-shadow:inset 0 0 0 1px rgba(80,176,176,.08); }
  .chip.on::before { content:"✦"; margin-right:5px; color:#80C0B0; font-size:.6rem; vertical-align:1px; }
  .terms { display:flex; flex-direction:column; gap:30px; }
  .term-head { display:flex; align-items:center; gap:10px; margin-bottom:12px; padding-bottom:6px; border-bottom:1px solid rgba(80,176,176,.12); }
  .term-head::before { content:""; width:9px; height:9px; background:#50B0B0; clip-path:polygon(50% 0,59% 41%,100% 50%,59% 59%,50% 100%,41% 59%,0 50%,41% 41%); flex:none; }
  .term-name { font-family:"Cormorant Garamond",serif; font-size:1.18rem; font-weight:600; text-transform:none; letter-spacing:-0.01em; color:#F2F0E8; white-space:nowrap; }
  .term-count { font-size:9.5px; color:#819EAA; background:#001030; border:1px solid rgba(80,176,176,0.24); padding:1px 6px; border-radius:1px; flex:none; font-family:"JetBrains Mono",monospace; }
  .rule { flex:1; height:1px; background:linear-gradient(90deg,rgba(80,176,176,0.20),transparent); }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(290px,1fr)); gap:12px; }
  @media (max-width:560px) { .controls { gap:8px; margin-bottom:12px; } .search { min-width:0; flex:1 1 100%; height:44px; } .chips { flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; padding-bottom:2px; width:100%; } .chips::-webkit-scrollbar { display:none; } .chip { flex:none; min-height:44px; } .grid { grid-template-columns:minmax(0,1fr); } .terms { gap:20px; } .term-name { white-space:normal; overflow-wrap:anywhere; } }
</style>
