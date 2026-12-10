<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import {
    api,
    cachePeek,
    cacheStore,
    cached,
    forget,
    TTL,
    type QuizAttemptQuestion,
    type QuizAttemptData,
    type QuizDetail,
    type QuizReviewAttempt,
    type QuizSaveResult,
  } from "$lib/api";
  import { coursesStore } from "$lib/courses.svelte";
  import { shell } from "$lib/shell.svelte";
  import { fmtBytes, fmtDateTime, stripHtml, errorText } from "$lib/format";
  import {
    buildSaveData,
    clock,
    emptyAnswers,
    isAnswered,
    parseAttemptQuestion,
    seedAnswers,
    type AnswerState,
    type AttemptQuestion,
  } from "$lib/quizAttempt";
  import {
    applySheet,
    buildSheet,
    describeApply,
    serializeSheet,
    sheetFilename,
  } from "$lib/quizExport";
  import { bankSize, bankToSheet, loadBank } from "$lib/quizBank";
  import ActivityHeader from "$lib/components/ActivityHeader.svelte";
  import Badge from "$lib/components/Badge.svelte";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Icon from "$lib/components/Icon.svelte";

  const courseid = $derived(Number(page.params.course));
  const cmid = $derived(Number(page.params.id));
  const attemptid = $derived(Number(page.params.attempt));
  const course = $derived(coursesStore.byId(courseid));

  /** Mirror of unsaved answers, so a crash cannot lose half an attempt. */
  type Mirror = {
    attemptid: number;
    answers: AnswerState;
    /** True while the disk copy is ahead of what Moodle has. */
    pending: boolean;
    at: number;
  };

  let detail = $state<QuizDetail | null>(null);
  let attempt = $state<QuizReviewAttempt | null>(null);
  let questions = $state<AttemptQuestion[]>([]);
  let answers = $state<AnswerState>(emptyAnswers());

  let loading = $state(true);
  let loadingLabel = $state("Loading attempt…");
  let error = $state("");

  /** Quiz password, kept only while this page is open. Never stored on disk. */
  let quizPassword = $state("");
  let needPassword = $state(false);
  let passwordError = $state("");

  let saving = $state(false);
  let savedAt = $state<number | null>(null);
  let saveError = $state("");
  let dirty = $state(false);

  let submitting = $state(false);
  let submitted = $state(false);
  let finalState = $state("");
  let submitError = $state("");
  let confirming = $state(false);

  let now = $state(Date.now());
  let lastAutoTry = 0;

  /** Quiz sheet export / import. */
  let sheetBusy = $state(false);
  let sheetNote = $state("");
  let sheetError = $state("");
  let sheetPath = $state("");
  let fileInput = $state<HTMLInputElement | null>(null);
  /** Questions matched by wording rather than position, shown for review. */
  let sheetFuzzy = $state<Array<{ number: string; score: number; stem: string }>>([]);
  /** Entries the file had that this attempt could not place. */
  let sheetMissing = $state<string[]>([]);
  /** How many questions the answer bank knows, for the button's hint. */
  let bankCount = $state(0);

  /** Slots edited since the last successful save. */
  const changed = new Set<number>();
  /** Pages those slots live on — only these need re-reading after a save. */
  const changedPages = new Set<number>();

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let mirrorTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Bumped whenever the page moves to another attempt. Async work captures the
   * value it started under and drops its result if the attempt changed under it.
   */
  let epoch = 0;
  /** The save currently on the wire, so submit can wait for it. */
  let saveRun: Promise<boolean> | null = null;

  /** A picked sheet waiting for the "replace the answers?" confirmation. */
  let sheetPending = $state<File | null>(null);

  const title = $derived(detail?.quiz?.name ?? (detail?.module as any)?.name ?? "Quiz");
  const answeredCount = $derived(questions.filter((q) => isAnswered(q, answers)).length);
  /** Blocked questions cannot be answered yet, so they are not counted as blank. */
  const unanswered = $derived(
    questions.filter((q) => !q.blockedByPrevious && !isAnswered(q, answers))
  );

  const deadline = $derived.by(() => {
    const start = attempt?.timestart;
    if (!start) return null;
    const limit = detail?.quiz?.timelimit ?? 0;
    if (limit > 0) return start + limit;
    const close = detail?.quiz?.timeclose ?? 0;
    return close > 0 ? close : null;
  });
  const remaining = $derived(
    deadline === null ? null : Math.max(0, deadline - Math.floor(now / 1000))
  );
  const timerTone = $derived(
    remaining === null ? "none" : remaining <= 300 ? "danger" : remaining <= 600 ? "warn" : "ok"
  );

  /** The attempt is over: finished, overdue or abandoned. */
  const closed = $derived(
    submitted ||
      (attempt?.state !== undefined && attempt.state !== "inprogress")
  );

  function typeLabel(type: string): string {
    switch (type) {
      case "multichoice":
        return "Multiple choice";
      case "truefalse":
        return "True / false";
      case "shortanswer":
        return "Short answer";
      case "essay":
        return "Essay";
      case "match":
        return "Matching";
      case "numerical":
        return "Numerical";
      default:
        return type || "Question";
    }
  }

  /* ------------------------------------------------------------- loading */

  async function walkPages(at: number = attemptid): Promise<{
    attempt: QuizReviewAttempt | null;
    parsed: Array<{ raw: QuizAttemptQuestion; q: AttemptQuestion }>;
  }> {
    const parsed: Array<{ raw: QuizAttemptQuestion; q: AttemptQuestion }> = [];
    let first: QuizReviewAttempt | null = null;
    let pageNo = 0;

    for (let guard = 0; guard < 200; guard++) {
      const data: QuizAttemptData = await api.quizAttemptData(at, pageNo, quizPassword.trim() || undefined);
      if (!first) first = data.attempt ?? null;

      for (const raw of data.questions ?? []) {
        parsed.push({ raw, q: parseAttemptQuestion(raw) });
      }

      loadingLabel = `Reading question ${parsed.length + 1}…`;
      if (data.nextpage === -1 || data.nextpage === undefined || data.nextpage <= pageNo) break;
      pageNo = data.nextpage;
    }

    return { attempt: first, parsed };
  }

  async function load(force = false) {
    // The attempt this load is for, captured once: a save or a page walk that
    // finishes after the URL moved on must not write into the new attempt.
    const at = attemptid;
    const epochNow = epoch;
    loading = true;
    error = "";
    try {
      if (coursesStore.list.length === 0) await coursesStore.load();

      detail = await cached<QuizDetail>({
        key: `quiz:${courseid}:${cmid}`,
        ttl: TTL.contents,
        force,
        label: "Loading quiz…",
        fetcher: () => api.quiz(courseid, cmid),
        onUpdate: (d) => (detail = d),
      });

      const { attempt: loadedAttempt, parsed } = await walkPages(at);
      if (epochNow !== epoch) return;
      attempt = loadedAttempt;
      questions = parsed.map((p) => p.q);

      const seeded = seedAnswers(parsed);

      // A pending mirror means the app stopped between a keystroke and a save.
      const mirror = await cachePeek<Mirror>(`attempt:${at}`);
      if (epochNow !== epoch) return;
      if (mirror && mirror.attemptid === at && mirror.pending) {
        answers = {
          choice: { ...seeded.choice, ...mirror.answers.choice },
          multiple: { ...seeded.multiple, ...mirror.answers.multiple },
          text: { ...seeded.text, ...mirror.answers.text },
          flagged: { ...seeded.flagged, ...mirror.answers.flagged },
        };
        dirty = true;
        for (const q of questions) {
          changed.add(q.slot);
          changedPages.add(q.page);
        }
        scheduleSave(400);
      } else {
        answers = seeded;
      }

      shell.setTitle(`${title} — attempt ${loadedAttempt?.attempt ?? ""}`.trim());
    } catch (e) {
      const msg = String(e);
      if (epochNow !== epoch) return;
      if (isPasswordError(msg)) {
        needPassword = true;
        passwordError = quizPassword.trim() ? "That password was not accepted." : "";
      } else {
        error = msg;
      }
    } finally {
      if (epochNow === epoch) loading = false;
    }
  }

  /* ------------------------------------------------------------ mutations */

  function touch(q: AttemptQuestion) {
    dirty = true;
    changed.add(q.slot);
    changedPages.add(q.page);
    scheduleSave();
    scheduleMirror();
  }

  function setChoice(slot: number, value: string, q: AttemptQuestion) {
    answers.choice[slot] = value;
    touch(q);
  }

  function toggleMulti(slot: number, value: string, q: AttemptQuestion) {
    const picked = new Set(answers.multiple[slot] ?? []);
    if (picked.has(value)) picked.delete(value);
    else picked.add(value);
    answers.multiple[slot] = [...picked];
    touch(q);
  }

  function setText(slot: number, value: string, q: AttemptQuestion) {
    answers.text[slot] = value;
    touch(q);
  }

  function toggleFlag(q: AttemptQuestion) {
    answers.flagged[q.slot] = !answers.flagged[q.slot];
    touch(q);
  }

  /** Moodle's own sentinel for "no answer" is the option value -1. */
  function clearAnswer(q: AttemptQuestion) {
    if (q.multiple) answers.multiple[q.slot] = [];
    else answers.choice[q.slot] = "-1";
    touch(q);
  }

  /* ------------------------------------------------------------ quiz sheet */

  async function exportSheet() {
    if (sheetBusy) return;
    sheetBusy = true;
    sheetError = "";
    sheetNote = "";
    sheetPath = "";
    sheetFuzzy = [];
    sheetMissing = [];
    try {
      const sheet = buildSheet({
        quiz: { id: detail?.quiz?.id, cmid, name: title },
        course: { id: courseid, name: course?.fullname },
        attempt: attempt ? { id: attempt.id, number: attempt.attempt } : undefined,
        questions,
        answers,
      });
      const outcome = await api.saveText(
        sheetFilename(title, attempt?.attempt),
        serializeSheet(sheet)
      );
      if (outcome.status === "cancelled") {
        sheetNote = "Export cancelled.";
        return;
      }
      sheetPath = outcome.path;
      sheetNote = `Exported ${questions.length} questions.`;
    } catch (e) {
      sheetError = errorText(e);
    } finally {
      sheetBusy = false;
    }
  }

  /** A failed open in the sheet note used to disappear silently. */
  async function openExportedSheet() {
    if (!sheetPath) return;
    try {
      await api.openPath(sheetPath);
    } catch (e) {
      sheetNote = "";
      sheetError = errorText(e);
    }
  }

  /** Nothing to import unless the note lists where things came from. */
  function clearSheetNote() {
    sheetNote = "";
    sheetError = "";
    sheetPath = "";
    sheetFuzzy = [];
    sheetMissing = [];
    sheetPending = null;
  }

  /** Applies a sheet and reports it in the one place the page has for news. */
  function adoptSheet(raw: unknown, source: string): boolean {
    const result = applySheet({ raw, questions, current: answers });
    sheetFuzzy = result.fuzzy.map((m) => ({
      number: m.number,
      score: m.score,
      stem: m.questionStem,
    }));
    sheetMissing = result.misses.map((m) =>
      m.reason === "ambiguous"
        ? `"${m.stem.slice(0, 70)}" — ambiguous${m.near ? ` (${m.near})` : ""}`
        : `"${m.stem.slice(0, 70) || m.key}" — no such question`
    );

    if (result.changed.length === 0) {
      sheetError = result.problems.slice(0, 3).join(" ");
      if (!sheetError) sheetNote = `${source}: nothing differs from the current answers.`;
      return false;
    }

    answers = result.answers;
    for (const slot of result.changed) {
      const q = questions.find((x) => x.slot === slot);
      if (q) touch(q);
    }

    sheetNote = `${source} — ${describeApply(result)}`;
    if (result.problems.length > 0) sheetError = result.problems.slice(0, 3).join(" ");
    return true;
  }

  /** Generous for a few hundred questions; anything bigger is not a sheet. */
  const SHEET_MAX_BYTES = 2 * 1024 * 1024;

  /** Reads and applies a sheet. Only called once replacement is settled. */
  async function readSheet(file: File) {
    if (sheetBusy) return;
    sheetBusy = true;
    clearSheetNote();
    try {
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error("That file is not valid JSON.");
      }
      adoptSheet(raw, "Sheet loaded");
    } catch (e) {
      sheetError = String(e);
    } finally {
      sheetBusy = false;
    }
  }

  /**
   * A sheet replaces answers outright, so it is checked before it is read and
   * confirmed before it overwrites anything the student has typed.
   */
  async function loadSheet(file: File) {
    if (sheetBusy) return;
    if (file.size > SHEET_MAX_BYTES) {
      clearSheetNote();
      sheetError = `${file.name} is ${fmtBytes(file.size)}. A quiz sheet should be a few kilobytes; files over ${fmtBytes(SHEET_MAX_BYTES)} are not loaded.`;
      return;
    }

    if (answeredCount > 0) {
      clearSheetNote();
      sheetPending = file;
      sheetNote = `Loading ${file.name} replaces the ${answeredCount} answer${answeredCount === 1 ? "" : "s"} already in this attempt.`;
      return;
    }

    await readSheet(file);
  }

  function confirmSheet() {
    const file = sheetPending;
    sheetPending = null;
    if (file) void readSheet(file);
  }

  function cancelSheet() {
    sheetPending = null;
    sheetNote = "Sheet not loaded.";
  }

  /**
   * Fills this attempt from questions the app has already seen reviewed.
   *
   * The bank is matched and applied exactly like a file, so the same honesty
   * applies: a question whose wording moved is matched and listed, one that
   * cannot be placed is reported, and nothing is ever guessed.
   */
  async function fillFromBank() {
    if (sheetBusy) return;
    sheetBusy = true;
    clearSheetNote();
    try {
      const bank = await loadBank();
      bankCount = bankSize(bank);
      const sheet = bankToSheet(
        bank,
        title,
        questions.map((q) => stripHtml(q.stemHtml))
      );
      if (sheet.questions.length === 0) {
        sheetNote = `The answer bank has nothing for these ${questions.length} questions yet. Open a reviewed attempt and export its sheet to teach it.`;
        return;
      }
      adoptSheet(sheet, `Bank (${sheet.questions.length} answers)`);
    } catch (e) {
      sheetError = String(e);
    } finally {
      sheetBusy = false;
    }
  }

  function onFilePicked(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void loadSheet(file);
  }

  function dismissSheet() {
    clearSheetNote();
  }

  /* ---------------------------------------------------------------- saving */

  function scheduleSave(delay = 1400) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void save();
    }, delay);
  }

  function scheduleMirror(delay = 700) {
    if (mirrorTimer) clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(() => {
      mirrorTimer = null;
      void mirror(true);
    }, delay);
  }

  async function mirror(pending: boolean) {
    await cacheStore<Mirror>(`attempt:${attemptid}`, {
      attemptid,
      answers: JSON.parse(JSON.stringify(answers)) as AnswerState,
      pending,
      at: Date.now(),
    });
  }

  /**
   * Pulls fresh sequence checks for the pages that were just saved.
   *
   * Moodle advances a question's check only when its answer actually changed, so
   * working out the new number locally is guesswork. Reading it back is exact,
   * and only the edited pages have to be re-read.
   */
  async function refreshSequence(pages: Iterable<number>, at: number = attemptid): Promise<boolean> {
    const epochNow = epoch;
    let ok = true;
    for (const pageNo of new Set(pages)) {
      if (epochNow !== epoch) return false;
      try {
        const data = await api.quizAttemptData(at, pageNo, quizPassword.trim() || undefined);
        for (const raw of data.questions ?? []) {
          const q = questions.find((x) => x.slot === raw.slot);
          if (q && typeof raw.sequencecheck === "number") q.sequenceCheck = raw.sequencecheck;
        }
      } catch {
        ok = false;
      }
    }
    return ok;
  }

  /** Last-resort resync: re-read every page and take its sequence checks as truth. */
  async function refreshAll(at: number = attemptid): Promise<boolean> {
    const epochNow = epoch;
    try {
      const { attempt: fresh, parsed } = await walkPages(at);
      // A resync that lands after the URL moved belongs to the old attempt.
      if (epochNow !== epoch) return false;
      if (fresh) attempt = fresh;
      for (const { q } of parsed) {
        const local = questions.find((x) => x.slot === q.slot);
        if (local) local.sequenceCheck = q.sequenceCheck;
      }
      return true;
    } catch {
      return false;
    }
  }

  /** A drifted sequence check, as opposed to a network or permission failure. */
  function isSequenceError(message: string): boolean {
    return /sequence|older|out.?of.?date|stale/i.test(message);
  }

  /** Moodle refused the quiz password (or never got one). */
  function isPasswordError(message: string): boolean {
    return /nopreflightcheckdata|preflight|password entered was incorrect/i.test(message);
  }

  /** Re-reads the attempt once a password has been typed in. */
  async function unlock() {
    if (!quizPassword.trim()) {
      passwordError = "Type the quiz password first.";
      return;
    }
    passwordError = "";
    needPassword = false;
    await load(true);
  }

  async function save(): Promise<boolean> {
    if (saving || submitting || submitted || closed || !dirty || questions.length === 0) {
      return false;
    }

    const run = runSave();
    saveRun = run;
    void run.then(
      () => {
        if (saveRun === run) saveRun = null;
      },
      () => {
        if (saveRun === run) saveRun = null;
      }
    );
    return run;
  }

  async function runSave(): Promise<boolean> {
    const at = attemptid;
    const epochNow = epoch;
    saving = true;
    saveError = "";

    const dirtyNow = new Set(changed);
    const pagesNow = new Set(changedPages);

    try {
      // Only the edited questions travel; the rest keep their saved state and
      // their sequence checks stay valid.
      await api.quizSave(at, buildSaveData(questions, answers, dirtyNow), false, false, quizPassword.trim() || undefined);
    } catch (e) {
      const msg = String(e);
      if (isPasswordError(msg)) {
        if (epochNow === epoch) {
          needPassword = true;
          passwordError = "That password was not accepted.";
          saving = false;
        }
        return false;
      }
      // The attempt changed under this save: it belongs to the old one, and the
      // new attempt owns `saving`, `saveError` and its mirror from here on.
      if (epochNow !== epoch) return false;
      if (isSequenceError(msg) && (await refreshAll(at))) {
        // Our checks drifted from the server's. The resync above is the only
        // path that costs a full page walk, and it only runs when needed.
        try {
          await api.quizSave(
            at,
            buildSaveData(questions, answers, new Set(questions.map((q) => q.slot))),
            false,
            false,
            quizPassword.trim() || undefined
          );
        } catch (retryError) {
          if (epochNow !== epoch) return false;
          saveError = String(retryError);
          saving = false;
          await mirror(true);
          return false;
        }
      } else {
        if (epochNow !== epoch) return false;
        saveError = msg;
        saving = false;
        await mirror(true);
        return false;
      }
    }

    // The URL moved to another attempt mid-save; its own load owns the state now.
    if (epochNow !== epoch) return false;

    for (const slot of dirtyNow) changed.delete(slot);
    for (const pageNo of pagesNow) changedPages.delete(pageNo);

    // Reading the checks back keeps the next save exact. A failure here is not
    // fatal: the next save notices the mismatch and resyncs.
    await refreshSequence(pagesNow, at);
    if (epochNow !== epoch) return false;

    const stillDirty = changed.size > 0;
    savedAt = Date.now();
    saving = false;
    await mirror(stillDirty);
    dirty = stillDirty;
    // Anything typed while this save was in flight still needs to go out.
    if (stillDirty) scheduleSave(800);
    return true;
  }

  /**
   * Waits for a save that is already on the wire, but never forever.
   *
   * Two `mod_quiz_process_attempt` calls must not overlap: the save can advance
   * the server's sequencecheck after submit has built its payload, and the
   * submission is then rejected as stale. So submit settles the save first. The
   * cap matters for the `timeup` path: at zero the attempt has to be handed in,
   * and a save that is hung on a dead network must not block that forever —
   * after the cap the hand-in goes out anyway and the server rejects whichever
   * of the two it considers stale.
   */
  async function settleSave(timeoutMs = 5000): Promise<void> {
    const run = saveRun;
    if (!run) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cap = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      await Promise.race([run.then(() => void 0, () => void 0), cap]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /* -------------------------------------------------------------- submitting */

  async function submit(timeup = false) {
    if (submitting || submitted) return;
    const at = attemptid;
    const epochNow = epoch;
    confirming = false;
    submitting = true;
    submitError = "";

    // A debounced save may still be in flight. Let it land first so the
    // sequencechecks we send are the ones the server has just written.
    await settleSave();
    if (epochNow !== epoch) {
      submitting = false;
      return;
    }

    // Built at call time so a resync in the middle is picked up.
    const payload = () => buildSaveData(questions, answers);

    try {
      let result: QuizSaveResult;
      try {
        result = await api.quizSave(at, payload(), true, timeup, quizPassword.trim() || undefined);
      } catch (e) {
        const msg = String(e);
        // A stale sequence check aborts the whole submission, and the clock may
        // be at zero. Re-read everything and try once more.
        if (!isSequenceError(msg) || !(await refreshAll(at))) throw e;
        if (attempt && attempt.state !== "inprogress") {
          // The re-read revealed Moodle already closed it — likely on time.
          result = { state: attempt.state };
        } else {
          result = await api.quizSave(at, payload(), true, timeup, quizPassword.trim() || undefined);
        }
      }

      if (epochNow !== epoch) return;
      submitted = true;
      finalState = result.state ?? "finished";
      dirty = false;
      changed.clear();
      changedPages.clear();
      if (attempt) attempt.state = finalState;
      await mirror(false);
      // The quiz page's attempt list is now out of date.
      await forget(`quiz:${courseid}:${cmid}`);
    } catch (e) {
      if (epochNow === epoch) submitError = String(e);
    } finally {
      submitting = false;
    }
  }

  function jump(slot: number) {
    document.getElementById(`q-${slot}`)?.scrollIntoView({ block: "start" });
  }

  function fmtAgo(at: number | null, tickNow: number): string {
    if (!at) return "not saved yet";
    const secs = Math.max(0, Math.round((tickNow - at) / 1000));
    if (secs < 5) return "saved just now";
    if (secs < 60) return `saved ${secs}s ago`;
    return `saved ${Math.round(secs / 60)}m ago`;
  }

  /* --------------------------------------------------------------- lifecycle */

  /**
   * Drops everything the previous attempt put on screen.
   *
   * Called when the URL moves to another attempt, so nothing of the old one —
   * questions, answers, timers, sheet state — can be mirrored to the new id.
   */
  function resetForAttempt() {
    epoch += 1;
    if (saveTimer) clearTimeout(saveTimer);
    if (mirrorTimer) clearTimeout(mirrorTimer);
    saveTimer = null;
    mirrorTimer = null;
    saveRun = null;

    detail = null;
    attempt = null;
    questions = [];
    answers = emptyAnswers();
    loading = true;
    loadingLabel = "Loading attempt…";
    error = "";
    needPassword = false;
    passwordError = "";

    saving = false;
    savedAt = null;
    saveError = "";
    dirty = false;

    submitting = false;
    submitted = false;
    finalState = "";
    submitError = "";
    confirming = false;
    lastAutoTry = 0;

    sheetBusy = false;
    sheetNote = "";
    sheetError = "";
    sheetPath = "";
    sheetFuzzy = [];
    sheetMissing = [];
    sheetPending = null;

    changed.clear();
    changedPages.clear();
  }

  onMount(() => {
    shell.register(() => load(true));

    const tick = setInterval(() => {
      now = Date.now();
      // At zero the attempt has to be handed in, and a failed hand-in has to
      // keep being retried: this is the only moment where giving up silently
      // would cost real answers.
      if (
        remaining !== null &&
        remaining <= 0 &&
        !submitted &&
        !closed &&
        Date.now() - lastAutoTry > 15_000
      ) {
        lastAutoTry = Date.now();
        void submit(true);
      }
    }, 1000);

    const autosave = setInterval(() => {
      if (dirty && !saving) void save();
    }, 20_000);

    return () => {
      clearInterval(tick);
      clearInterval(autosave);
      if (saveTimer) clearTimeout(saveTimer);
      if (mirrorTimer) clearTimeout(mirrorTimer);
      if (dirty) void mirror(true);
      shell.unregister();
    };
  });

  /**
   * Loads the attempt the URL points at.
   *
   * SvelteKit reuses this component when only the params change — Back/Forward
   * between attempts, or the quiz page's "resume" link. Without this effect the
   * page would keep the previous attempt's questions, and mirror them under the
   * new id.
   */
  let loadedFor = "";
  $effect(() => {
    const key = `${courseid}/${cmid}/${attemptid}`;
    if (loadedFor === key) return;
    loadedFor = key;
    resetForAttempt();
    void load();
    void loadBank().then((b) => (bankCount = bankSize(b)));
  });
</script>

<div class="page">
  {#if loading}
    <Skeleton block height={40} />
    <p class="loadlabel mono">{loadingLabel}</p>
    <div class="sk"><Skeleton lines={8} /></div>
  {:else if needPassword}
    <div class="cta">
      <div class="ctxt">
        <p class="ct">This quiz is password protected</p>
        <p class="cs">Enter the quiz password to continue this attempt.</p>
        <input
          class="pw"
          type="password"
          placeholder="Quiz password"
          bind:value={quizPassword}
          onkeydown={(e) => e.key === "Enter" && unlock()}
        />
        {#if passwordError}
          <p class="cerr">{passwordError}</p>
        {/if}
      </div>
      <button class="ctabtn primary" onclick={unlock}>Unlock attempt</button>
    </div>
  {:else if error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {:else}
    <ActivityHeader
      {courseid}
      coursename={course?.fullname}
      modname="quiz"
      title={title}
    />

    {#if closed}
      <div class="done">
        <div class="donehead">
          <Icon name={submitted ? "check-circle" : "alert"} size={18} />
          <h2>{submitted ? "Attempt submitted" : "This attempt is closed"}</h2>
          <Badge tone={finalState === "finished" || attempt?.state === "finished" ? "success" : "warn"}>
            {finalState || attempt?.state || "finished"}
          </Badge>
        </div>
        <p class="donetext">
          {#if submitted}
            Moodle accepted the submission. Your answers are stored and grading happens on the
            server.
          {:else}
            Moodle no longer accepts edits for this attempt. Your answers up to the closing time
            were kept.
          {/if}
        </p>
        {#if attempt?.timestart}
          <p class="donetime mono">
            Started {fmtDateTime(attempt.timestart)}
            {#if attempt.timefinish}· finished {fmtDateTime(attempt.timefinish)}{/if}
          </p>
        {/if}
        {#if submitError}
          <div class="inlineerr"><Icon name="alert" size={14} /> {submitError}</div>
        {/if}
        <div class="doneacts">
          <button class="btn" disabled={sheetBusy} onclick={exportSheet}>
            Export sheet
          </button>
          <a class="btn" href={`/activity/quiz/${courseid}/${cmid}`}>Back to quiz</a>
          {#if attempt?.id}
            <a class="btn primary" href={`/activity/quiz/${courseid}/${cmid}/review/${attempt.id}`}>
              Review answers
            </a>
          {/if}
        </div>
      </div>
    {:else}
      <div class="bar">
        <div class="barrow">
          <div class="progress">
            <span class="pq mono">{answeredCount}<span class="psep">/</span>{questions.length}</span>
            <span class="pl">answered</span>
          </div>

          <div class="savestate">
            {#if saving}
              <span class="dot busy"></span> Saving…
            {:else if saveError}
              <span class="dot bad"></span> Not saved
            {:else if savedAt}
              <span class="dot ok"></span> {fmtAgo(savedAt, now)}
            {:else}
              <span class="dot idle"></span> Not saved yet
            {/if}
          </div>

          <div class="tools">
            <button class="mini" disabled={sheetBusy} onclick={exportSheet} title="Write every question and answer to a JSON file in Downloads">
              Export sheet
            </button>
            <button class="mini" disabled={sheetBusy} onclick={() => fileInput?.click()} title="Load answers from a JSON sheet">
              Load answers
            </button>
            <button
              class="mini"
              disabled={sheetBusy}
              onclick={fillFromBank}
              title={bankCount > 0
                ? `Fill from ${bankCount} reviewed answers the app has already seen`
                : "Nothing in the answer bank yet — export a reviewed attempt first"}
            >
              Fill from bank{#if bankCount > 0}<span class="mc mono">{bankCount}</span>{/if}
            </button>
            <input
              bind:this={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              onchange={onFilePicked}
            />
          </div>

          <div class="timer {timerTone}">
            <Icon name="clock" size={14} />
            <span class="mono">{remaining === null ? "no limit" : clock(remaining)}</span>
          </div>

          <button class="btn primary" disabled={submitting} onclick={() => (confirming = true)}>
            {submitting ? "Submitting…" : "Submit attempt"}
          </button>
        </div>

        <nav class="chips" aria-label="Jump to question">
          {#each questions as q (q.slot)}
            <button
              class="chip"
              class:answered={isAnswered(q, answers)}
              class:flagged={answers.flagged[q.slot]}
              title={`Question ${q.number}${isAnswered(q, answers) ? " — answered" : ""}`}
              onclick={() => jump(q.slot)}
            >
              {q.number}
            </button>
          {/each}
        </nav>
      </div>

      {#if saveError}
        <div class="inlineerr">
          <Icon name="alert" size={14} />
          <span>{saveError}</span>
          <button class="link" onclick={() => save()}>Retry</button>
        </div>
      {/if}

      {#if submitError}
        <div class="inlineerr">
          <Icon name="alert" size={14} />
          <span>Submission failed: {submitError}</span>
          <button class="link" onclick={() => submit(false)}>Try again</button>
        </div>
      {/if}

      <div class="questions">
        {#each questions as q (q.slot)}
          {@const blocked = q.blockedByPrevious}
          <article class="q alm-plate" class:blocked id={`q-${q.slot}`}>
            <header class="qh">
              <span class="qn mono">{q.number}</span>
              <span class="qtype">{typeLabel(q.type)}</span>
              <span class="qstate mono">
                {blocked ? "locked" : isAnswered(q, answers) ? "answered" : "blank"}
              </span>
              <div class="qacts">
                {#if !blocked}
                  {#if q.kind === "choice" && isAnswered(q, answers)}
                    <button class="clearans" onclick={() => clearAnswer(q)} title="Remove your answer">
                      <Icon name="close" size={11} /> Clear
                    </button>
                  {/if}
                  <button
                    class="flagbtn"
                    class:on={answers.flagged[q.slot]}
                    onclick={() => toggleFlag(q)}
                    title="Flag this question so it is easy to find again"
                  >
                    <Icon name="alert" size={12} /> {answers.flagged[q.slot] ? "Flagged" : "Flag"}
                  </button>
                {/if}
              </div>
            </header>

            <div class="stem">{@html q.stemHtml}</div>

            {#if blocked}
              <div class="locked">
                <Icon name="info" size={14} />
                <p>
                  This question belongs to a later page. It unlocks once the previous page is
                  submitted — Moodle rejects answers sent before then.
                </p>
              </div>
            {:else if q.kind === "choice"}
              <div class="opts">
                {#each q.options as opt (opt.value)}
                  {@const picked = q.multiple
                    ? (answers.multiple[q.slot] ?? []).includes(opt.value)
                    : answers.choice[q.slot] === opt.value}
                  <label class="opt" class:selected={picked} class:clear={opt.isClear}>
                    <input
                      type={q.multiple ? "checkbox" : "radio"}
                      name={`q${q.slot}`}
                      value={opt.value}
                      checked={picked}
                      onchange={() =>
                        q.multiple
                          ? toggleMulti(q.slot, opt.value, q)
                          : setChoice(q.slot, opt.value, q)}
                    />
                    <span class="okey mono">{opt.isClear ? "—" : opt.key}</span>
                    <span class="otext">{@html opt.html}</span>
                  </label>
                {/each}
              </div>
            {:else if q.kind === "essay"}
              <textarea
                class="essay"
                rows="9"
                spellcheck="false"
                placeholder="Write your answer here. It is saved automatically."
                value={answers.text[q.slot] ?? ""}
                oninput={(e) => setText(q.slot, e.currentTarget.value, q)}
              ></textarea>
              <p class="essaymeta mono">
                {(answers.text[q.slot] ?? "").length} characters · saved with the attempt
              </p>
            {:else}
              <div class="unsupported">
                <Icon name="info" size={14} />
                <p>
                  This question type can't be answered inside LeADS yet. Your other answers are
                  still saved — open the quiz on the Moodle site to answer this one.
                </p>
              </div>
            {/if}
          </article>
        {/each}
      </div>

      <div class="endrow">
        <p class="endtext">
          {#if unanswered.length > 0}
            {unanswered.length} question{unanswered.length === 1 ? "" : "s"} still blank.
          {:else}
            Every question has an answer.
          {/if}
          You can submit whenever you are ready — the timer keeps running until you do.
        </p>
        <button class="btn primary" disabled={submitting} onclick={() => (confirming = true)}>
          Submit attempt
        </button>
      </div>
    {/if}

    {#if sheetNote || sheetError}
      <div class="sheetnote" class:bad={!!sheetError} role="status">
        <Icon name={sheetError ? "alert" : "info"} size={13} />
        <div class="snbody">
          {#if sheetError}
            <p class="sntext">{sheetError}</p>
          {/if}
          {#if sheetNote}
            <p class="sntext">{sheetNote}</p>
          {/if}
          {#if sheetFuzzy.length > 0}
            <ul class="snlist">
              {#each sheetFuzzy as f (f.number)}
                <li>
                  <span class="snno mono">Q{f.number}</span>
                  <span class="snscore mono">{Math.round(f.score * 100)}%</span>
                  <span class="sns">{f.stem.slice(0, 90)}</span>
                </li>
              {/each}
            </ul>
            <p class="snfoot">Matched by wording rather than position — check these.</p>
          {/if}
          {#if sheetMissing.length > 0}
            <ul class="snlist miss">
              {#each sheetMissing as m (m)}
                <li><span class="sns">{m}</span></li>
              {/each}
            </ul>
          {/if}
          {#if sheetPath}
            <p class="snpath mono">{sheetPath}</p>
          {/if}
        </div>
        {#if sheetPath}
          <button class="link" onclick={openExportedSheet}>Open</button>
        {/if}
        {#if sheetPending}
          <button class="link" onclick={confirmSheet}>Replace answers</button>
          <button class="link" onclick={cancelSheet}>Cancel</button>
        {:else}
          <button class="link" onclick={dismissSheet}>Dismiss</button>
        {/if}
      </div>
    {/if}
  {/if}
</div>

{#if confirming}
  <div
    class="scrim"
    role="presentation"
    onclick={(e) => {
      if (e.target === e.currentTarget) confirming = false;
    }}
    onkeydown={(e) => {
      if (e.key === "Escape") confirming = false;
    }}
  >
    <div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="submit-title"
      tabindex="-1"
    >
      <h2 id="submit-title">Submit this attempt?</h2>
      <p class="dtext">
        Moodle stores the answers permanently at this point. You can start another attempt
        afterwards if the quiz allows it.
      </p>

      {#if unanswered.length > 0}
        <div class="dwarn">
          <Icon name="alert" size={14} />
          <div>
            <p class="dwt">
              {unanswered.length} question{unanswered.length === 1 ? " is" : "s are"} still blank
            </p>
            <p class="dwl mono">
              {unanswered.map((q) => q.number).join(", ")}
            </p>
          </div>
        </div>
      {/if}

      <div class="dacts">
        <button class="btn" onclick={() => (confirming = false)}>Keep working</button>
        <button class="btn primary" disabled={submitting} onclick={() => submit(false)}>
          {submitting ? "Submitting…" : "Submit and finish"}
        </button>
      </div>
    </div>
  </div>
{/if}

<style>
  .sk {
    margin-top: var(--sp-4);
  }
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
    flex: none;
    padding: 8px 14px;
    border-radius: var(--r-md);
    border: 1px solid color-mix(in srgb, var(--accent) 55%, transparent);
    background: color-mix(in srgb, var(--accent) 16%, var(--panel));
    color: var(--accent);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .loadlabel {
    margin: var(--sp-3) 0 0;
    font-size: 11.5px;
    color: var(--faint);
  }

  /* ------------------------------------------------------------- buttons */
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--text);
    font: inherit;
    font-size: 12.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .btn:hover {
    border-color: var(--border-strong);
    text-decoration: none;
  }
  .btn.primary {
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    background: color-mix(in srgb, var(--accent) 16%, var(--panel));
    color: var(--accent);
  }
  .btn.primary:hover {
    background: color-mix(in srgb, var(--accent) 26%, var(--panel));
  }
  .btn:disabled {
    opacity: 0.55;
    cursor: default;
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

  /* ------------------------------------------------------------ action bar */
  .bar {
    position: sticky;
    top: 0;
    z-index: 8;
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-2) 0 var(--sp-2);
    background: var(--bg);
    border-bottom: 1px solid var(--border);
    margin-bottom: var(--sp-4);
  }
  .barrow {
    display: flex;
    align-items: center;
    gap: var(--sp-4);
  }
  .progress {
    display: flex;
    align-items: baseline;
    gap: 6px;
  }
  .pq {
    font-size: 17px;
    font-weight: 700;
    color: var(--text-strong);
    font-variant-numeric: tabular-nums;
  }
  .psep {
    color: var(--faint);
    margin: 0 1px;
  }
  .pl {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.09em;
    color: var(--faint);
  }
  .savestate {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    color: var(--muted);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: var(--r-full);
    background: var(--faint);
    flex: none;
  }
  .dot.ok {
    background: var(--success);
  }
  .dot.bad {
    background: var(--danger);
  }
  .dot.busy {
    background: var(--accent);
    animation: pulse 1.1s ease-in-out infinite;
  }
  @keyframes pulse {
    50% {
      opacity: 0.25;
    }
  }
  .timer {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-left: auto;
    padding: 5px 10px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    font-size: 14px;
    font-weight: 650;
    color: var(--text);
    font-variant-numeric: tabular-nums;
  }
  .timer.warn {
    border-color: color-mix(in srgb, var(--warn) 45%, transparent);
    color: var(--warn);
  }
  .timer.danger {
    border-color: color-mix(in srgb, var(--danger) 50%, transparent);
    color: var(--danger);
  }
  .timer.none {
    color: var(--faint);
    font-weight: 550;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    max-height: 58px;
    overflow-y: auto;
  }
  .chip {
    min-width: 25px;
    height: 23px;
    padding: 0 5px;
    display: inline-grid;
    place-items: center;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--faint);
    font-family: var(--font-mono);
    font-size: 10.5px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }
  .chip:hover {
    border-color: var(--border-strong);
    color: var(--text-strong);
  }
  .chip.answered {
    border-color: color-mix(in srgb, var(--success) 40%, transparent);
    background: color-mix(in srgb, var(--success) 12%, transparent);
    color: var(--success);
  }
  .chip.flagged {
    border-color: color-mix(in srgb, var(--warn) 50%, transparent);
    color: var(--warn);
  }

  .inlineerr {
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 9px 12px;
    margin-bottom: var(--sp-3);
    border-radius: var(--r-md);
    border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
    background: color-mix(in srgb, var(--danger) 9%, transparent);
    color: var(--danger);
    font-size: 12px;
  }

  /* ------------------------------------------------------------ quiz sheet */
  .tools {
    display: flex;
    gap: 5px;
  }
  .mini {
    padding: 5px 9px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
    font: inherit;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .mini:hover {
    border-color: var(--border-strong);
    color: var(--text-strong);
  }
  .mini:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .sheetnote {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 9px 12px;
    margin-bottom: var(--sp-3);
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
    font-size: 11.5px;
  }
  .sheetnote.bad {
    border-color: color-mix(in srgb, var(--danger) 45%, transparent);
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    color: var(--danger);
  }
  .sheetnote :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .snbody {
    min-width: 0;
    flex: 1;
  }
  .sntext {
    margin: 0;
  }
  .snlist {
    list-style: none;
    margin: 5px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .snlist li {
    display: flex;
    align-items: baseline;
    gap: 6px;
    min-width: 0;
  }
  .snno {
    flex: none;
    font-size: 10.5px;
    font-weight: 650;
    color: var(--text-strong);
  }
  .snscore {
    flex: none;
    font-size: 10px;
    color: var(--warn);
  }
  .sns {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted);
  }
  .snlist.miss .sns {
    color: var(--danger);
    opacity: 0.85;
  }
  .snfoot {
    margin: 4px 0 0;
    font-size: 10.5px;
    color: var(--faint);
  }
  .mc {
    margin-left: 5px;
    padding: 0 4px;
    border-radius: var(--r-sm);
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    color: var(--accent);
    font-size: 9.5px;
    font-weight: 700;
  }
  .snpath {
    margin: 3px 0 0;
    font-size: 10.5px;
    color: var(--faint);
    word-break: break-all;
  }

  /* ------------------------------------------------------------ questions */
  .questions {
    display: flex;
    flex-direction: column;
    gap: var(--sp-4);
  }
  .q {
    padding: var(--sp-4);
    scroll-margin-top: 96px;
  }
  .q::after { opacity: 0.26; }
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
  .qstate {
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--faint);
  }
  .qacts {
    margin-left: auto;
    display: flex;
    align-items: center;
    gap: 5px;
  }
  .clearans {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 4px 8px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--bg-elev);
    color: var(--faint);
    font: inherit;
    font-size: 10.5px;
    font-weight: 550;
    cursor: pointer;
  }
  .clearans:hover {
    border-color: var(--danger);
    color: var(--danger);
  }
  .flagbtn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 9px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    background: var(--bg-elev);
    color: var(--muted);
    font: inherit;
    font-size: 10.5px;
    font-weight: 550;
    cursor: pointer;
  }
  .flagbtn:hover {
    border-color: var(--border-strong);
    color: var(--text);
  }
  .flagbtn.on {
    border-color: color-mix(in srgb, var(--warn) 50%, transparent);
    background: color-mix(in srgb, var(--warn) 12%, transparent);
    color: var(--warn);
  }

  .stem {
    font-size: 13.5px;
    line-height: 1.68;
    color: var(--text);
    /* Moodle stems arrive as HTML; a `pre-wrap` block or one long URL would
       otherwise push past the card instead of wrapping inside it. */
    overflow-wrap: anywhere;
  }
  .stem :global(p) {
    margin: 0 0 0.55em;
  }
  .stem :global(p:last-child) {
    margin-bottom: 0;
  }
  .stem :global(img) {
    max-width: 100%;
    border-radius: var(--r-md);
  }
  .stem :global(code) {
    font-family: var(--font-mono);
    font-size: 0.92em;
    padding: 1px 4px;
    border-radius: var(--r-md);
    background: var(--bg-elev);
  }
  /* A stem can carry a table (matching-style markup); the narrow-width block at
     the end of this sheet makes it scroll instead of widening the page. */

  /* -------------------------------------------------------------- options */
  .opts {
    display: flex;
    flex-direction: column;
    gap: 5px;
    margin-top: var(--sp-3);
  }
  .opt {
    display: flex;
    align-items: flex-start;
    gap: var(--sp-3);
    padding: 9px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg-elev);
    cursor: pointer;
    transition: border-color var(--t-fast), background var(--t-fast);
  }
  .opt:hover {
    border-color: var(--border-strong);
  }
  .opt.selected {
    border-color: color-mix(in srgb, var(--accent) 55%, transparent);
    background: color-mix(in srgb, var(--accent) 10%, transparent);
  }
  .opt.clear {
    border-style: dashed;
    opacity: 0.85;
  }
  .opt input {
    margin: 2px 0 0;
    accent-color: var(--accent);
    flex: none;
  }
  .okey {
    flex: none;
    min-width: 14px;
    font-size: 11.5px;
    font-weight: 700;
    color: var(--faint);
    padding-top: 1px;
  }
  .opt.selected .okey {
    color: var(--accent);
  }
  .otext {
    font-size: 13px;
    line-height: 1.6;
    color: var(--text);
    overflow-wrap: anywhere;
  }
  .otext :global(p) {
    margin: 0;
  }
  .otext :global(img) {
    max-width: 100%;
  }

  .essay {
    display: block;
    width: 100%;
    margin-top: var(--sp-3);
    padding: 11px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg-elev);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    line-height: 1.65;
    resize: vertical;
    min-height: 160px;
  }
  .essay:focus {
    outline: none;
    border-color: var(--accent);
  }
  .essaymeta {
    margin: 6px 0 0;
    font-size: 10.5px;
    color: var(--faint);
  }

  .unsupported {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding: 10px 12px;
    border-radius: var(--r-md);
    border: 1px solid color-mix(in srgb, var(--warn) 40%, transparent);
    background: color-mix(in srgb, var(--warn) 8%, transparent);
    color: var(--warn);
  }
  .unsupported p {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--muted);
  }

  /* Sequentially blocked: readable, but not an answerable question yet. */
  .q.blocked .stem {
    opacity: 0.75;
  }
  .locked {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-3);
    padding: 10px 12px;
    border-radius: var(--r-md);
    border: 1px solid var(--border);
    border-style: dashed;
    background: var(--bg-elev);
    color: var(--faint);
  }
  .locked :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .locked p {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--muted);
  }

  /* ---------------------------------------------------------------- footer */
  .endrow {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-5);
    margin-top: var(--sp-5);
    padding-top: var(--sp-4);
    border-top: 1px solid var(--border);
  }
  .endtext {
    margin: 0;
    max-width: 62ch;
    font-size: 12.5px;
    line-height: 1.6;
    color: var(--muted);
  }

  /* ----------------------------------------------------------------- done */
  .done {
    border: 1px solid var(--border);
    border-radius: var(--r-lg);
    background: var(--panel);
    padding: var(--sp-5);
  }
  .donehead {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
  }
  .donehead :global(svg) {
    color: var(--success);
    flex: none;
  }
  .donehead h2 {
    margin: 0;
    font-size: 17px;
    font-weight: 650;
    color: var(--text-strong);
  }
  .donetext {
    margin: var(--sp-3) 0 0;
    max-width: 68ch;
    font-size: 13px;
    line-height: 1.65;
    color: var(--muted);
  }
  .donetime {
    margin: var(--sp-2) 0 0;
    font-size: 11.5px;
    color: var(--faint);
  }
  .doneacts {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
  }

  /* --------------------------------------------------------------- dialog */
  .scrim {
    position: fixed;
    inset: 0;
    /* Above the sticky Topbar (40) and the narrow-width action bar (45), below
       the layout's drawer scrim (70). */
    z-index: 60;
    display: grid;
    place-items: center;
    padding: var(--sp-5);
    background: color-mix(in srgb, #000 55%, transparent);
  }
  .dialog {
    width: min(460px, 100%);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-lg);
    background: var(--panel);
    padding: var(--sp-5);
  }
  .dialog h2 {
    margin: 0;
    font-size: 16px;
    font-weight: 650;
    color: var(--text-strong);
  }
  .dtext {
    margin: var(--sp-2) 0 0;
    font-size: 12.5px;
    line-height: 1.65;
    color: var(--muted);
  }
  .dwarn {
    display: flex;
    gap: var(--sp-3);
    margin-top: var(--sp-4);
    padding: 10px 12px;
    border-radius: var(--r-md);
    border: 1px solid color-mix(in srgb, var(--warn) 42%, transparent);
    background: color-mix(in srgb, var(--warn) 9%, transparent);
  }
  .dwarn :global(svg) {
    color: var(--warn);
    flex: none;
    margin-top: 1px;
  }
  .dwt {
    margin: 0;
    font-size: 12px;
    font-weight: 600;
    color: var(--warn);
  }
  .dwl {
    margin: 3px 0 0;
    font-size: 11px;
    color: var(--muted);
    word-break: break-word;
  }
  .dacts {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-3);
    margin-top: var(--sp-5);
  }

  @media (max-width: 820px) {
    .barrow {
      flex-wrap: wrap;
    }
    .timer {
      margin-left: 0;
    }
    .endrow {
      flex-direction: column;
      align-items: flex-start;
    }
  }

  /* ------------------------------------------------------------------ 360dp
     The action bar moves from the top of the screen — the hardest place to
     reach with a thumb — to the bottom edge, and above the phone tab bar
     (BottomNav.svelte, 64px tall, shown at ≤640px). It holds four rows at this
     width (progress/save/timer, sheet tools, question chips, full-width
     Submit), which measures ≈166px, so the page reserves 176px on top of the
     64px the layout already pads the scroll pane with. */
  @media (max-width: 560px) {
    .bar {
      position: fixed;
      /* Bottom edge sits on the top edge of the tab bar, not under it. */
      inset: auto 0 calc(var(--bottom-nav-h, 64px) + env(safe-area-inset-bottom, 0px)) 0;
      top: auto;
      z-index: 45;
      gap: 6px;
      margin-bottom: 0;
      padding: var(--sp-2) var(--sp-3);
      padding-left: calc(var(--sp-3) + env(safe-area-inset-left, 0px));
      padding-right: calc(var(--sp-3) + env(safe-area-inset-right, 0px));
      /* Opaque panel, not --bg: content scrolling behind must be occluded. */
      background: var(--panel);
      border-bottom: none;
      border-top: 1px solid var(--border);
      box-shadow: var(--shadow);
    }
    .page {
      /* The tab-bar height is already reserved by the layout's `.scroll`; this is
         the action bar's own footprint plus a little air (16px padding + a
         23px readout row + 25px tools row + 44px submit + 36px chips + gaps).
         Over-reserving is harmless: it only adds slack at the end of the page. */
      padding-bottom: 176px;
      /* `page-in` animates `transform`, and a transformed ancestor becomes the
         containing block for a fixed child — the bar would ride the page for
         the length of the fade. No fade at this width. */
      animation: none;
    }
    .barrow {
      gap: var(--sp-2);
    }
    .progress {
      flex: none;
      gap: 4px;
    }
    /* One line, always: if the bar's first row wrapped, its height would no
       longer match the space the page reserves for it. */
    .savestate {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 11px;
    }
    .timer {
      /* DOM order is progress → savestate → tools → timer → submit; pull the
         timer up beside the progress so row one is readout + clock, and the
         tools keep their own row. */
      order: 1;
      flex: none;
      margin-left: auto;
      padding: 3px 8px;
      font-size: 13px;
    }
    /* Tools are secondary: one scrollable row instead of wrapping into three. */
    .tools {
      order: 8;
      flex: 1 0 100%;
      min-width: 0;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .tools::-webkit-scrollbar {
      display: none;
    }
    .mini {
      flex: none;
    }
    /* Jump chips: one horizontal row so the bar keeps a predictable height. */
    .chips {
      flex-wrap: nowrap;
      overflow-x: auto;
      overflow-y: hidden;
      max-height: none;
      scrollbar-width: none;
    }
    .chips::-webkit-scrollbar {
      display: none;
    }
    .chip {
      flex: none;
      height: 36px;
      min-width: 40px;
      font-size: 11.5px;
    }
    .barrow > .btn.primary {
      order: 9;
      flex: 1 0 100%;
      min-height: var(--tap, 44px);
    }

    /* Answer rows: the whole row is the target, not just the control. */
    .opt {
      align-items: center;
      min-height: var(--tap, 44px);
      padding: 10px 12px;
      gap: var(--sp-2);
    }
    .opt input {
      margin-top: 0;
      width: 18px;
      height: 18px;
    }
    .okey {
      padding-top: 0;
    }
    .locked {
      align-items: center;
      min-height: var(--tap, 44px);
    }

    /* Question cards go edge to edge: the 13.5px reading column gains the
       gutter back instead of losing it twice. */
    .questions {
      gap: var(--sp-3);
    }
    .q {
      margin: 0 calc(-1 * var(--page-pad));
      padding: var(--sp-3);
      border-left: 0;
      border-right: 0;
      border-radius: 0;
      /* Nothing is sticky at the top of the pane any more — the bar moved to
         the bottom — so a jumped question only needs a little air. */
      scroll-margin-top: var(--sp-4);
    }
    .qh {
      flex-wrap: wrap;
      row-gap: 6px;
    }
    .qacts {
      gap: 4px;
    }
    /* Matching questions ship a real <table>; let it scroll inside the card
       rather than widen the reading column. */
    .stem :global(table) {
      display: block;
      max-width: 100%;
      overflow-x: auto;
    }
    .essay {
      min-height: 140px;
    }
    /* The inline submit at the end of the list is a second way in; give it the
       same full-width, 44px treatment as the bar's. */
    .endrow {
      margin-top: var(--sp-4);
    }
    .endrow .btn {
      width: 100%;
      min-height: var(--tap, 44px);
    }
    .doneacts {
      flex-direction: column;
      gap: var(--sp-2);
    }
    .doneacts .btn {
      width: 100%;
      min-height: var(--tap, 44px);
    }

    .dialog {
      padding: var(--sp-4);
    }
    .dacts {
      flex-direction: column-reverse;
      gap: var(--sp-2);
    }
    .dacts .btn {
      width: 100%;
      min-height: var(--tap, 44px);
    }
  }
</style>