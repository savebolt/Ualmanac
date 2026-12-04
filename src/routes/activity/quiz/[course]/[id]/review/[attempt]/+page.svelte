<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import {
    api,
    cached,
    TTL,
    type QuizDetail,
    type QuizReviewResult,
  } from "$lib/api";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { fmtDateTime, errorText } from "$lib/format";
  import {
    sanitizeQuestionHtml,
    stateMeta,
    markLabel,
    summarize,
    attemptMinutes,
    fmtMark,
  } from "$lib/quizReview";
  import {
    buildReviewSheet,
    parseReviewQuestion,
    serializeSheet,
    sheetFilename,
    type ReviewParsed,
  } from "$lib/quizExport";
  import { absorbSheet } from "$lib/quizBank";
  import ActivityHeader from "$lib/components/ActivityHeader.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import Icon from "$lib/components/Icon.svelte";

  const courseid = $derived(Number(page.params.course));
  const cmid = $derived(Number(page.params.id));
  const attemptid = $derived(Number(page.params.attempt));
  const course = $derived(coursesStore.byId(courseid));

  let detail = $state<QuizDetail | null>(null);
  let result = $state<QuizReviewResult | null>(null);
  let loading = $state(true);
  let error = $state("");

  const title = $derived(
    detail?.quiz?.name ?? (detail?.module as any)?.name ?? "Quiz"
  );
  const moduleUrl = $derived((detail?.module as any)?.url as string | undefined);
  const review = $derived(result?.ok ? result.review : null);
  const attempt = $derived(review?.attempt);
  const questions = $derived(
    [...(review?.questions ?? [])].sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
  );
  const stats = $derived(summarize(questions));

  /** Sanitised once per payload, not once per render. */
  const bodies = $derived(
    new Map<number, string>(
      questions.map((q) => [q.slot, sanitizeQuestionHtml(q.html)])
    )
  );

  /** Parsed once per payload: stems, options and the released answer key. */
  const parsed = $derived(
    new Map<number, ReviewParsed>(
      questions.map((q) => [q.slot, parseReviewQuestion(q)])
    )
  );

  /** How much of this attempt can be turned into a key at all. */
  const keyable = $derived(
    questions.filter((q) => (parsed.get(q.slot)?.correctText.length ?? 0) > 0).length
  );

  let exporting = $state(false);
  let exportNote = $state("");
  let exportError = $state("");
  let exportPath = $state("");

  const maxGrade = $derived(detail?.quiz?.sumgrades ?? null);
  const scoreText = $derived.by(() => {
    const earned = attempt?.sumgrades;
    if (earned === null || earned === undefined) return null;
    const e = fmtMark(earned);
    return maxGrade ? `${e} / ${fmtMark(maxGrade)}` : e;
  });
  const minutes = $derived(attemptMinutes(attempt?.timestart, attempt?.timefinish));

  function typeLabel(type?: string): string {
    switch (type) {
      case "multichoice":
        return "Multiple choice";
      case "truefalse":
        return "True / false";
      case "shortanswer":
        return "Short answer";
      case "match":
        return "Matching";
      case "numerical":
        return "Numerical";
      case "essay":
        return "Essay";
      default:
        return type ?? "Question";
    }
  }

  function jump(slot: number) {
    document.getElementById(`q-${slot}`)?.scrollIntoView({ block: "start" });
  }

  /* ------------------------------------------------------------- export */

  /**
   * Writes this attempt — questions, your answers, the key and the marks — as a
   * sheet, and teaches the answer bank from it.
   *
   * The sheet is the human-readable copy; the bank is what makes the next
   * attempt able to fill itself in.
   */
  async function exportSheet() {
    if (exporting || !review) return;
    exporting = true;
    exportNote = "";
    exportError = "";
    exportPath = "";
    try {
      const sheet = buildReviewSheet({
        quiz: { id: detail?.quiz?.id, cmid, name: title },
        course: { id: courseid, name: course?.fullname },
        attempt: attempt?.id
          ? { id: attempt.id, number: attempt.attempt }
          : undefined,
        questions,
        parsed,
      });

      const outcome = await api.saveText(
        sheetFilename(title, attempt?.attempt),
        serializeSheet(sheet)
      );

      if (outcome.status === "cancelled") {
        exportNote = "Export cancelled.";
        return;
      }

      exportPath = outcome.path;

      const learned = await absorbSheet(sheet);
      const bits = [`${questions.length} questions`, `${keyable} with a key`];
      if (learned.added || learned.updated) {
        bits.push(`bank +${learned.added} new, ${learned.updated} refreshed`);
      }
      exportNote = bits.join(" · ");
    } catch (e) {
      exportError = errorText(e);
    } finally {
      exporting = false;
    }
  }

  /** A failed open used to vanish into an un-awaited promise. */
  async function openExported() {
    if (!exportPath) return;
    try {
      await api.openPath(exportPath);
    } catch (e) {
      exportNote = "";
      exportError = errorText(e);
    }
  }

  async function load(force = false) {
    loading = true;
    error = "";
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();
      const [d, r] = await Promise.all([
        cached<QuizDetail>({
          key: `quiz:${courseid}:${cmid}`,
          ttl: TTL.contents,
          force,
          label: "Loading quiz…",
          fetcher: () => api.quiz(courseid, cmid),
          onUpdate: (v) => (detail = v),
        }),
        cached<QuizReviewResult>({
          key: `quiz-review:${attemptid}`,
          ttl: TTL.contents,
          force,
          label: "Loading review…",
          fetcher: () => api.quizReview(attemptid),
          onUpdate: (v) => (result = v),
        }),
      ]);
      detail = d;
      result = r;
      shell.setTitle(`${d?.quiz?.name ?? "Quiz"} — review`);
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    shell.register(() => load(true));
    load();
    return () => shell.unregister();
  });
</script>

<div class="page">
  {#if loading && !result}
    <Skeleton block height={40} />
    <div class="sk"><Skeleton lines={6} /></div>
  {:else if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {:else if result && !result.ok}
    <ActivityHeader
      {courseid}
      coursename={course?.fullname}
      modname="quiz"
      title={title}
      url={moduleUrl}
      onopen={() => moduleUrl && api.openExternal(moduleUrl)}
    />
    <EmptyState
      icon="alert"
      title="Review is switched off"
      message="Your teacher disabled attempt review for this quiz, so Moodle won't release the questions. Your mark is still on the quiz page."
    >
      {#snippet action()}
        <a class="linkbtn" href={`/activity/quiz/${courseid}/${cmid}`}>
          Back to the quiz
        </a>
      {/snippet}
    </EmptyState>
  {:else if review}
    <ActivityHeader
      {courseid}
      coursename={course?.fullname}
      modname="quiz"
      title={title}
      url={moduleUrl}
      onopen={() => moduleUrl && api.openExternal(moduleUrl)}
    />

    <div class="summary">
      <div class="sleft">
        <a class="back" href={`/activity/quiz/${courseid}/${cmid}`}>
          <Icon name="chevron-right" size={13} /> All attempts
        </a>
        <p class="sline">
          <span class="sattempt">Attempt {attempt?.attempt ?? "—"}</span>
          <Badge tone={attempt?.state === "finished" ? "success" : "warn"}>
            {attempt?.state ?? "unknown"}
          </Badge>
        </p>
        <p class="stime mono">
          {#if attempt?.timestart}{fmtDateTime(attempt.timestart)}{/if}
          {#if attempt?.timefinish} → {fmtDateTime(attempt.timefinish)}{/if}
          {#if minutes !== null}<span class="sep">·</span>{minutes} min{/if}
        </p>
      </div>

      <div class="sright">
        <div class="score">
          <span class="sv mono">{scoreText ?? "—"}</span>
          <span class="sl">score</span>
        </div>
        <dl class="tally">
          <div class="t"><dt>Correct</dt><dd class="mono ok">{stats.correct}</dd></div>
          <div class="t"><dt>Incorrect</dt><dd class="mono bad">{stats.incorrect}</dd></div>
          <div class="t"><dt>Ungraded</dt><dd class="mono wait">{stats.ungraded}</dd></div>
          <div class="t"><dt>Blank</dt><dd class="mono dim">{stats.unanswered}</dd></div>
        </dl>
      </div>
    </div>

    {#if questions.length > 0}
      <div class="xbar">
        <button class="xbtn" disabled={exporting} onclick={exportSheet}>
          {exporting ? "Exporting…" : "Export sheet"}
        </button>
        <p class="xhint">
          {#if keyable > 0}
            Includes the released key for {keyable} of {questions.length} questions, and adds
            them to the answer bank.
          {:else}
            No answer key was released for this attempt, so the sheet holds the questions and
            your answers only.
          {/if}
        </p>
      </div>

      {#if exportNote || exportError}
        <div class="xnote" class:bad={!!exportError} role="status">
          <p class="xnline">{exportError || exportNote}</p>
          {#if exportPath}<p class="xnpath mono">{exportPath}</p>{/if}
          {#if exportPath}
            <button class="link" onclick={openExported}>Open</button>
          {/if}
          <button class="link" onclick={() => { exportNote = ""; exportError = ""; exportPath = ""; }}>
            Dismiss
          </button>
        </div>
      {/if}

      <nav class="index" aria-label="Jump to question">
        <span class="ilabel">Questions</span>
        <div class="chips">
          {#each questions as q (q.slot)}
            <button
              class="chip {stateMeta(q.state).tone}"
              title={`Question ${q.number ?? q.slot} — ${stateMeta(q.state).label}`}
              onclick={() => jump(q.slot)}
            >
              {q.number ?? q.slot}
            </button>
          {/each}
        </div>
      </nav>

      <div class="questions">
        {#each questions as q (q.slot)}
          {@const meta = stateMeta(q.state)}
          <article class="q" id={`q-${q.slot}`}>
            <header class="qh">
              <span class="qn mono">{q.number ?? q.slot}</span>
              <Badge tone={meta.tone}>{meta.label}</Badge>
              <span class="qtype">{typeLabel(q.type)}</span>
              <span class="qm mono">{markLabel(q.mark, q.maxmark)}</span>
            </header>

            {#if q.flagged}
              <p class="flag"><Icon name="info" size={13} /> You flagged this question</p>
            {/if}

            <div class="qbody">{@html bodies.get(q.slot) ?? ""}</div>

            {#if q.responsefileareas?.length}
              <div class="qfiles">
                <span class="flabel">Attached</span>
                {#each q.responsefileareas as f (f.fileurl ?? f.filename)}
                  <span class="fname mono">{f.filename ?? "file"}</span>
                {/each}
              </div>
            {/if}
          </article>
        {/each}
      </div>
    {:else}
      <EmptyState
        icon="search"
        title="No questions returned"
        message="Moodle accepted the review but sent no question data for this attempt."
      />
    {/if}
  {/if}
</div>

<style>
  .sk {
    margin-top: var(--sp-5);
  }
  .linkbtn {
    display: inline-flex;
    align-items: center;
    padding: 8px 14px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font-size: 12.5px;
    font-weight: 550;
  }
  .linkbtn:hover {
    border-color: var(--accent);
    color: var(--accent);
    text-decoration: none;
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

  /* ---------------------------------------------------------- summary */
  .summary {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sp-5);
    flex-wrap: wrap;
    padding: var(--sp-4) var(--sp-4) var(--sp-3);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    background: var(--panel);
    margin-bottom: var(--sp-4);
  }
  .sleft {
    min-width: 0;
  }
  .back {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .back :global(svg) {
    transform: rotate(180deg);
  }
  .back:hover {
    color: var(--accent);
    text-decoration: none;
  }
  .sline {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: var(--sp-2) 0 3px;
  }
  .sattempt {
    font-size: 17px;
    font-weight: 650;
    color: var(--text-strong);
  }
  .stime {
    margin: 0;
    font-size: 11.5px;
    color: var(--faint);
  }
  .sep {
    margin: 0 5px;
  }

  .sright {
    display: flex;
    align-items: center;
    gap: var(--sp-5);
  }
  .score {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    padding-right: var(--sp-5);
    border-right: 1px solid var(--border);
  }
  .sv {
    font-size: 22px;
    font-weight: 700;
    color: var(--accent);
    line-height: 1.1;
  }
  .sl {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.09em;
    color: var(--faint);
  }
  .tally {
    display: grid;
    grid-template-columns: repeat(4, auto);
    gap: var(--sp-4);
    margin: 0;
  }
  .t {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .t dt {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.07em;
    color: var(--faint);
  }
  .t dd {
    margin: 0;
    font-size: 15px;
    font-weight: 650;
  }
  .ok {
    color: var(--success);
  }
  .bad {
    color: var(--danger);
  }
  .wait {
    color: var(--warn);
  }
  .dim {
    color: var(--faint);
  }

  /* ------------------------------------------------------ question index */
  .xbar {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    background: var(--panel);
    margin-bottom: var(--sp-4);
  }
  .xbtn {
    flex: none;
    padding: 6px 12px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-strong);
    background: var(--bg-elev);
    color: var(--text);
    font-size: 12px;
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
  .xhint {
    margin: 0;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--muted);
  }
  .xnote {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid color-mix(in srgb, var(--success) 35%, var(--border));
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--success) 8%, transparent);
    margin-bottom: var(--sp-4);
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
  .xnpath {
    margin: 0;
    color: var(--faint);
    word-break: break-all;
  }
  .xnote .link {
    margin-left: auto;
  }
  .xnote .link + .link {
    margin-left: 0;
  }
  .index {
    position: sticky;
    top: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) 0;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    margin-bottom: var(--sp-4);
  }
  .ilabel {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.09em;
    color: var(--faint);
    flex: none;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }
  .chip {
    min-width: 26px;
    height: 24px;
    padding: 0 6px;
    display: inline-grid;
    place-items: center;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
    font-family: var(--font-mono);
    font-size: 11px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    transition: border-color var(--t-fast), color var(--t-fast);
  }
  .chip:hover {
    border-color: var(--border-strong);
    color: var(--text-strong);
  }
  .chip.success {
    border-color: color-mix(in srgb, var(--success) 40%, transparent);
    background: color-mix(in srgb, var(--success) 12%, transparent);
    color: var(--success);
  }
  .chip.danger {
    border-color: color-mix(in srgb, var(--danger) 45%, transparent);
    background: color-mix(in srgb, var(--danger) 12%, transparent);
    color: var(--danger);
  }
  .chip.warn {
    border-color: color-mix(in srgb, var(--warn) 42%, transparent);
    background: color-mix(in srgb, var(--warn) 12%, transparent);
    color: var(--warn);
  }

  /* --------------------------------------------------------- questions */
  .questions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .q {
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    background: var(--panel);
    padding: var(--sp-4);
    scroll-margin-top: var(--sp-4);
  }
  .qh {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    padding-bottom: var(--sp-3);
    border-bottom: 1px solid var(--border);
    margin-bottom: var(--sp-3);
  }
  .qn {
    font-size: 13px;
    font-weight: 700;
    color: var(--text-strong);
    min-width: 22px;
  }
  .qtype {
    font-size: 11px;
    color: var(--faint);
  }
  .qm {
    margin-left: auto;
    font-size: 12px;
    font-weight: 650;
    color: var(--muted);
  }
  .flag {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 0 0 var(--sp-3);
    font-size: 11.5px;
    color: var(--warn);
  }
  .qfiles {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 1px dashed var(--border);
  }
  .flabel {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--faint);
  }
  .fname {
    font-size: 11.5px;
    color: var(--info);
  }

  /* ------------------------------------------- rendered question markup */
  .qbody {
    font-size: 13.5px;
    line-height: 1.68;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .qbody :global(p) {
    margin: 0 0 0.55em;
  }
  .qbody :global(p:last-child) {
    margin-bottom: 0;
  }
  .qbody :global(img) {
    max-width: 100%;
    border-radius: var(--r-md);
  }
  .qbody :global(.qtext) {
    color: var(--text-strong);
  }

  .qbody :global(.ablock) {
    margin-top: var(--sp-3);
  }
  .qbody :global(.answer) {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .qbody :global(.answer > div) {
    padding: 8px 11px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg-elev);
  }
  /* Moodle marks the right answer in the markup even though the JSON field is
     empty, so the key is simply shown as returned. */
  .qbody :global(.answer > div.correct) {
    border-color: color-mix(in srgb, var(--success) 45%, transparent);
    background: color-mix(in srgb, var(--success) 10%, transparent);
  }
  .qbody :global(.answer > div.correct::after) {
    content: "correct";
    float: right;
    font-family: var(--font-mono);
    font-size: 9.5px;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--success);
  }
  .qbody :global(.answer > div.incorrect) {
    border-color: color-mix(in srgb, var(--danger) 45%, transparent);
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }
  .qbody :global(.answer > div.incorrect::after) {
    content: "your answer";
    float: right;
    font-family: var(--font-mono);
    font-size: 9.5px;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--danger);
  }

  .qbody :global(.outcome) {
    margin-top: var(--sp-3);
    padding: var(--sp-3);
    border-left: 2px solid var(--border-strong);
    border-radius: 0 var(--r-md) var(--r-md) 0;
    background: var(--bg-elev);
    font-size: 12.5px;
  }
  .qbody :global(.rightanswer) {
    color: var(--text-strong);
  }
  .qbody :global(.qtype_essay_response) {
    /* Moodle ships an inline min-height:15em, which leaves a tall empty box on
       short answers. The response is already framed by the answer-row rule. */
    min-height: 0 !important;
    white-space: pre-wrap;
  }

  @media (max-width: 820px) {
    .summary {
      flex-direction: column;
    }
    .sright {
      width: 100%;
      justify-content: space-between;
    }
    .tally {
      grid-template-columns: repeat(4, 1fr);
      flex: 1;
    }
  }

  /* ------------------------------------------------------------------ 360dp
     Nothing here is a table: Moodle's review markup is a stack of divs, so the
     card treatment applies directly. The two fixed rows (export bar, question
     index) become scrollable instead of wrapping into a tall block. */
  @media (max-width: 560px) {
    .summary {
      padding: var(--sp-3);
      gap: var(--sp-3);
      margin-bottom: var(--sp-3);
    }
    .sleft {
      width: 100%;
    }
    .sline {
      flex-wrap: wrap;
      row-gap: 4px;
    }
    .stime {
      overflow-wrap: anywhere;
    }
    /* Score on its own line, the four tallies under it. */
    .sright {
      flex-direction: column;
      align-items: stretch;
      gap: var(--sp-3);
    }
    .score {
      flex-direction: row;
      align-items: baseline;
      gap: 6px;
      padding-right: 0;
      border-right: 0;
    }
    .tally {
      grid-template-columns: repeat(2, 1fr);
      gap: var(--sp-2) var(--sp-3);
      flex: none;
    }
    .xbar {
      flex-direction: column;
      align-items: stretch;
      gap: var(--sp-2);
      padding: var(--sp-3);
      margin-bottom: var(--sp-3);
    }
    .xbtn {
      min-height: var(--tap, 44px);
    }
    .xnote .link {
      margin-left: 0;
    }
    /* Sticky index: label then one scrollable row of chips. */
    .index {
      gap: var(--sp-2);
      padding: var(--sp-2) 0;
      margin-bottom: var(--sp-3);
    }
    .chips {
      flex: 1;
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .chips::-webkit-scrollbar {
      display: none;
    }
    .chip {
      flex: none;
      min-width: 34px;
      height: 34px;
      font-size: 11.5px;
    }
    .questions {
      gap: var(--sp-3);
    }
    .q {
      margin: 0 calc(-1 * var(--page-pad));
      padding: var(--sp-3);
      border-left: 0;
      border-right: 0;
      border-radius: 0;
    }
    .qh {
      flex-wrap: wrap;
      row-gap: 6px;
    }
    /* Answer rows inside Moodle's markup are the tappable-looking rows; give
       them a full row height without touching how the mark labels float. */
    .qbody :global(.answer > div) {
      min-height: var(--tap, 44px);
      padding-top: 12px;
      padding-bottom: 12px;
    }
    /* Matching questions do ship a real <table>. Rather than restyle it, let it
       scroll sideways inside the card so its columns keep their proportions. */
    .qbody :global(table) {
      display: block;
      max-width: 100%;
      overflow-x: auto;
    }
    .qbody :global(.outcome) {
      padding: var(--sp-2);
    }
  }
</style>