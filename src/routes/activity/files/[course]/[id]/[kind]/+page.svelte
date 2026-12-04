<script lang="ts">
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
    type FilesDetail,
  } from "$lib/api";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { stripHtml, fmtBytes } from "$lib/format";
  import { completionMeta } from "$lib/activity";
  import ActivityHeader from "$lib/components/ActivityHeader.svelte";
  import FileList from "$lib/components/FileList.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Button from "$lib/components/Button.svelte";
  import Icon from "$lib/components/Icon.svelte";

  const courseid = $derived(Number(page.params.course));
  const cmid = $derived(Number(page.params.id));
  const kind = $derived(page.params.kind === "folder" ? "folder" : "resource");
  const course = $derived(coursesStore.byId(courseid));

  let detail = $state<FilesDetail | null>(null);
  let loading = $state(true);
  let error = $state("");

  /**
   * Completion from the course-wide read. `null` when that read has not
   * answered, failed, or omitted this activity because it is not visible to the
   * user; the module record in `detail` stands in.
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

  const totalBytes = $derived((detail?.files ?? []).reduce((n, f) => n + (f.filesize ?? 0), 0));

  /* --------------------------------------------------------- completion */

  /**
   * What this activity's completion hangs on, from `completiondata.details`.
   *
   * `completionview` is set by loading the activity page, so a visit can finish
   * it; `completionusegrade` / `completionpassgrade` cannot. `null` when Moodle
   * listed no rules, so the caller falls back to the tracking flags.
   */
  const rules = $derived.by((): CompletionRule[] | null => {
    const raw = detail?.module?.completiondata?.details;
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
   * `fetch_files` returns a fresh module record, so its `completiondata` is the
   * live state; the course-wide read adds `istrackeduser` and answers for
   * activities the module record omits. `module.completion` is the tracking
   * *mode* (0 none, 1 manual, 2 automatic) and is always sent, so it answers
   * "is this tracked" when neither carries the flags.
   */
  const facts = $derived.by(() => {
    const mod = detail?.module ?? null;
    const data = mod?.completiondata ?? null;
    return {
      state: courseComp?.state ?? data?.state ?? 0,
      hascompletion:
        courseComp?.hascompletion ??
        data?.hascompletion ??
        (mod?.completion === 1 || mod?.completion === 2),
      isautomatic: courseComp?.isautomatic ?? data?.isautomatic ?? mod?.completion === 2,
      // The module record does not carry `istrackeduser`; assuming tracked is
      // the honest default — the server has the final word anyway.
      istrackeduser: courseComp?.istrackeduser ?? true,
    };
  });

  /**
   * One source of truth for label and tone: `completionMeta`, never a payload.
   *
   * A restricted module gets no control at all: Moodle refuses the action for a
   * module the user cannot reach, and the restricted card below explains why
   * instead of offering a button that would be refused.
   */
  const comp = $derived(
    detail?.module?.uservisible === false ? null : completionMeta(facts)
  );
  /** Automatic completion is earned by the activity, so there is no toggle. */
  const automatic = $derived(facts.isautomatic);
  const done = $derived(comp?.label === "Done" || comp?.label === "Passed");
  const isViewComplete = $derived(canViewComplete || (!gradeOnly && automatic === true));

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
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();
      // The completion read is secondary: a failure there must not blank the
      // page, so it settles on its own and may leave `courseComp` null for the
      // module record to stand in.
      const completion = cached<{ statuses: ActivityCompletion[] }>({
        key: `completion:${courseid}`,
        ttl: TTL.contents,
        force,
        label: "Loading files…",
        fetcher: () => api.completion(courseid),
        onUpdate: apply,
      }).then(apply, () => apply(null));

      const next = await cached<FilesDetail>({
        key: `files:${kind}:${courseid}:${cmid}`,
        ttl: TTL.contents,
        force,
        label: "Loading files…",
        fetcher: () => api.files(courseid, cmid, kind),
        onUpdate: (d) => {
          if (current()) detail = d;
        },
      });
      if (!current()) return;
      detail = next;
      shell.setTitle(next.module?.name ?? "Files");

      await completion;
    } catch (e) {
      if (current()) error = String(e);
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
      // `forget` drops the memory and the disk copy; `invalidate` alone would
      // leave the six-hour entry in place, so the course list would read the
      // pre-toggle state back.
      await forget(`files:${kind}:${courseid}:${cmid}`);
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
   * a browser makes when the activity is opened, so it cannot be undone.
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
      if (state === 0 && viewed === false) {
        viewedNoCount = true;
        return;
      }
      await forget(`files:${kind}:${courseid}:${cmid}`);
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
   * Loads the files the URL points at.
   *
   * SvelteKit reuses this component when only the params change — resource to
   * resource, resource to folder, or another course's activity — and `onMount`
   * alone would leave the previous material's title, files and completion
   * state on screen. Every piece of per-activity state is cleared first.
   *
   * The session listener stays registered for the life of the component and
   * cannot go stale: a switch clears `needLogin` and `pending`, so nothing
   * queued for the previous material can replay against this one.
   */
  let loadedFor = "";
  $effect(() => {
    const key = `${courseid}/${cmid}/${kind}`;
    if (loadedFor === key) return;
    loadedFor = key;

    detail = null;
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
  {#if loading && !detail}
    <Skeleton block height={40} />
    <div class="sk"><Skeleton lines={4} /></div>
  {:else if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {:else if detail}
    <ActivityHeader
      {courseid}
      coursename={course?.fullname}
      modname={kind}
      title={detail.module?.name ?? "Files"}
      url={detail.module?.url}
      onopen={() => detail?.module?.url && api.openExternal(detail.module.url)}
    />

    {#if detail.module?.uservisible === false}
      <!-- A restricted material is refused by Moodle, not empty: without this
           card the page would report "no downloadable file" for a resource the
           user simply cannot open yet. No completion control either — the
           action would be refused. -->
      <div class="card alm-plate">
        <span class="ic info"><Icon name="info" size={22} /></span>
        <div class="body">
          <p class="why">
            This {kind === "folder" ? "folder" : "resource"} isn't available to you right now.
            It may be restricted by group, date, or a condition you still need to meet, so
            there is nothing to open here.
          </p>
        </div>
      </div>
    {:else}
      <!-- Completion sits between the header and the files, so a material that
           gates the next item is one click from starting the chain. Renderers
           only reach this point once the module is readable, so a restricted
           module never shows a control. -->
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

      <div class="meta-row">
        <Badge tone="info">{detail.files.length} file{detail.files.length === 1 ? "" : "s"}</Badge>
        {#if totalBytes > 0}
          <span class="mc mono">{fmtBytes(totalBytes)} total</span>
        {/if}
      </div>

      {#if stripHtml(detail.module?.description)}
        <p class="intro">{stripHtml(detail.module.description)}</p>
      {/if}

      {#key `${courseid}/${cmid}/${kind}`}
        <FileList
          files={detail.files}
          emptyMessage={kind === "folder"
            ? "This folder is empty."
            : "This resource has no downloadable file."}
        />
      {/key}
    {/if}
  {/if}
</div>

<style>
  .sk {
    margin-top: var(--sp-5);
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
  .intro {
    margin: 0 0 var(--sp-4);
    font-size: 13px;
    line-height: 1.65;
    color: var(--muted);
    max-width: 76ch;
  }

  /* ---------------------------------------------------------- restricted */

  /* Same shape as the unavailable card on the generic activity page: the
     material exists, the user just cannot open it yet. */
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
  .ic.info {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 15%, transparent);
  }
  .body {
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-3);
  }
  .why {
    margin: 0;
    font-size: 13px;
    line-height: 1.6;
    color: var(--muted);
    max-width: 62ch;
  }

  /* --------------------------------------------------------- completion */

  /* A single quiet row above the files: this control exists so a material can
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

  /* Below 560 the restricted card's 46px icon tile plus a 22px gap would leave
     the explanation 232px wide; the tile shrinks with the gutter. The sign-in
     strip stacks its buttons, and the completion toggle becomes a tap target.
     Which control is rendered does not change. */
  @media (max-width: 560px) {
    .card {
      gap: var(--sp-3);
      padding: var(--sp-4);
    }
    .ic {
      width: 36px;
      height: 36px;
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
