<script lang="ts">
  /**
   * Reader for the activity types that have no dedicated page.
   *
   * `page` renders its body in-app, `url` shows the target before handing it to
   * the browser, and `label` renders its note. Everything else (attendance,
   * googlemeet, …) keeps the original explain-and-leave card.
   */
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { page } from "$app/state";
  import {
    api,
    cached,
    forget,
    TTL,
    type ActivityCompletion,
    type CompletionRule,
    type CourseModule,
    type MoodleLink,
    type MoodlePage,
  } from "$lib/api";
  import { coursesStore, loadCourseContents } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { activityMeta, completionMeta } from "$lib/activity";
  import { stripHtml } from "$lib/format";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Button from "$lib/components/Button.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import MoodleHtml from "$lib/components/MoodleHtml.svelte";

  const courseid = $derived(Number(page.params.course));
  const cmid = $derived(Number(page.params.id));
  const course = $derived(coursesStore.byId(courseid));

  let module = $state<CourseModule | null>(null);
  let doc = $state<MoodlePage | null>(null);
  let link = $state<MoodleLink | null>(null);
  let loading = $state(true);
  let error = $state("");

  /**
   * Completion from the course-wide read.
   *
   * `null` means the read has not answered yet, failed, or omitted this activity
   * because it is not visible to the user. The module record stands in below —
   * see `facts`.
   */
  let courseComp = $state<ActivityCompletion | null>(null);
  /** The completion action in flight: the `manual` toggle or a `view` visit. */
  let busy = $state<null | "manual" | "view">(null);
  let markError = $state("");
  /** Set when this platform cannot make the visit itself (mobile). */
  let needsBrowser = $state(false);
  /**
   * The visit landed but Moodle does not count the activity as complete. Not a
   * failure: the page opened, the tracking rule just is not a view.
   */
  let viewedNoCount = $state(false);
  /** Set when an action needs a Moodle browser session before it can run. */
  let needLogin = $state(false);
  /**
   * The action that answered `needs_login`, kept whole so the retry after
   * sign-in repeats exactly the same request.
   */
  let pending = $state<null | { kind: "manual"; completed: boolean } | { kind: "view" }>(null);

  const meta = $derived(activityMeta(module?.modname ?? ""));

  /* --------------------------------------------------------- completion */

  /**
   * What this activity's completion hangs on, from `completiondata.details`.
   *
   * A rule name is the only evidence that a particular action would complete
   * the activity: `completionview` is set by loading the page, while
   * `completionusegrade` / `completionpassgrade` need a submission or a grade,
   * which a visit cannot supply. `null` when Moodle listed no rules, so the
   * caller falls back to the shape of the tracking flags.
   *
   * `CourseModule.completiondata` types the fields the course list reads and
   * stops short of `details`, so the array is narrowed here instead of widening
   * the shared type for one page.
   */
  const rules = $derived.by((): CompletionRule[] | null => {
    const raw = (module?.completiondata as { details?: CompletionRule[] } | null | undefined)
      ?.details;
    if (!Array.isArray(raw) || raw.length === 0) return null;
    return raw;
  });
  const canViewComplete = $derived(
    rules !== null && rules.some((r) => r.rulename === "completionview")
  );
  const gradeOnly = $derived(
    rules !== null &&
      rules.every((r) => r.rulename === "completionusegrade" || r.rulename === "completionpassgrade")
  );

  /**
   * Completion facts, composed because neither read is complete on its own.
   *
   * The course-wide read skips activities the user cannot access yet, so a
   * restricted activity has no row there and `courseComp` is `null`. The module
   * record is always present, but its `completiondata` may lag behind `state`.
   *
   * `module.completion` is the tracking *mode* (0 none, 1 manual, 2 automatic)
   * and is always sent, so it answers "is this tracked" even when the
   * course-wide read omits the row.
   */
  const facts = $derived.by(() => {
    const mod = module;
    const data = mod?.completiondata ?? null;
    return {
      state: courseComp?.state ?? data?.state ?? 0,
      // The module record's own flags answer when the course-wide row is
      // missing; the tracking mode answers when the record carries neither.
      hascompletion:
        courseComp?.hascompletion ??
        data?.hascompletion ??
        (mod?.completion === 1 || mod?.completion === 2),
      isautomatic: courseComp?.isautomatic ?? data?.isautomatic ?? mod?.completion === 2,
      // The module record does not carry `istrackeduser`; the course-wide row
      // does but is absent for restricted activities. Assuming tracked is the
      // honest default: the server has the final word, and a wrong guess
      // surfaces as Moodle's own error rather than a hidden control.
      istrackeduser: courseComp?.istrackeduser ?? true,
    };
  });

  /** One source of truth for label and tone: `completionMeta`, never a payload. */
  const comp = $derived(completionMeta(facts));
  /** Tracked at all — untracked activities (`completion === 0`) get nothing. */
  const tracked = $derived(!!comp);
  /** Automatic completion is earned by the activity, so there is no toggle. */
  const automatic = $derived(facts.isautomatic);
  const done = $derived(comp?.label === "Done" || comp?.label === "Passed");
  const isViewComplete = $derived(canViewComplete || (!gradeOnly && automatic === true));

  function hostOf(url?: string): string {
    if (!url) return "";
    try {
      return new URL(url).host;
    } catch {
      return "";
    }
  }

  async function load(force = false) {
    // A response for an activity the URL has already left must not paint the
    // page: `loadedFor` changes the moment the route params do.
    const key = loadedFor;
    const current = () => loadedFor === key;
    const apply = (data: { statuses: ActivityCompletion[] } | null) => {
      if (current()) courseComp = data?.statuses.find((s) => s.cmid === cmid) ?? null;
    };
    loading = true;
    error = "";
    module = null;
    doc = null;
    link = null;
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();
      // The completion read is secondary: a failure there must not blank the
      // page, so it settles on its own and may leave `courseComp` null for the
      // module record to stand in.
      const completion = cached<{ statuses: ActivityCompletion[] }>({
        key: `completion:${courseid}`,
        ttl: TTL.contents,
        force,
        label: "Loading activity…",
        fetcher: () => api.completion(courseid),
        onUpdate: apply,
      }).then(apply, () => apply(null));

      const sections = await loadCourseContents(courseid);
      if (!current()) return;

      let hit: CourseModule | null = null;
      for (const s of sections) {
        const found = (s.modules ?? []).find((m) => m.id === cmid);
        if (found) {
          hit = found;
          break;
        }
      }
      if (!hit) {
        module = null;
        return;
      }

      module = hit;
      shell.setTitle(hit.name);

      // A restricted module has no payload to fetch: Moodle omits it from the
      // mod_* listing entirely, so asking would only produce a fake error.
      if (hit.uservisible === false) return;

      if (hit.modname === "page") {
        const next = (await api.page(courseid, cmid)).page;
        if (!current()) return;
        doc = next;
      } else if (hit.modname === "url") {
        const next = (await api.link(courseid, cmid)).url;
        if (!current()) return;
        link = next;
      }

      await completion;
    } catch (e) {
      if (current()) error = String(e || "Could not load this activity.");
    } finally {
      if (current()) loading = false;
    }
  }

  /**
   * Flips a manually tracked activity, then re-reads both sources so the state
   * shown is the server's, not a guess.
   */
  async function markDone(completed: boolean) {
    if (busy !== null) return;
    const key = loadedFor;
    const current = () => loadedFor === key;
    busy = "manual";
    markError = "";
    needsBrowser = false;
    viewedNoCount = false;
    needLogin = false;
    try {
      await api.markActivityDone(cmid, completed);
      // The module record comes from `contents`: `forget` drops both the memory
      // and the disk copy, so the course list cannot serve the pre-toggle state
      // for the rest of the six-hour TTL.
      await forget(`contents:${courseid}`);
      if (current()) await load(true);
    } catch (e) {
      if (!current()) return;
      const msg = String(e);
      // The manual toggle is a web-service call, so it normally needs no
      // browser. A `needs_login` here means the token itself is gone; anything
      // else — `cannotmanualctrack` and the like — is Moodle's own refusal.
      if (msg.includes("needs_login")) {
        pending = { kind: "manual", completed };
        needLogin = true;
      } else {
        markError = msg;
      }
    } finally {
      if (current()) busy = null;
    }
  }

  /**
   * The visit that completes a view-tracked activity. This is the same request
   * a browser makes when the activity is opened, so it cannot be undone — the
   * only outcome is "now complete", and the page reloads to show it.
   */
  async function markViewed() {
    if (busy !== null) return;
    const key = loadedFor;
    const current = () => loadedFor === key;
    busy = "view";
    markError = "";
    needsBrowser = false;
    viewedNoCount = false;
    needLogin = false;
    try {
      const res = await api.markActivityViewed(courseid, cmid);
      if (!current()) return;
      // `viewed` is additive beside `state` in the Rust payload; the declared
      // type predates it, so the optional field is read here instead.
      const { state, viewed } = res as { state: number; viewed?: boolean };
      // The load went through, but completion did not move: the request is
      // spent, so say so plainly instead of reloading for an unchanged state.
      if (state === 0 && viewed === false) {
        viewedNoCount = true;
        return;
      }
      await forget(`contents:${courseid}`);
      if (current()) await load(true);
    } catch (e) {
      if (!current()) return;
      const msg = String(e);
      // Mobile holds no browser session in-process; the phone has to open the
      // activity itself, so this is a direction, not a failure.
      if (msg.includes("view_requires_browser")) {
        needsBrowser = true;
      } else if (msg.includes("needs_login")) {
        pending = { kind: "view" };
        needLogin = true;
      } else {
        markError = msg;
      }
    } finally {
      if (current()) busy = null;
    }
  }

  /** Opens the login window; the pending action runs once the session lands. */
  async function signIn() {
    markError = "";
    try {
      await api.openWebSession();
    } catch (e) {
      markError = String(e);
    }
  }

  /** Repeats whatever answered `needs_login`, once a session exists. */
  function retryPending() {
    const intent = pending;
    pending = null;
    needLogin = false;
    if (!intent) return;
    if (intent.kind === "manual") void markDone(intent.completed);
    else void markViewed();
  }

  /**
   * Loads the activity the URL points at.
   *
   * SvelteKit reuses this component when only the params change, which happens
   * when Back/Forward moves between two activities (or an activity of another
   * course). Without this effect the page would keep showing the previous
   * activity's body, completion state and confirmations.
   *
   * The session listener stays registered for the life of the component and
   * cannot go stale: a switch clears `needLogin` and `pending`, so nothing
   * queued for the previous activity can replay against this one.
   */
  let loadedFor = "";
  $effect(() => {
    const key = `${courseid}/${cmid}`;
    if (loadedFor === key) return;
    loadedFor = key;

    module = null;
    doc = null;
    link = null;
    courseComp = null;
    loading = true;
    error = "";
    busy = null;
    markError = "";
    needsBrowser = false;
    viewedNoCount = false;
    needLogin = false;
    pending = null;

    void load();
  });

  onMount(() => {
    shell.register(() => load(true));
    // Registered once, at mount: the retry reads `pending` when the window
    // reports a session, so the handler never goes stale.
    let off: (() => void) | undefined;
    let gone = false;
    listen("web-session-ready", () => {
      if (needLogin) retryPending();
    }).then((fn) => {
      if (gone) fn();
      else off = fn;
    });
    return () => {
      gone = true;
      off?.();
      shell.unregister();
    };
  });
</script>

<div class="page">
  {#if loading}
    <Skeleton block height={40} />
    <div class="sk"><Skeleton lines={3} /></div>
  {:else}
    <nav class="crumbs">
      <a href="/courses">Courses</a>
      <Icon name="chevron-right" size={13} />
      <a href="/courses/{courseid}" class="truncate">{course?.fullname ?? `Course ${courseid}`}</a>
    </nav>

    {#if error}
      <ErrorBanner message={error} onretry={load} />
    {:else if !module}
      <p class="nf">Activity not found in this course.</p>
    {:else if module.uservisible === false}
      <div class="card alm-plate">
        <span class="ic info"><Icon name="info" size={22} /></span>
        <div class="body">
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <h1>{module.name}</h1>
          <p class="why">
            This activity isn't available to you right now. It may be restricted by
            group, date, or a condition you still need to meet, so there is nothing
            to open here.
          </p>
        </div>
      </div>
    {:else if module.modname === "page" && doc}
      <header class="head">
        <Badge tone={meta.tone}>{meta.label}</Badge>
        <h1>{module.name}</h1>
      </header>
      {@render completionControl()}
      <article class="surface doc">
        {#if doc.intro}
          <div class="intro">
            <MoodleHtml html={doc.intro} files={module.contents ?? []} base={module.url} />
          </div>
        {/if}
        <MoodleHtml html={doc.content} files={module.contents ?? []} base={module.url} />
      </article>
    {:else if module.modname === "url" && link}
      {@const target = link.externalurl ?? ""}
      <div class="card alm-plate">
        <span class="ic accent"><Icon name="link" size={22} /></span>
        <div class="body">
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <h1>{module.name}</h1>
          {#if stripHtml(link.intro ?? module.description)}
            <p class="desc">{stripHtml(link.intro ?? module.description)}</p>
          {/if}
          {#if target}
            <p class="target">
              {#if hostOf(target)}<span class="host mono">{hostOf(target)}</span>{/if}
              <span class="url mono">{target}</span>
            </p>
            <Button variant="primary" onclick={() => api.openExternal(target)}>
              <Icon name="external" size={15} /> Open in browser
            </Button>
          {/if}
          <p class="why">The link points outside Moodle, so it opens in your browser.</p>
        </div>
      </div>
      {@render completionControl()}
    {:else if module.modname === "label" && module.description}
      <article class="surface doc">
        <MoodleHtml html={module.description} files={module.contents ?? []} base={module.url} />
      </article>
    {:else}
      {@const openUrl = module.url}
      <div class="card alm-plate">
        <span class="ic {meta.tone}"><Icon name={meta.icon} size={22} /></span>
        <div class="body">
          <Badge tone={meta.tone}>{meta.label}</Badge>
          <h1>{module.name}</h1>
          {#if stripHtml(module.description)}
            <p class="desc">{stripHtml(module.description)}</p>
          {/if}
          <p class="why">
            {meta.label} activities don't expose a readable API, so this one has to open
            in Moodle itself.
          </p>
          {#if openUrl}
            <Button variant="primary" onclick={() => api.openExternal(openUrl)}>
              <Icon name="external" size={15} /> Open in Moodle
            </Button>
          {/if}
        </div>
      </div>
      {@render completionControl()}
    {/if}
  {/if}
</div>

{#snippet completionControl()}
  {#if comp}
    <!-- Above the body, so a material that gates the next item is one click
         from starting the chain. Rendered only from branches that already
         established the module is open: a restricted module is refused by
         Moodle, and its own card says so. -->
    <section class="comp" aria-label="Completion">
      <div class="comp-row">
        {#if automatic === false}
          <button
            class="toggle t-{comp.tone}"
            class:busy={busy === "manual"}
            disabled={busy !== null}
            aria-pressed={done}
            onclick={() => markDone(!done)}
          >
            <Icon name={comp.icon} size={12} />
            {done ? "Mark as not done" : "Mark as done"}
          </button>
        {:else}
          <span class="state t-{comp.tone}">
            <Icon name={comp.icon} size={13} /> {comp.label}
          </span>
          {#if done}
            <span class="note">Completed. There is nothing left to do here.</span>
          {:else if isViewComplete}
            <Button variant="primary" size="sm" disabled={busy !== null} onclick={markViewed}>
              <Icon name={busy === "view" ? "refresh" : "check"} size={13} /> Mark as done
            </Button>
          {:else if gradeOnly}
            <span class="note">Completes when this activity is graded.</span>
          {:else}
            <span class="note">Completes when you finish this activity in Moodle.</span>
          {/if}
        {/if}
      </div>

      {#if needsBrowser}
        <p class="note">Open this activity in your browser to complete it.</p>
      {/if}
      {#if viewedNoCount}
        <p class="note">Opened. Moodle still does not count this as complete.</p>
      {/if}
      {#if markError}
        <p class="err">{markError}</p>
      {/if}
      {#if needLogin}
        <div class="confirm login" role="alertdialog" aria-label="Sign in to Moodle">
          <p class="ct">
            This runs through Moodle's own pages, which need a browser session.
            Sign in; the action runs as soon as the window closes.
          </p>
          <div class="cacts">
            <Button
              variant="ghost"
              size="sm"
              onclick={() => {
                needLogin = false;
                pending = null;
              }}
            >
              Not now
            </Button>
            <Button variant="primary" size="sm" disabled={busy !== null} onclick={signIn}>
              Sign in
            </Button>
          </div>
        </div>
      {/if}
    </section>
  {/if}
{/snippet}

<style>
  .sk {
    margin-top: var(--sp-5);
  }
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
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    margin-bottom: var(--sp-4);
  }
  .head h1 {
    font-size: 26px;
    line-height: 1.25;
    max-width: 70ch;
  }

  .doc {
    padding: var(--sp-6);
    overflow-wrap: anywhere;
  }
  .intro {
    margin-bottom: var(--sp-4);
    padding-bottom: var(--sp-4);
    border-bottom: 1px solid var(--border);
  }

  .card {
    display: flex;
    gap: var(--sp-4);
    padding: var(--sp-5);
    align-items: flex-start;
  }
  .card::after { opacity: 0.28; }
  .ic {
    display: grid;
    place-items: center;
    width: 46px;
    height: 46px;
    border-radius: 1px;
    background: var(--color-bg-deep, #001030);
    border: 1px solid rgba(80,176,176,0.28);
    box-shadow: inset 0 0 0 2px rgba(80,176,176,0.04);
    color: var(--muted);
    flex: none;
    transform: rotate(45deg);
  }
  .ic :global(svg) { transform: rotate(-45deg); }
  .ic.accent {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 15%, transparent);
  }
  .ic.info {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 15%, transparent);
  }
  .ic.success {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 15%, transparent);
  }
  .ic.warn {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 15%, transparent);
  }
  .ic.danger {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 15%, transparent);
  }

  .body {
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-3);
  }
  h1 {
    font-size: 20px;
    line-height: 1.3;
  }
  .desc {
    margin: 0;
    font-size: 13px;
    line-height: 1.65;
    color: var(--muted);
    max-width: 68ch;
  }
  .why {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--faint);
    max-width: 62ch;
  }

  /* The address is evidence, so it stays selectable and monospaced. */
  .target {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0;
    max-width: 100%;
  }
  .host {
    font-size: 10.5px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--faint);
  }
  .url {
    font-size: 12.5px;
    color: var(--text);
    overflow-wrap: anywhere;
  }

  .nf {
    font-size: 13px;
    color: var(--muted);
  }

  /* --------------------------------------------------------- completion */

  /* A single quiet row above the body: this control exists so a material can
     unlock what follows it, not so the page becomes a task tracker. */
  .comp {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    margin-bottom: var(--sp-4);
    padding: 10px 14px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--panel);
  }
  .comp-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    flex-wrap: wrap;
  }
  .toggle,
  .state {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 12px;
    font-weight: 600;
  }
  .state {
    color: var(--muted);
  }
  .toggle {
    padding: 4px 10px;
    border: 1px solid var(--border);
    border-radius: var(--r-full);
    background: var(--panel-2);
    color: var(--muted);
    font-family: inherit;
    cursor: pointer;
  }
  .toggle:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--accent) 40%, transparent);
    color: var(--accent);
  }
  .toggle:disabled {
    cursor: default;
    opacity: 0.65;
  }
  .toggle.busy {
    opacity: 0.75;
  }
  .t-success {
    color: var(--success);
  }
  .t-danger {
    color: var(--danger);
  }
  .t-muted,
  .t-neutral {
    color: var(--muted);
  }
  .note {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.55;
    color: var(--muted);
  }
  .err {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.55;
    color: var(--danger);
    overflow-wrap: anywhere;
  }

  /* Same shape as the sign-in strip in SubmitPanel: a session prompt, not a
     failure, so it takes the accent rather than the warn tone. */
  .confirm.login {
    align-self: stretch;
    padding: 10px 12px;
    border: 1px solid color-mix(in srgb, var(--accent) 40%, var(--border));
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--accent) 7%, transparent);
  }
  .ct {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.6;
    color: var(--text);
  }
  .cacts {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }

  /* Below 560 the document body is the whole screen: a 30px gutter inside it
     would leave a text column of 272px. The icon card beside the title also
     costs more than it earns on a phone — the badge already names the type —
     so it moves above the body instead of shrinking the heading. */
  @media (max-width: 560px) {
    .doc {
      padding: var(--sp-4);
    }
    .card {
      flex-direction: column;
      gap: var(--sp-3);
      padding: var(--sp-4);
    }
    .head h1 {
      font-size: 21px;
    }
    .comp {
      align-items: stretch;
      padding: 10px 12px;
    }
    .comp-row {
      gap: var(--sp-2);
    }
    .toggle {
      min-height: var(--tap, 44px);
      padding: 4px 12px;
    }
    .comp-row :global(.btn) {
      width: 100%;
      min-height: var(--tap, 44px);
      justify-content: center;
    }
    .cacts {
      flex-direction: column-reverse;
      align-items: stretch;
    }
    .cacts :global(.btn) {
      width: 100%;
      min-height: var(--tap, 44px);
      justify-content: center;
    }
  }
</style>