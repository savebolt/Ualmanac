<script lang="ts">
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { page } from "$app/state";
  import {
    api,
    cached,
    forget,
    invalidate,
    TTL,
    type ActivityCompletion,
    type CompletionRule,
    type ForumDetail,
    type ForumPost,
  } from "$lib/api";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { fmtDateTime, personName, stripHtml } from "$lib/format";
  import { completionMeta } from "$lib/activity";
  import { readUi, uiWriter, isNullableInt } from "$lib/uiState";
  import { keys } from "$lib/memoryKeys";
  import ActivityHeader from "$lib/components/ActivityHeader.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Button from "$lib/components/Button.svelte";
  import Icon from "$lib/components/Icon.svelte";

  const courseid = $derived(Number(page.params.course));
  const cmid = $derived(Number(page.params.id));
  const course = $derived(coursesStore.byId(courseid));

  let detail = $state<ForumDetail | null>(null);
  let loading = $state(true);
  let error = $state("");

  let openId = $state<number | null>(null);
  let posts = $state<ForumPost[]>([]);
  let postsLoading = $state(false);
  /**
   * Failure of the discussion read, kept apart from `error`: one thread that
   * refuses to load must not replace the whole forum with a banner.
   */
  let postsError = $state("");

  /**
   * Completion from the course-wide read. `null` means the read has not
   * answered, failed, or omitted this activity because it is not visible to the
   * user; the module record stands in below.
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
  /** The action that answered `needs_login`, replayed after sign-in. */
  let pending = $state<null | { kind: "manual"; completed: boolean } | { kind: "view" }>(null);

  /** Which discussion is open is a view choice, so it is remembered. */
  const openKey = $derived(keys.forumOpen(courseid, cmid));
  const persistOpen = $derived(uiWriter<number | null>(openKey, null));
  /**
   * True until the first successful load has had a chance to restore the open
   * discussion. Without it the effect below would write `null` on mount and
   * erase the saved value before the forum arrives.
   */
  let restoring = $state(true);
  $effect(() => {
    if (restoring) return;
    persistOpen(openId);
  });

  /** Moodle uses `discussion` as the real id on some responses. */
  const didOf = (d: { id: number; discussion?: number }) => d.discussion ?? d.id;

  const forum = $derived(detail?.forum);
  const mod = $derived(detail?.module);
  const discussions = $derived(detail?.discussions ?? []);

  const view = $derived({
    name: forum?.name ?? mod?.name ?? "Forum",
    intro: forum?.intro ?? mod?.description ?? "",
    type: forum?.type ?? "",
    restricted: !forum,
    availability: mod?.availabilityinfo ?? "",
  });

  /* --------------------------------------------------------- completion */

  /**
   * What this forum's completion hangs on, from `completiondata.details`.
   *
   * `completionview` means loading the forum counts as a visit, so the page can
   * satisfy it; `completionusegrade` / `completionpassgrade` need a grade that
   * only the activity itself can supply. `null` when Moodle listed no rules, so
   * the caller falls back to the shape of the tracking flags.
   */
  const rules = $derived.by((): CompletionRule[] | null => {
    const raw = mod?.completiondata?.details;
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
   * restricted forum has no row there and `courseComp` is `null`. The module
   * record is always present, but its `completiondata` may lag behind `state`.
   * `module.completion` is the tracking *mode* (0 none, 1 manual, 2 automatic)
   * and is always sent, so it answers "is this tracked" when neither carries
   * the flags.
   */
  const facts = $derived.by(() => {
    const data = mod?.completiondata ?? null;
    return {
      state: courseComp?.state ?? data?.state ?? 0,
      hascompletion:
        courseComp?.hascompletion ?? data?.hascompletion ?? (mod?.completion === 1 || mod?.completion === 2),
      isautomatic: courseComp?.isautomatic ?? data?.isautomatic ?? mod?.completion === 2,
      // The module record does not carry `istrackeduser`; the course-wide row
      // does but is absent for restricted activities. Assuming tracked is the
      // honest default: the server has the final word, and a wrong guess
      // surfaces as Moodle's own error rather than a hidden control.
      istrackeduser: courseComp?.istrackeduser ?? true,
    };
  });

  /**
   * One source of truth for label and tone: `completionMeta`, never a payload.
   *
   * A forum Moodle did not hand back gets no control at all: the action would
   * be refused for a module the user cannot reach, and the notice above already
   * explains why there is nothing to do.
   */
  const comp = $derived(
    view.restricted || mod?.uservisible === false ? null : completionMeta(facts)
  );
  /** Automatic completion is earned by the activity, so there is no toggle. */
  const automatic = $derived(facts.isautomatic);
  const done = $derived(comp?.label === "Done" || comp?.label === "Passed");
  const isViewComplete = $derived(canViewComplete || (!gradeOnly && automatic === true));

  async function load(force = false) {
    loading = true;
    error = "";
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();
      // The completion read is secondary: a failure there must not blank the
      // page, so it settles on its own and may leave `courseComp` null for the
      // module record to stand in.
      const completion = cached<{ statuses: ActivityCompletion[] }>({
        key: `completion:${courseid}`,
        ttl: TTL.contents,
        force,
        label: "Loading forum…",
        fetcher: () => api.completion(courseid),
        onUpdate: (d) => setCompletion(d),
      }).then(setCompletion, () => setCompletion(null));

      detail = await cached<ForumDetail>({
        key: `forum:${courseid}:${cmid}`,
        ttl: TTL.contents,
        force,
        label: "Loading forum…",
        fetcher: () => api.forum(courseid, cmid),
        onUpdate: (d) => (detail = d),
      });
      shell.setTitle(detail.forum?.name ?? detail.module?.name ?? "Forum");
      restoreOpen(detail);
      restoring = false;

      await completion;
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  function setCompletion(data: { statuses: ActivityCompletion[] } | null) {
    courseComp = data?.statuses.find((s) => s.cmid === cmid) ?? null;
  }

  /**
   * Flips a manually tracked forum, then re-reads both sources so the state
   * shown is the server's, not a guess.
   */
  async function markDone(completed: boolean) {
    if (busy !== null) return;
    busy = "manual";
    markError = "";
    needsBrowser = false;
    viewedNoCount = false;
    needLogin = false;
    try {
      await api.markActivityDone(cmid, completed);
      invalidate(`forum:${courseid}:${cmid}`);
      invalidate(`contents:${courseid}`);
      // `invalidate` only drops the memory copy; the disk entry would still
      // look fresh and be served before the server's answer.
      await forget(`forum:${courseid}:${cmid}`);
      await forget(`contents:${courseid}`);
      await load(true);
    } catch (e) {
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
      busy = null;
    }
  }

  /**
   * The visit that completes a view-tracked forum. This is the same request a
   * browser makes when the forum is opened, so it cannot be undone.
   */
  async function markViewed() {
    if (busy !== null) return;
    busy = "view";
    markError = "";
    needsBrowser = false;
    viewedNoCount = false;
    needLogin = false;
    try {
      const res = await api.markActivityViewed(courseid, cmid);
      // `viewed` is additive beside `state` in the Rust payload; the declared
      // type predates it, so the optional field is read here instead.
      const { state, viewed } = res as { state: number; viewed?: boolean };
      // The load went through, but completion did not move: the request is
      // spent, so say so plainly instead of reloading for an unchanged state.
      if (state === 0 && viewed === false) {
        viewedNoCount = true;
        return;
      }
      invalidate(`forum:${courseid}:${cmid}`);
      invalidate(`contents:${courseid}`);
      await forget(`forum:${courseid}:${cmid}`);
      await forget(`contents:${courseid}`);
      await load(true);
    } catch (e) {
      const msg = String(e);
      // Mobile holds no browser session in-process; the phone has to open the
      // forum itself, so this is a direction, not a failure.
      if (msg.includes("view_requires_browser")) {
        needsBrowser = true;
      } else if (msg.includes("needs_login")) {
        pending = { kind: "view" };
        needLogin = true;
      } else {
        markError = msg;
      }
    } finally {
      busy = null;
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

  async function openDiscussion(id: number) {
    if (openId === id) {
      openId = null;
      return;
    }
    openId = id;
    await loadPosts(id);
  }

  /** The post read for whichever discussion is expanded. */
  async function loadPosts(id: number) {
    posts = [];
    postsError = "";
    postsLoading = true;
    try {
      posts = await api.discussionPosts(id);
    } catch (e) {
      // Scoped to the thread: a discussion Moodle refuses must not take the
      // forum down with it.
      postsError = String(e);
    } finally {
      postsLoading = false;
    }
  }

  /**
   * Re-opens the discussion the student left expanded. Posts only live in this
   * component, so the fetch is repeated; an id that no longer exists is ignored
   * instead of turning into an error banner over the whole forum.
   */
  function restoreOpen(d: ForumDetail) {
    if (openId !== null) return;
    const saved = readUi(openKey, null, isNullableInt);
    if (saved === null) return;
    if (!(d.discussions ?? []).some((x) => didOf(x) === saved)) return;
    void openDiscussion(saved);
  }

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

  /**
   * Loads the forum the URL points at, and reloads when SvelteKit reuses this
   * component for another forum (Back/Forward between two forums).
   */
  let loadedFor = "";
  $effect(() => {
    const key = `${courseid}/${cmid}`;
    if (loadedFor === key) return;
    loadedFor = key;

    detail = null;
    error = "";
    openId = null;
    posts = [];
    postsError = "";
    postsLoading = false;
    restoring = true;
    // The panel's state belongs to the forum it was shown for, so a reused
    // component must not carry a pending action into the next one.
    courseComp = null;
    busy = null;
    markError = "";
    needsBrowser = false;
    viewedNoCount = false;
    needLogin = false;
    pending = null;
    void load();
  });
</script>

<div class="page">
  {#if loading && !detail}
    <Skeleton block height={40} />
    <div class="sk"><Skeleton lines={5} /></div>
  {:else if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {:else if detail}
    <ActivityHeader
      {courseid}
      coursename={course?.fullname}
      modname="forum"
      title={view.name}
      url={detail.module?.url}
      onopen={() => detail?.module?.url && api.openExternal(detail.module.url)}
    />

    <!-- Completion sits between the header and the threads, so a forum that
         gates the next item is one click from starting the chain. A restricted
         forum gets no control: Moodle refuses it and the notice below explains
         why there is nothing to do. -->
    {#if comp}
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
              <span class="note">Completes when this forum is graded.</span>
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

    {#if view.restricted}
      <div class="notice">
        <Icon name="info" size={15} />
        <div class="nbody">
          <p class="nt">Limited access</p>
          <p class="nb">
            {#if view.availability}
              {@html view.availability}
            {:else}
              Moodle didn't return this forum's details.
            {/if}
          </p>
        </div>
      </div>
    {/if}

    {#if stripHtml(view.intro)}
      <p class="intro">{stripHtml(view.intro)}</p>
    {/if}

    <div class="meta-row">
      {#if view.type}<Badge tone="neutral">{view.type}</Badge>{/if}
      {#if !view.restricted}
        <span class="mc mono">{discussions.length} discussions</span>
        {#if forum?.istracked}<span class="mc">· tracking</span>{/if}
      {/if}
    </div>

    <!-- The restricted notice above is the whole story: listing "no
         discussions" under "limited access" would claim two contradictory
         things at once. -->
    {#if !view.restricted}
      {#if discussions.length === 0}
        <EmptyState
          icon="inbox"
          title="No discussions yet"
          message="This forum has no threads. Open it in Moodle if you need to start one."
        />
      {:else}
        <ul class="discs">
          {#each discussions as d (d.id)}
            {@const did = d.discussion ?? d.id}
            <li class="disc" class:open={openId === did}>
              <button class="dhead" onclick={() => openDiscussion(did)} aria-expanded={openId === did}>
                <span class="chev" class:on={openId === did}><Icon name="chevron-right" size={15} /></span>
                <span class="dbody">
                  <span class="dname">{d.name}</span>
                  <span class="dmeta mono">
                    {#if personName(d.userfullname)}{personName(d.userfullname)}{/if}
                    {#if d.created} · {fmtDateTime(d.created)}{/if}
                  </span>
                </span>
                <span class="dcount mono">{d.numreplies ?? 0}</span>
              </button>

              {#if openId === did}
                <div class="posts">
                  {#if postsLoading}
                    <Skeleton lines={4} />
                  {:else if postsError}
                    <ErrorBanner
                      message={postsError}
                      onretry={() => {
                        if (openId !== null) void loadPosts(openId);
                      }}
                      ondismiss={() => (postsError = "")}
                    />
                  {:else if posts.length === 0}
                    <p class="none">No posts to show.</p>
                  {:else}
                    {#each posts as p, i (p.id)}
                      <article class="post alm-row" class:root={i === 0}>
                        <header class="phead">
                          <span class="pav" aria-hidden="true">
                            {personName(p.userfullname, "?").slice(0, 1).toUpperCase()}
                          </span>
                          <span class="pwho">
                            <span class="pname">{personName(p.userfullname, "Unknown")}</span>
                            <span class="ptime mono">
                              {#if p.created}{fmtDateTime(p.created)}{/if}
                            </span>
                          </span>
                        </header>
                        {#if p.subject && i > 0}
                          <p class="psubj">{p.subject}</p>
                        {/if}
                        <p class="pmsg">{stripHtml(p.message)}</p>
                      </article>
                    {/each}
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .sk {
    margin-top: var(--sp-5);
  }
  .notice {
    display: flex;
    gap: var(--sp-3);
    padding: 12px 14px;
    margin-bottom: var(--sp-4);
    border-radius: var(--r-md);
    border: 1px solid color-mix(in srgb, var(--warn) 40%, transparent);
    background: color-mix(in srgb, var(--warn) 10%, transparent);
    color: var(--text);
  }
  .notice :global(svg) {
    color: var(--warn);
    flex: none;
    margin-top: 1px;
  }
  .nt {
    margin: 0 0 2px;
    font-size: 12.5px;
    font-weight: 650;
    color: var(--warn);
  }
  .nb {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--muted);
    overflow-wrap: anywhere;
  }
  /* A flex child defaults to `min-width: auto`, so Moodle's availability list
     would widen the notice instead of wrapping inside it. */
  .nbody {
    min-width: 0;
  }
  .nb :global(ul) {
    margin: 4px 0 0;
    padding-left: 18px;
  }
  .nb :global(strong) {
    color: var(--text);
  }
  .intro {
    margin: 0 0 var(--sp-3);
    font-size: 13px;
    line-height: 1.65;
    color: var(--muted);
    max-width: 76ch;
  }
  .meta-row {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    flex-wrap: wrap;
    margin-bottom: var(--sp-4);
    font-size: 11.5px;
    color: var(--faint);
  }
  .mc {
    font-size: 11px;
  }

  .discs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }
  .disc {
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--panel);
    overflow: hidden;
  }
  .disc.open {
    border-color: var(--border-strong);
  }
  .dhead {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    padding: 12px 14px;
    border: none;
    background: transparent;
    color: var(--text);
    font: inherit;
    cursor: pointer;
    text-align: left;
  }
  .dhead:hover {
    background: var(--panel-2);
  }
  .chev {
    display: grid;
    place-items: center;
    color: var(--faint);
    transition: transform var(--t-fast);
    flex: none;
  }
  .chev.on {
    transform: rotate(90deg);
  }
  .dbody {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .dname {
    font-size: 13.5px;
    font-weight: 600;
    color: var(--text-strong);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dmeta {
    font-size: 10.5px;
    color: var(--faint);
  }
  .dcount {
    flex: none;
    font-size: 11px;
    color: var(--faint);
    background: var(--panel-2);
    padding: 1px 8px;
    border-radius: var(--r-full);
  }

  .posts {
    padding: 6px 14px 14px 38px;
    border-top: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .post {
    padding: 12px 14px;
  }
  .post:last-child {
    padding-bottom: 12px;
  }
  .phead {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-bottom: 6px;
  }
  .pav {
    display: grid;
    place-items: center;
    width: 25px;
    height: 25px;
    border-radius: 1px;
    border: 1px solid rgba(80,176,176,0.28);
    background: var(--color-bg-deep, #001030);
    color: var(--color-seafoam, #50B0B0);
    font-size: 11px;
    font-weight: 700;
    flex: none;
  }
  .pwho {
    display: flex;
    flex-direction: column;
    gap: 0;
  }
  .pname {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-strong);
  }
  .ptime {
    font-size: 10px;
    color: var(--faint);
  }
  .psubj {
    margin: 0 0 4px;
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1rem;
    font-weight: 600;
    color: var(--color-text-primary, #F2F0E8);
  }
  .pmsg {
    margin: 0;
    font-size: 13px;
    line-height: 1.65;
    color: var(--text);
    white-space: pre-wrap;
    /* `pre-wrap` keeps a pasted URL on one line; without this it escapes the
       card instead of wrapping. */
    overflow-wrap: anywhere;
  }
  .none {
    margin: 0;
    font-size: 12.5px;
    color: var(--faint);
  }

  /* --------------------------------------------------------- completion */

  /* A single quiet row above the threads: this control exists so a forum can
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

  /* Below 560 the thread body loses its 38px left indent: that indent exists to
     line posts up under the chevron on a wide list, and on a phone it is a
     fifth of the reading column. The discussion title gets a second line rather
     than an ellipsis, and the completion row's action takes the full width.
     Only sizing — the panel's branches are untouched. */
  @media (max-width: 560px) {
    .dhead {
      gap: var(--sp-2);
      padding: 11px 12px;
      min-height: var(--tap, 44px);
    }
    .dname {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .dmeta {
      overflow-wrap: anywhere;
    }
    .posts {
      padding: 4px 12px 12px;
    }
    .pwho {
      min-width: 0;
    }
    .pname {
      overflow-wrap: anywhere;
    }
    .pav {
      width: 22px;
      height: 22px;
    }
    .notice {
      gap: var(--sp-2);
      padding: 10px 12px;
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
      text-align: left;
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
