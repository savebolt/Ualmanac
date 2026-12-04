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
    type AssignmentDetail,
    type CompletionRule,
    type ModuleRef,
  } from "$lib/api";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { fmtDateTime, fmtDate } from "$lib/format";
  import { countdown } from "$lib/deadlines.svelte";
  import { completionMeta } from "$lib/activity";
  import { renderMoodleHtml } from "$lib/moodleHtml";
  import ActivityHeader from "$lib/components/ActivityHeader.svelte";
  import FileList from "$lib/components/FileList.svelte";
  import MoodleHtml from "$lib/components/MoodleHtml.svelte";
  import SubmitPanel from "$lib/components/SubmitPanel.svelte";
  import AssignmentComments from "$lib/components/AssignmentComments.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Button from "$lib/components/Button.svelte";
  import Icon from "$lib/components/Icon.svelte";

  const courseid = $derived(Number(page.params.course));
  const cmid = $derived(Number(page.params.id));
  const course = $derived(coursesStore.byId(courseid));

  let detail = $state<AssignmentDetail | null>(null);
  let loading = $state(true);
  let error = $state("");

  /**
   * Completion from the course-wide read: the only source that carries the
   * user's state for every accessible activity.
   *
   * `null` means the read has not answered yet, failed, or omitted this
   * activity because it is not visible to the user. In all three cases the
   * module record stands in below — see `facts`.
   */
  let courseComp = $state<ActivityCompletion | null>(null);
  /** The completion action in flight: `manual` toggle or a `view` visit. */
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
   * sign-in repeats exactly the same request — including the argument of the
   * manual toggle.
   */
  let pending = $state<null | { kind: "manual"; completed: boolean } | { kind: "view" }>(null);

  const a = $derived(detail?.assignment);
  const st = $derived(detail?.status?.lastattempt);
  const now = $derived(Date.now());

  /**
   * Moodle hides assignments you can't submit from `mod_assign_get_assignments`,
   * but the course-module record still carries the dates. Normalise both shapes
   * into one view model so the page never renders blank.
   */
  const view = $derived.by(() => {
    const mod = detail?.module as ModuleRef | null | undefined;
    let custom: Record<string, string> = {};
    try {
      custom = JSON.parse((mod as { customdata?: string } | undefined)?.customdata ?? "{}");
    } catch {
      custom = {};
    }
    const dateFor = (label: string): number | undefined => {
      const hit = (mod?.dates ?? []).find((d) =>
        (d.label ?? "").toLowerCase().startsWith(label.toLowerCase())
      );
      return hit?.timestamp;
    };
    const num = (v?: string) => (v ? Number(v) : undefined);

    return {
      name: a?.name ?? mod?.name ?? "Assignment",
      intro: a?.intro ?? "",
      files: [...(a?.introfiles ?? []), ...(a?.introattachments ?? [])],
      opens: a?.allowsubmissionsfromdate || num(custom.allowsubmissionsfromdate) || dateFor("Opened"),
      due: a?.duedate || num(custom.duedate) || dateFor("Due"),
      cutoff: a?.cutoffdate || num(custom.cutoffdate),
      grade: a?.grade,
      team: a?.teamsubmission,
      blind: a?.blindmarking,
      reopen: a?.attemptreopenmethod,
      // True when Moodle withheld the full record.
      restricted: !a,
      availability: mod?.availabilityinfo ?? "",
      visible: mod?.uservisible !== false,
    };
  });

  /** Submission state, derived from the several flags Moodle sets. */
  const submitState = $derived.by(() => {
    if (!st) return { label: "Unknown", tone: "neutral" as const, icon: "circle" as const };
    if (st.graded) return { label: "Graded", tone: "success" as const, icon: "check-circle" as const };
    if (st.submission?.status === "submitted")
      return { label: "Submitted", tone: "accent" as const, icon: "check-circle" as const };
    if (st.locked) return { label: "Locked", tone: "muted" as const, icon: "circle" as const };
    if (st.cansubmit) return { label: "Not submitted", tone: "warn" as const, icon: "circle" as const };
    return { label: "No submission", tone: "neutral" as const, icon: "circle" as const };
  });

  const dueTone = $derived.by(() => {
    if (!view.due) return "neutral" as const;
    const diff = view.due * 1000 - now;
    if (diff < 0) return "danger" as const;
    if (diff < 86_400_000) return "warn" as const;
    return "accent" as const;
  });

  const attachments = $derived(view.files);

  /**
   * Instructions are Moodle HTML; sanitised once here only to decide whether
   * there is anything to render (the component sanitises and renders it).
   */
  const introHtml = $derived(renderMoodleHtml(view.intro, view.files, detail?.module?.url));

  /**
   * Submission comments are a submission plugin, not a page-level feature:
   * without the plugin row there is no thread to show, and the submission id is
   * the itemid every comment call is keyed on.
   */
  const submissionid = $derived(st?.submission?.id);
  const hasComments = $derived(
    !!submissionid && (st?.submission?.plugins ?? []).some((p) => p.type === "comments")
  );
  /** Reading stays open; writing follows the same flags the submission does. */
  const canComment = $derived(
    st?.locked !== true && st?.graded !== true && st?.submissionsenabled !== false
  );

  /** Identity of the activity on screen; children keyed on it cannot go stale. */
  const activityKey = $derived(`${courseid}/${cmid}`);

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
      // The course-wide completion read is secondary: a failure there must not
      // blank the page, so it is settled on its own and may leave `courseComp`
      // null for the module record to stand in.
      const completion = cached<{ statuses: ActivityCompletion[] }>({
        key: `completion:${courseid}`,
        ttl: TTL.contents,
        force,
        label: "Loading assignment…",
        fetcher: () => api.completion(courseid),
        onUpdate: apply,
      }).then(apply, () => apply(null));
      const next = await cached<AssignmentDetail>({
        key: `assign:${courseid}:${cmid}`,
        ttl: TTL.contents,
        force,
        label: "Loading assignment…",
        fetcher: () => api.assignment(courseid, cmid),
        onUpdate: (d) => {
          if (current()) detail = d;
        },
      });
      if (!current()) return;
      detail = next;
      shell.setTitle(next.assignment?.name ?? next.module?.name ?? "Assignment");
      await completion;
    } catch (e) {
      if (current()) error = String(e);
    } finally {
      if (current()) loading = false;
    }
  }

  /* --------------------------------------------------------- completion */

  /**
   * What this activity's completion hangs on, from `completiondata.details`.
   *
   * A rule name is the only evidence that a particular action would complete
   * the activity: `completionview` is set by loading the page, while
   * `completionusegrade` / `completionpassgrade` need a submission or a grade,
   * which a visit cannot supply. Returns `null` when Moodle listed no rules, so
   * the caller falls back to the shape of the tracking flags.
   *
   * The course-wide row has no `details`; only the module record does, so that
   * is read for the rules alone while the state and flags come from `facts`.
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
   * `core_completion_get_activities_completion_status` skips activities the
   * user cannot access yet (`if (!$activity->uservisible) continue;`), so a
   * restricted activity has no row there and `courseComp` is `null` — which is
   * exactly the case where the user still wants the control. The module record
   * is always present, but its `completiondata` may lag behind `state`.
   *
   * `module.completion` is the tracking *mode* (0 none, 1 manual, 2 automatic)
   * and is always sent, so it answers "is this tracked" even when the
   * course-wide read omits the row. `state` still comes from the payloads.
   */
  const facts = $derived.by(() => {
    const mod = detail?.module;
    const data = mod?.completiondata ?? null;
    return {
      state: courseComp?.state ?? data?.state ?? 0,
      hascompletion:
        courseComp?.hascompletion ?? (mod?.completion === 1 || mod?.completion === 2),
      isautomatic: courseComp?.isautomatic ?? mod?.completion === 2,
      // The module record does not carry `istrackeduser`; the course-wide row
      // does but is absent for restricted activities. Assuming tracked is the
      // honest default: the server has the final word, and a wrong guess
      // surfaces as Moodle's own error in `.err` rather than a hidden control.
      istrackeduser: courseComp?.istrackeduser ?? true,
    };
  });

  /**
   * One source of truth for the labels and tones: `completionMeta` reads the
   * composed facts, never a raw payload.
   */
  const comp = $derived(completionMeta(facts));
  /** Tracked at all — untracked activities get no completion line. */
  const tracked = $derived(!!comp);
  /** Automatic completion is earned by the activity, so there is no toggle. */
  const automatic = $derived(facts.isautomatic);
  const isViewComplete = $derived(canViewComplete || (!gradeOnly && automatic === true));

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
      // Drop the course list's copy so its marker is not stale on return. The
      // disk entry has to go too, or the six-hour TTL would serve the
      // pre-toggle contents straight back.
      await forget(`contents:${courseid}`);
      if (current()) await load(true);
    } catch (e) {
      if (!current()) return;
      const msg = String(e);
      // The manual toggle is a web-service call, so it normally needs no
      // browser. When Rust still answers `needs_login` it means the token
      // itself is gone, and the session is worth capturing once. Anything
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
   * Loads the assignment the URL points at.
   *
   * SvelteKit reuses this component when only the params change — assignment to
   * assignment, or the same activity of another course — and `onMount` alone
   * would leave the previous assignment's title, dates, files and submission
   * status on screen. Every piece of per-activity state is cleared first, then
   * the fresh read starts.
   *
   * The session listener stays registered for the life of the component (it
   * reads `pending` when the window reports a session) and cannot go stale: a
   * switch clears `needLogin` and `pending`, so nothing queued for the previous
   * activity can replay against this one.
   */
  let loadedFor = "";
  $effect(() => {
    const key = `${courseid}/${cmid}`;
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
    <div class="sk"><Skeleton lines={6} /></div>
  {:else if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {:else if detail}
    <ActivityHeader
      {courseid}
      coursename={course?.fullname}
      modname="assign"
      title={view.name}
      url={detail.module?.url}
      onopen={() => detail?.module?.url && api.openExternal(detail.module.url)}
    />

    {#if view.restricted}
      <!-- The matching completion control is in the rail's Status panel, which
           is the nearest place this page has to the notice. `availability` is
           Moodle-authored HTML, so it goes through the same sanitiser every
           other Moodle body does instead of being injected raw. -->
      <div class="notice">
        <Icon name="info" size={15} />
        <div>
          <p class="nt">Limited access</p>
          {#if view.availability}
            <div class="nb">
              <MoodleHtml
                html={view.availability}
                files={detail.module?.contents}
                base={detail.module?.url}
              />
            </div>
          {:else}
            <p class="nb">
              Moodle didn't return the full details for this assignment, but the dates below
              come straight from your course page.
            </p>
          {/if}
        </div>
      </div>
    {/if}

    <div class="cols">
      <div class="main">
        {#if introHtml}
          <section class="block alm-plate">
            <h2 class="bh">Instructions</h2>
            <!-- The instructions are Moodle HTML: rendered as such so lists,
                 links and paragraphing survive instead of collapsing to one
                 line. -->
            <MoodleHtml html={view.intro} files={view.files} base={detail.module?.url} />
          </section>
        {/if}

        {#if attachments.length > 0}
          <section class="block alm-plate">
            <h2 class="bh">Attachments <span class="cnt mono">{attachments.length}</span></h2>
            {#key activityKey}
              <FileList files={attachments} />
            {/key}
          </section>
        {/if}

        {#if st}
          {#key activityKey}
            <SubmitPanel {detail} onchanged={() => load(true)} />
          {/key}
        {/if}

        {#if submissionid && hasComments}
          {#key activityKey}
            <AssignmentComments {cmid} {submissionid} canpost={canComment} />
          {/key}
        {/if}

        {#if st?.feedback?.grade?.gradeformatted}
          <section class="block alm-plate">
            <h2 class="bh">Feedback</h2>
            <p class="grade">{st.feedback.grade.gradeformatted}</p>
          </section>
        {/if}
      </div>

      <aside class="rail">
        <div class="panel alm-plate alm-plate--quiet">
          <h2 class="ph">Status</h2>
          <div class="status-line">
            <Badge tone={submitState.tone}>
              <Icon name={submitState.icon} size={12} /> {submitState.label}
            </Badge>
          </div>
          {#if st?.gradingstatus && st.gradingstatus !== "notgraded"}
            <p class="small">Grading: {st.gradingstatus}</p>
          {/if}

          <!-- Completion, when Moodle tracks it for this user — including when
               the activity is restricted and only the module record said so.
               The label differs from the submission badge above on purpose:
               one says handed in, the other whether Moodle counts the activity
               as finished. -->
          {#if tracked && comp}
            <div class="comp">
              {#if automatic === false}
                <button
                  class="toggle t-{comp.tone}"
                  class:busy={busy === "manual"}
                  disabled={busy !== null}
                  aria-pressed={comp.label === "Done" || comp.label === "Passed"}
                  onclick={() => markDone(!(comp.label === "Done" || comp.label === "Passed"))}
                >
                  <Icon name={comp.icon} size={12} />
                  {comp.label === "Done" || comp.label === "Passed" ? "Mark as not done" : "Mark as done"}
                </button>
              {:else}
                <span class="read t-{comp.tone}">
                  <Icon name={comp.icon} size={12} /> {comp.label}
                </span>
                {#if comp.label === "Done" || comp.label === "Passed"}
                  <p class="note">Completed. There is nothing left to do here.</p>
                {:else if isViewComplete}
                  <button
                    class="toggle primary"
                    disabled={busy !== null}
                    onclick={markViewed}
                  >
                    <Icon name={busy === "view" ? "refresh" : "external"} size={12} />
                    Open and mark as done
                  </button>
                {:else if gradeOnly}
                  <p class="note">Completes when you submit this assignment.</p>
                {:else}
                  <p class="note">Completes when you finish this activity in Moodle.</p>
                {/if}
              {/if}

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
            </div>
          {/if}
        </div>

        <div class="panel alm-plate alm-plate--quiet">
          <h2 class="ph">Dates</h2>
          <dl class="facts">
            {#if view.opens}
              <dt>Opens</dt>
              <dd class="mono">{fmtDate(view.opens)}</dd>
            {/if}
            {#if view.due}
              <dt>Due</dt>
              <dd class="mono {dueTone}">{fmtDateTime(view.due)}</dd>
            {/if}
            {#if st?.extensionduedate}
              <dt>Extension</dt>
              <dd class="mono accent">{fmtDate(st.extensionduedate)}</dd>
            {/if}
            {#if view.cutoff}
              <dt>Cut-off</dt>
              <dd class="mono">{fmtDateTime(view.cutoff)}</dd>
            {/if}
          </dl>
          {#if view.due}
            <p class="count mono {dueTone}">{countdown(view.due, now)}</p>
          {/if}
        </div>

        <div class="panel alm-plate alm-plate--quiet">
          <h2 class="ph">Details</h2>
          <dl class="facts">
            {#if typeof view.grade === "number"}
              <dt>Max grade</dt>
              <dd class="mono">{view.grade}</dd>
            {/if}
            {#if view.team !== undefined}
              <dt>Team work</dt>
              <dd>{view.team ? "Yes" : "No"}</dd>
            {/if}
            {#if view.blind}
              <dt>Blind marking</dt>
              <dd>Yes</dd>
            {/if}
            {#if view.reopen && view.reopen !== "none"}
              <dt>Re-attempts</dt>
              <dd>{view.reopen}</dd>
            {/if}
            {#if st?.cansubmit}
              <dt>Can submit</dt>
              <dd class="accent">Yes</dd>
            {/if}
          </dl>
        </div>
      </aside>
    </div>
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
  }
  .nb :global(ul) {
    margin: 4px 0 0;
    padding-left: 18px;
  }
  .nb :global(strong) {
    color: var(--text);
  }
  /* Moodle's "not available unless…" block is a rendered document; it keeps the
     notice's small type instead of the body's reading size. */
  .nb :global(.md) {
    font-size: 12px;
    line-height: 1.6;
  }

  .cols {
    display: grid;
    grid-template-columns: 1fr minmax(230px, 290px);
    gap: var(--sp-5);
    align-items: start;
  }
  .main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }

  .block {
    padding: var(--sp-4);
  }
  .block::after { opacity: 0.26; }
  .bh {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: 0 0 var(--sp-3);
    padding-bottom: 9px;
    border-bottom: 1px solid rgba(80,176,176,0.16);
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.08rem;
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0;
    color: var(--text-strong);
  }
  .bh::before { content:""; width:7px; height:7px; flex:none; background:var(--color-seafoam, #50B0B0); clip-path:polygon(50% 0,59% 41%,100% 50%,59% 59%,50% 100%,41% 59%,0 50%,41% 41%); }
  .cnt {
    font-size: 9.5px;
    color: var(--faint);
    background: #001030;
    padding: 1px 6px;
    border: 1px solid rgba(80,176,176,0.22);
    border-radius: 1px;
  }
  .sub-label {
    margin: var(--sp-3) 0 var(--sp-2);
    font-size: 11px;
    color: var(--faint);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .grade {
    margin: 0;
    font-size: 26px;
    font-weight: 700;
    color: var(--success);
    font-family: var(--font-mono);
  }

  .rail {
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
    position: sticky;
    top: var(--sp-4);
  }
  .panel {
    padding: var(--sp-4);
  }
  .panel::after { opacity: 0.26; }
  .ph {
    margin: 0 0 var(--sp-3);
    padding-bottom: 9px;
    border-bottom: 1px solid rgba(80,176,176,0.16);
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.05rem;
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0;
    color: var(--text-strong);
  }
  .status-line {
    margin-bottom: var(--sp-2);
  }
  .facts {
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
  .count {
    margin: var(--sp-3) 0 0;
    font-size: 12px;
    font-weight: 600;
  }
  .small {
    margin: var(--sp-2) 0 0;
    font-size: 11.5px;
    color: var(--muted);
    text-transform: capitalize;
  }

  /* --------------------------------------------------------- completion */

  /* Kept apart from the submission badge: this says whether Moodle counts the
     activity as finished, which is a different question from handed in. */
  .comp {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 1px solid var(--border);
  }
  .toggle,
  .read {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    font-weight: 600;
  }
  .read {
    color: var(--muted);
  }
  .toggle {
    padding: 4px 9px;
    border: 1px solid var(--border);
    border-radius: var(--r-full);
    background: var(--panel-2);
    color: var(--muted);
    cursor: pointer;
  }
  .toggle:hover:not(:disabled) {
    border-color: color-mix(in srgb, var(--accent) 40%, transparent);
    color: var(--accent);
  }
  .toggle.primary {
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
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
    margin-top: 0;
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

  .danger {
    color: var(--danger) !important;
  }
  .warn {
    color: var(--warn) !important;
  }
  .accent {
    color: var(--accent) !important;
  }

  @media (max-width: 900px) {
    .cols {
      grid-template-columns: 1fr;
    }
    .rail {
      position: static;
    }
  }

  /* Below 560 the two-column split is already gone; what is left is padding.
     A 16px gutter inside a 332px column costs 10% of the screen per block, so
     it drops to 12, the sign-in strip's buttons stack full-width, and the
     completion toggle grows to a real tap target. Nothing about which control
     is shown changes — only its size. */
  @media (max-width: 560px) {
    .block {
      padding: var(--sp-3);
      border-radius: var(--r-md);
    }
    .panel {
      padding: var(--sp-3);
    }
    .notice {
      gap: var(--sp-2);
      padding: 10px 12px;
    }
    /* The text block is the flex child beside the icon; without `min-width: 0`
       a wide Moodle table would size the notice to its content instead of
       letting the table scroll inside the column. */
    .notice > div {
      min-width: 0;
      flex: 1;
    }
    .grade {
      font-size: 22px;
    }
    .facts {
      gap: 6px var(--sp-2);
    }
    .facts dd {
      overflow-wrap: anywhere;
    }
    /* `Open and mark as done` is the action that finishes the activity, so it
       takes the full row rather than wrapping its label onto two lines. */
    .toggle {
      min-height: var(--tap, 44px);
      padding: 4px 12px;
      text-align: left;
    }
    .toggle.primary {
      width: 100%;
      justify-content: center;
      white-space: normal;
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
