<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { nav } from "$lib/nav.svelte";
  import {
    api,
    cached,
    forget,
    TTL,
    type QuizAccess,
    type QuizDetail,
  } from "$lib/api";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { fmtDateTime, fmtDate, stripHtml, errorText } from "$lib/format";
  import { countdown } from "$lib/deadlines.svelte";
  import ActivityHeader from "$lib/components/ActivityHeader.svelte";
  import FileList from "$lib/components/FileList.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import {
    buildReviewSheet,
    parseReviewQuestion,
    serializeSheet,
    sheetFilename,
    type QuizSheet,
    type ReviewParsed,
  } from "$lib/quizExport";
  import { absorbSheet } from "$lib/quizBank";
  import type { QuizReviewResult } from "$lib/api";

  const courseid = $derived(Number(page.params.course));
  const cmid = $derived(Number(page.params.id));
  const course = $derived(coursesStore.byId(courseid));

  let detail = $state<QuizDetail | null>(null);
  let loading = $state(true);
  let error = $state("");
  const now = $derived(Date.now());

  /** Live access information: Moodle knows things the dates alone do not. */
  let access = $state<QuizAccess | null>(null);
  let starting = $state(false);
  let needPassword = $state(false);
  let password = $state("");
  let startError = $state("");

  const q = $derived(detail?.quiz);
  const mod = $derived(detail?.module as any);
  const attempts = $derived(detail?.attempts?.attempts ?? []);
  const finished = $derived(attempts.filter((x) => x.state === "finished"));
  const inprogress = $derived(attempts.find((x) => x.state === "inprogress") ?? null);
  const best = $derived(
    finished.length > 0
      ? finished.reduce((b, x) => ((x.grade ?? -1) > (b.grade ?? -1) ? x : b), finished[0])
      : null
  );

  /** Normalised view model: the rich record when present, module data otherwise. */
  const view = $derived.by(() => {
    let custom: Record<string, string> = {};
    try {
      custom = JSON.parse(mod?.customdata ?? "{}");
    } catch {
      custom = {};
    }
    const dateFor = (label: string): number | undefined => {
      const hit = (mod?.dates ?? []).find((d: any) =>
        (d.label ?? "").toLowerCase().startsWith(label.toLowerCase())
      );
      return hit?.timestamp;
    };
    const num = (v?: string) => (v ? Number(v) : undefined);

    return {
      name: q?.name ?? mod?.name ?? "Quiz",
      intro: q?.intro ?? "",
      files: q?.introfiles ?? [],
      opens: q?.timeopen || num(custom.timeopen) || dateFor("Opened") || dateFor("Open"),
      closes: q?.timeclose || num(custom.timeclose) || dateFor("Closed") || dateFor("Close"),
      timelimit: q?.timelimit ?? num(custom.timelimit),
      maxgrade: q?.grade,
      maxattempts: q?.attempts,
      restricted: !q,
      availability: mod?.availabilityinfo ?? "",
    };
  });

  /** Is the quiz open right now? */
  const windowState = $derived.by(() => {
    const t = now / 1000;
    if (view.opens && t < view.opens) return { label: "Not open yet", tone: "muted" as const };
    if (view.closes && t > view.closes) return { label: "Closed", tone: "danger" as const };
    if (!view.opens && !view.closes) return { label: "Unknown", tone: "neutral" as const };
    return { label: "Open", tone: "success" as const };
  });

  const attemptsUsed = $derived(attempts.length);
  const attemptsLeft = $derived(
    typeof view.maxattempts === "number" && view.maxattempts > 0
      ? Math.max(0, view.maxattempts - attemptsUsed)
      : null
  );

  const accessReasons = $derived(access?.preventnewattemptreasons ?? []);

  /** Moodle's own verdict wins; the dates are only a fallback. */
  const canStart = $derived.by(() => {
    if (inprogress) return false;
    if (attemptsLeft !== null && attemptsLeft <= 0) return false;
    if (access) {
      return !access.isfinished && (access.preventnewattemptreasons ?? []).length === 0;
    }
    return windowState.label === "Open";
  });

  function fmtLimit(secs?: number): string {
    if (!secs) return "—";
    const m = Math.round(secs / 60);
    return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`;
  }

  function attemptTone(state?: string): "success" | "warn" | "muted" | "danger" {
    if (state === "finished") return "success";
    if (state === "inprogress") return "warn";
    if (state === "abandoned") return "danger";
    return "muted";
  }

  async function load(force = false) {
    loading = true;
    error = "";
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();
      // The attempt list changes whenever an attempt is started or left open,
      // so it is always fetched fresh rather than trusted from the cache.
      detail = await cached<QuizDetail>({
        key: `quiz:${courseid}:${cmid}`,
        ttl: TTL.contents,
        force: true,
        label: "Loading quiz…",
        fetcher: () => api.quiz(courseid, cmid),
        onUpdate: (d) => (detail = d),
      });
      shell.setTitle((detail.quiz as any)?.name ?? (detail.module as any)?.name ?? "Quiz");

      // Access information changes as soon as an attempt is used, so it is
      // never cached. A failure here just leaves the date heuristic in charge.
      const quizid = detail.quiz?.id;
      if (quizid) {
        try {
          access = await api.quizAccess(quizid);
          if (access?.ispreflightcheckrequired) needPassword = true;
        } catch {
          access = null;
        }
      }
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  async function startAttempt() {
    const quizid = detail?.quiz?.id;
    if (!quizid || starting) return;

    starting = true;
    startError = "";
    try {
      const result = await api.quizStart(quizid, password.trim() || undefined);
      const id = result.attempt?.id;
      if (!id) throw new Error("Moodle started the attempt but returned no id.");

      // The attempt list is now wrong; drop it so the quiz page is honest when
      // the student comes back to it.
      await forget(`quiz:${courseid}:${cmid}`);
      await nav.go(`/activity/quiz/${courseid}/${cmid}/attempt/${id}`);
    } catch (e) {
      const msg = String(e);
      if (/nopreflightcheckdata|preflight|password entered was incorrect/i.test(msg)) {
        needPassword = true;
        startError = password.trim() ? "That password was not accepted." : "";
      } else if (/attemptstillinprogress/i.test(msg)) {
        await load(true);
        startError = "";
      } else {
        startError = msg;
      }
    } finally {
      starting = false;
    }
  }

  /* -------------------------------------------------------------- export */

  let exporting = $state(false);
  let exportNote = $state("");
  let exportError = $state("");
  let exportPaths = $state<string[]>([]);

  /**
   * Writes one sheet per reviewable attempt.
   *
   * A sheet is per attempt by design — the questions are the same but the
   * answers are not — so "export all" means several files, each named after its
   * attempt. Every one that carries a key also refreshes the answer bank.
   */
  async function exportAll() {
    if (exporting || finished.length === 0) return;
    exporting = true;
    exportNote = "";
    exportError = "";
    exportPaths = [];

    const paths: string[] = [];
    let keyed = 0;
    let added = 0;
    let updated = 0;
    let skipped = 0;
    let cancelled = false;

    try {
      for (const at of finished) {
        const result = await cached<QuizReviewResult>({
          key: `quiz-review:${at.id}`,
          ttl: TTL.contents,
          label: `Reading attempt ${at.attempt}…`,
          fetcher: () => api.quizReview(at.id),
        });

        if (!result.ok) {
          skipped++;
          continue;
        }

        const questions = [...(result.review.questions ?? [])].sort(
          (a, b) => (a.slot ?? 0) - (b.slot ?? 0)
        );
        const parsed = new Map<number, ReviewParsed>(
          questions.map((item) => [item.slot, parseReviewQuestion(item)])
        );

        const sheet: QuizSheet = buildReviewSheet({
          quiz: { id: q?.id, cmid, name: view.name },
          course: { id: courseid, name: course?.fullname },
          attempt: { id: at.id, number: at.attempt },
          questions,
          parsed,
        });

        keyed += sheet.questions.filter((item) => item.correct).length;
        const outcome = await api.saveText(
          sheetFilename(view.name, at.attempt),
          serializeSheet(sheet)
        );

        // Dismissing the dialog ends the run. Sheets already written stay.
        if (outcome.status === "cancelled") {
          cancelled = true;
          break;
        }
        paths.push(outcome.path);

        const learned = await absorbSheet(sheet);
        added += learned.added;
        updated += learned.updated;
      }

      exportPaths = paths;
      if (paths.length === 0) {
        exportError =
          skipped > 0 && !cancelled
            ? "Review is switched off for every attempt of this quiz, so there is nothing to export."
            : "No finished attempts to export yet.";
        if (cancelled) {
          exportError = "";
          exportNote = "Export cancelled.";
        }
        return;
      }

      const bits = [`${paths.length} ${paths.length === 1 ? "sheet" : "sheets"}`];
      if (keyed > 0) bits.push(`${keyed} answers with a key`);
      if (added || updated) bits.push(`bank +${added} new, ${updated} refreshed`);
      if (skipped > 0) bits.push(`${skipped} skipped (review off)`);
      exportNote = bits.join(" · ");
      if (cancelled) exportNote += " · Export cancelled.";
    } catch (e) {
      exportError = errorText(e);
    } finally {
      exporting = false;
    }
  }

  /** Opens one of the written sheets; a failed open is worth saying out loud. */
  async function openExported(path: string) {
    try {
      await api.openPath(path);
    } catch (e) {
      exportNote = "";
      exportError = errorText(e);
    }
  }

  onMount(() => {
    shell.register(() => load(true));
    return () => shell.unregister();
  });

  /**
   * Loads the quiz the URL points at.
   *
   * SvelteKit reuses this component when only the params change, which happens
   * when Back/Forward moves between two quizzes (or a quiz of another course).
   * Without this effect the page would keep showing the previous quiz — wrong
   * title, wrong attempt list, and a Start button aimed at the wrong quiz.
   */
  let loadedFor = "";
  $effect(() => {
    const key = `${courseid}/${cmid}`;
    if (loadedFor === key) return;
    loadedFor = key;

    detail = null;
    access = null;
    error = "";
    startError = "";
    needPassword = false;
    password = "";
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
      modname="quiz"
      title={view.name}
      url={detail.module?.url}
      onopen={() => detail?.module?.url && api.openExternal(detail.module.url)}
    />

    {#if view.restricted}
      <div class="notice">
        <Icon name="info" size={15} />
        <div>
          <p class="nt">Limited access</p>
          <p class="nb">
            {#if view.availability}
              {@html view.availability}
            {:else}
              Moodle didn't return the full quiz details, but the dates below come from
              your course page.
            {/if}
          </p>
        </div>
      </div>
    {/if}

    {#if inprogress}
      <div class="cta">
        <div class="ctxt">
          <p class="ct">Attempt {inprogress.attempt} is still open</p>
          <p class="cs mono">
            {#if inprogress.timestart}Started {fmtDateTime(inprogress.timestart)}{/if}
          </p>
        </div>
        <a
          class="ctabtn primary"
          href={`/activity/quiz/${courseid}/${cmid}/attempt/${inprogress.id}`}
        >
          Resume attempt <Icon name="chevron-right" size={13} />
        </a>
      </div>
    {:else if canStart}
      <div class="cta">
        <div class="ctxt">
          <p class="ct">Ready to start</p>
          <p class="cs">
            {#if view.timelimit}
              Timed · {fmtLimit(view.timelimit)} to finish
            {:else}
              No time limit
            {/if}
            {#if attemptsLeft !== null && view.maxattempts}
              · {attemptsLeft} of {view.maxattempts} left
            {/if}
          </p>
          {#if needPassword}
            <input
              class="pw"
              type="password"
              placeholder="Quiz password"
              bind:value={password}
              onkeydown={(e) => e.key === "Enter" && startAttempt()}
            />
          {/if}
          {#if startError}
            <p class="cerr">{startError}</p>
          {/if}
        </div>
        <button class="ctabtn primary" disabled={starting} onclick={startAttempt}>
          {starting ? "Starting…" : needPassword ? "Unlock and start" : "Start attempt"}
        </button>
      </div>
    {:else if accessReasons.length > 0}
      <div class="cta blocked">
        <div class="ctxt">
          <p class="ct">You can't start an attempt</p>
          {#each accessReasons as reason}
            <p class="cs">{reason}</p>
          {/each}
        </div>
      </div>
    {/if}

    <div class="cols">
      <div class="main">
        {#if stripHtml(view.intro)}
          <section class="block alm-plate">
            <h2 class="bh">Description</h2>
            <p class="intro">{stripHtml(view.intro)}</p>
          </section>
        {/if}

        {#if view.files.length > 0}
          <section class="block alm-plate">
            <h2 class="bh">Attachments</h2>
            <FileList files={view.files} />
          </section>
        {/if}

        <section class="block alm-plate">
          <div class="bhead">
            <h2 class="bh">
              Your attempts <span class="cnt mono">{attempts.length}</span>
            </h2>
            {#if finished.length > 0}
              <button
                class="xbtn"
                disabled={exporting}
                onclick={exportAll}
                title="Write one sheet per finished attempt, with the released answers, and fill the answer bank"
              >
                {exporting ? "Exporting…" : "Export all attempts"}
              </button>
            {/if}
          </div>

          {#if exportNote || exportError}
            <div class="xnote" class:bad={!!exportError} role="status">
              <p class="xnline">{exportError || exportNote}</p>
              {#if exportPaths.length > 0}
                <ul class="xnfiles">
                  {#each exportPaths as p (p)}
                    <li>
                      <button class="link" onclick={() => openExported(p)} title={p}>
                        {p.split(/[\\/]/).pop()}
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
              <button
                class="link dismiss"
                onclick={() => {
                  exportNote = "";
                  exportError = "";
                  exportPaths = [];
                }}
              >
                Dismiss
              </button>
            </div>
          {/if}

          {#if attempts.length === 0}
            <p class="none">
              You haven't attempted this quiz yet.
              {#if canStart}
                Start one above — it opens right here, no browser involved.
              {:else if windowState.label !== "Open"}
                This quiz is {windowState.label.toLowerCase()}.
              {/if}
            </p>
          {:else}
            <ul class="attempts">
              {#each attempts as at (at.id)}
                <li class="att">
                  <span class="num mono">#{at.attempt}</span>
                  <span class="abody">
                    <span class="astate">
                      <Badge tone={attemptTone(at.state)}>{at.state}</Badge>
                      {#if at.grade !== null && at.grade !== undefined}
                        <span class="agrade mono">{at.grade}</span>
                      {/if}
                    </span>
                    <span class="atime mono">
                      {#if at.timestart}{fmtDateTime(at.timestart)}{/if}
                      {#if at.timefinish} → {fmtDateTime(at.timefinish)}{/if}
                    </span>
                  </span>
                  {#if at.state === "finished"}
                    <a
                      class="areview"
                      href={`/activity/quiz/${courseid}/${cmid}/review/${at.id}`}
                      title="See every question, your answer and the correct one"
                    >
                      Review <Icon name="chevron-right" size={12} />
                    </a>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </div>

      <aside class="rail">
        <div class="panel alm-plate alm-plate--quiet">
          <h2 class="ph">Status</h2>
          <Badge tone={windowState.tone}>{windowState.label}</Badge>
          {#if view.closes && windowState.label === "Open"}
            <p class="count mono">{countdown(view.closes, now)}</p>
          {/if}
        </div>

        {#if best}
          <div class="panel alm-plate alm-plate--quiet">
            <h2 class="ph">Best grade</h2>
            <p class="best mono">{best.grade ?? "—"}</p>
            {#if typeof view.maxgrade === "number"}
              <p class="small">out of {view.maxgrade}</p>
            {/if}
          </div>
        {/if}

        <div class="panel alm-plate alm-plate--quiet">
          <h2 class="ph">Details</h2>
          <dl class="facts">
            {#if view.opens}
              <dt>Opens</dt>
              <dd class="mono">{fmtDate(view.opens)}</dd>
            {/if}
            {#if view.closes}
              <dt>Closes</dt>
              <dd class="mono">{fmtDateTime(view.closes)}</dd>
            {/if}
            {#if view.timelimit}
              <dt>Time limit</dt>
              <dd class="mono">{fmtLimit(view.timelimit)}</dd>
            {/if}
            {#if typeof view.maxgrade === "number"}
              <dt>Max grade</dt>
              <dd class="mono">{view.maxgrade}</dd>
            {/if}
            <dt>Attempts used</dt>
            <dd class="mono">
              {attemptsUsed}{#if view.maxattempts && view.maxattempts > 0} / {view.maxattempts}{/if}
            </dd>
            {#if attemptsLeft !== null}
              <dt>Remaining</dt>
              <dd class="mono {attemptsLeft === 0 ? 'danger' : ''}">{attemptsLeft}</dd>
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
  /* ------------------------------------------------------- start / resume */
  .cta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-4);
    flex-wrap: wrap;
    padding: 12px 16px;
    margin-bottom: var(--sp-4);
    border: 1px solid var(--border);
    border-left: 2px solid var(--accent);
    border-radius: var(--r-md);
    background: var(--panel);
  }
  .cta.blocked {
    border-left-color: var(--warn);
  }
  .ctxt {
    min-width: 0;
  }
  .ct {
    margin: 0;
    font-size: 13px;
    font-weight: 650;
    color: var(--text-strong);
  }
  .cs {
    margin: 3px 0 0;
    font-size: 11.5px;
    color: var(--muted);
  }
  .cerr {
    margin: 6px 0 0;
    font-size: 11.5px;
    color: var(--danger);
  }
  .pw {
    display: block;
    width: 200px;
    margin-top: var(--sp-3);
    padding: 7px 10px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-md);
    background: var(--bg-elev);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
  }
  .pw:focus {
    outline: none;
    border-color: var(--accent);
  }
  .ctabtn {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex: none;
    padding: 8px 14px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--bg-elev);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .ctabtn.primary {
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    background: color-mix(in srgb, var(--accent) 16%, var(--panel));
    color: var(--accent);
  }
  .ctabtn.primary:hover {
    background: color-mix(in srgb, var(--accent) 26%, var(--panel));
    text-decoration: none;
  }
  .ctabtn:disabled {
    opacity: 0.55;
    cursor: default;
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
  .bhead {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    margin-bottom: var(--sp-3);
  }
  .bhead .bh {
    margin: 0;
  }
  .xbtn {
    flex: none;
    padding: 5px 10px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-strong);
    background: var(--bg-elev);
    color: var(--text);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
  }
  .xbtn:hover:not(:disabled) {
    border-color: var(--accent);
    color: var(--accent);
  }
  .xbtn:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .xnote {
    position: relative;
    padding: var(--sp-2) var(--sp-3);
    padding-right: 76px;
    border: 1px solid color-mix(in srgb, var(--success) 35%, var(--border));
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--success) 8%, transparent);
    margin-bottom: var(--sp-3);
    font-size: 11.5px;
    color: var(--text);
  }
  .xnote.bad {
    border-color: color-mix(in srgb, var(--danger) 35%, var(--border));
    background: color-mix(in srgb, var(--danger) 8%, transparent);
  }
  .xnline {
    margin: 0;
  }
  .xnfiles {
    display: flex;
    flex-wrap: wrap;
    gap: 3px var(--sp-3);
    margin: 5px 0 0;
    padding: 0;
    list-style: none;
  }
  .link {
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: underline;
  }
  .dismiss {
    position: absolute;
    top: var(--sp-2);
    right: var(--sp-3);
  }
  .cnt {
    font-size: 10.5px;
    color: var(--faint);
    background: var(--panel-2);
    padding: 1px 7px;
    border-radius: var(--r-full);
  }
  .intro {
    margin: 0;
    font-size: 13.5px;
    line-height: 1.7;
    color: var(--text);
    white-space: pre-wrap;
  }
  .none {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
  }

  .attempts {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .att {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg-elev);
  }
  .num {
    font-size: 12px;
    font-weight: 700;
    color: var(--faint);
    flex: none;
    min-width: 26px;
  }
  .abody {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .astate {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
  }
  .agrade {
    font-size: 13px;
    font-weight: 700;
    color: var(--text-strong);
  }
  .atime {
    font-size: 10.5px;
    color: var(--faint);
  }
  .areview {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    flex: none;
    padding: 5px 10px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
    font-size: 11.5px;
    font-weight: 550;
    white-space: nowrap;
  }
  .areview:hover {
    border-color: var(--accent);
    color: var(--accent);
    text-decoration: none;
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
  .best {
    margin: 0;
    font-size: 28px;
    font-weight: 700;
    color: var(--accent);
  }
  .small {
    margin: 2px 0 0;
    font-size: 11.5px;
    color: var(--muted);
  }
  .count {
    margin: var(--sp-2) 0 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--accent);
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
  .danger {
    color: var(--danger) !important;
  }

  @media (max-width: 900px) {
    .cols {
      grid-template-columns: 1fr;
    }
    .rail {
      position: static;
    }
  }

  /* ------------------------------------------------------------------ 360dp
     Two things break at this width: the attempt row's Review button squeezes
     the title/date column to a sliver, and the section header's Export button
     steals the width the heading needs. Both rows stack instead. */
  @media (max-width: 560px) {
    .cta {
      align-items: stretch;
      gap: var(--sp-3);
      padding: 12px;
    }
    .ctabtn {
      justify-content: center;
      width: 100%;
      min-height: var(--tap, 44px);
    }
    .pw {
      width: 100%;
    }
    .bhead {
      align-items: flex-start;
      flex-wrap: wrap;
    }
    .xbtn {
      min-height: var(--tap, 44px);
    }
    .att {
      display: grid;
      grid-template-columns: auto 1fr;
      grid-template-areas:
        "num body"
        "act act";
      align-items: start;
      column-gap: var(--sp-2);
      row-gap: var(--sp-2);
      padding: 10px;
    }
    .num {
      grid-area: num;
      padding-top: 2px;
    }
    .abody {
      grid-area: body;
    }
    .areview {
      grid-area: act;
      justify-content: center;
      min-height: var(--tap, 44px);
    }
    /* Status chips and the grade may not fit on one line; wrap, never clip. */
    .astate {
      flex-wrap: wrap;
      row-gap: 4px;
    }
    .atime {
      overflow-wrap: anywhere;
    }
    .intro {
      font-size: 13px;
    }
  }
</style>
