<script lang="ts">
  /**
   * The submission editor for one assignment.
   *
   * Moodle on this site has `submissiondrafts` off for every assignment, which
   * changes what "save" means: there is no draft stage, so saving *is* handing
   * in. The panel therefore never saves silently — it states plainly that the
   * save is final, and keeps a second confirmation before it happens.
   *
   * Files are the awkward part. `mod_assign_save_submission` does not edit the
   * submission's own files; it *consumes* a draft area. So an edit has to
   * re-upload every file that stays, which is why `assign_copy_submission_files`
   * exists and why the list below distinguishes files already on Moodle from
   * files only picked on this machine.
   *
   * Removal is the exception: it is not a web-service call at all, so it goes
   * through Moodle's own `view.php?action=removesubmission` with the browser
   * session the login window establishes.
   */
  import {
    api,
    type AssignPlugin,
    type AssignmentDetail,
    type FileRef,
    type PickedFile,
  } from "$lib/api";
  import { onMount } from "svelte";
  import { listen } from "@tauri-apps/api/event";
  import { fileMeta } from "$lib/activity";
  import { fmtBytes, fmtDateTime } from "$lib/format";
  import Badge from "./Badge.svelte";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";

  let {
    detail,
    onchanged,
  }: {
    detail: AssignmentDetail;
    /** Re-fetches the assignment so the panel shows what Moodle now holds. */
    onchanged: () => void | Promise<void>;
  } = $props();

  const a = $derived(detail.assignment);
  const st = $derived(detail.status?.lastattempt);
  const plugins = $derived(st?.submission?.plugins ?? []);

  /**
   * Which submission types the assignment accepts.
   *
   * `submission.plugins` is attempt-scoped: Moodle omits it entirely until a
   * submission exists, so an untouched assignment reports no plugins at all and
   * the panel used to conclude it took neither files nor text. The assignment's
   * own `configs` always carry `subtype=assignsubmission`, so they decide what
   * can be added; the attempt's plugins still decide what is already there.
   */
  function enabled(name: string): boolean {
    const hit = (a?.configs ?? []).find(
      (c) => c.subtype === "assignsubmission" && c.plugin === name && c.name === "enabled"
    );
    return hit?.value === "1";
  }

  /** Only these two ever carry student input on this site. */
  const filePlugin = $derived(
    plugins.find((p) => p.type === "file") ??
      (enabled("file") ? ({ type: "file" } as AssignPlugin) : undefined)
  );
  const textPlugin = $derived(
    plugins.find((p) => p.type === "onlinetext") ??
      (enabled("onlinetext") ? ({ type: "onlinetext" } as AssignPlugin) : undefined)
  );

  const existingFiles = $derived(
    (filePlugin?.fileareas ?? []).flatMap((area) => area.files ?? [])
  );
  const existingText = $derived(
    htmlToText(
      textPlugin?.editorfields?.find((f) => f.name === "onlinetext")?.text ?? ""
    )
  );

  /**
   * Moodle stores the online text as HTML, so a plain textarea has to be
   * converted both ways. `stripHtml` flattens everything onto one line, which
   * would silently destroy the student's paragraphs on every edit, so paragraph
   * and line breaks are kept here.
   */
  function htmlToText(html: string): string {
    if (!html) return "";
    return html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/[ \t]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function textToHtml(value: string): string {
    const escaped = value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    return escaped
      .split(/\n{2,}/)
      .map((para) => `<p>${para.replace(/\n/g, "<br>")}</p>`)
      .join("");
  }

  /* ------------------------------------------------------------- settings */

  function config(name: string): string {
    const hit = (a.configs ?? []).find(
      (c) => c.subtype === "assignsubmission" && c.name === name
    );
    return (hit?.value ?? "").trim();
  }

  const maxFiles = $derived(Number(config("maxfilesubmissions")) || 0);
  const maxBytes = $derived(Number(config("maxsubmissionsizebytes")) || 0);
  const typeList = $derived(
    config("filetypeslist")
      .split(/[\s,]+/)
      .map((x) => x.toLowerCase())
      .filter(Boolean)
  );

  /** Moodle says whether the submission can still be touched; believe it. */
  const editable = $derived(
    st?.canedit === true && st?.locked !== true && st?.submissionsenabled !== false
  );

  /** Off here everywhere, but the wording of the button depends on it. */
  const keepsDrafts = $derived(a.submissiondrafts === 1);

  const hasFiles = $derived(existingFiles.length > 0);
  const hasText = $derived(existingText.trim().length > 0);
  const hasSubmission = $derived(hasFiles || hasText);
  const submitted = $derived(st?.submission?.status === "submitted");

  /** Why editing is closed, in the order Moodle itself would refuse. */
  const closedReason = $derived.by(() => {
    if (st?.graded) return "This submission has been graded, so it can no longer be changed.";
    if (st?.locked) return "The lecturer has locked this submission.";
    if (st?.submissionsenabled === false) return "Submissions are closed for this assignment.";
    if (st?.canedit === false && a.cutoffdate)
      return `The cut-off passed on ${fmtDateTime(a.cutoffdate)}.`;
    if (st?.canedit === false) return "Moodle is not accepting changes to this submission.";
    return "";
  });

  /* --------------------------------------------------------------- editor */

  type DraftFile = {
    id: string;
    name: string;
    size: number;
    /** Already on Moodle: it must be copied, not uploaded. */
    existing?: FileRef;
    /** Local only: it must be uploaded. */
    path?: string;
  };

  let editing = $state(false);
  let draft = $state<DraftFile[]>([]);
  let text = $state("");
  let busy = $state(false);
  let phase = $state("");
  let note = $state("");
  let error = $state("");
  /** Which confirmation strip is showing. */
  let confirm = $state<"" | "save" | "remove">("");
  /** Set when removal needs a Moodle browser session first. */
  let needLogin = $state(false);

  const draftWords = $derived(
    text.trim() ? text.trim().split(/\s+/).length : 0
  );

  /** Nothing would be left to send. Moodle refuses that outright. */
  const draftEmpty = $derived(draft.length === 0 && draftWords === 0);

  /** Files on Moodle that the current draft no longer includes. */
  const dropping = $derived(
    existingFiles.filter((f) => !draft.some((d) => d.existing === f))
  );

  function begin() {
    note = "";
    error = "";
    confirm = "";
    draft = existingFiles.map((f, i) => ({
      id: `existing-${i}-${f.filename}`,
      name: f.filename ?? "file",
      size: f.filesize ?? 0,
      existing: f,
    }));
    text = existingText;
    editing = true;
  }

  function cancel() {
    editing = false;
    confirm = "";
    note = "";
    error = "";
    draft = [];
    text = "";
  }

  function dismiss() {
    note = "";
    error = "";
  }

  function extensionOf(name: string): string {
    return name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  }

  /** Enforces the assignment's own limits before anything reaches the network. */
  function accept(picked: PickedFile[]): void {
    error = "";
    if (picked.length === 0) return;

    const rejected: string[] = [];
    for (const file of picked) {
      if (draft.some((d) => d.path === file.path)) continue;
      const ext = extensionOf(file.name);
      if (typeList.length > 0 && !typeList.some((t) => t === ext || t === `.${ext}`)) {
        rejected.push(`${file.name} — only ${typeList.join(", ")} accepted`);
        continue;
      }
      if (maxBytes > 0 && file.size > maxBytes) {
        rejected.push(`${file.name} — ${fmtBytes(file.size)} is over ${fmtBytes(maxBytes)}`);
        continue;
      }
      if (maxFiles > 0 && draft.length >= maxFiles) {
        rejected.push(`${file.name} — only ${maxFiles} files allowed`);
        continue;
      }
      draft = [
        ...draft,
        {
          id: `new-${file.path}`,
          name: file.name,
          size: file.size,
          path: file.path,
        },
      ];
    }

    if (rejected.length > 0) error = rejected.join(" · ");
  }

  async function addFiles() {
    if (busy) return;
    error = "";
    try {
      accept(await api.pickSubmissionFiles());
    } catch (e) {
      error = String(e);
    }
  }

  function drop(file: DraftFile) {
    draft = draft.filter((f) => f.id !== file.id);
    error = "";
  }

  /* ---------------------------------------------------------------- write */

  /**
   * Saves the current draft.
   *
   * Order matters: new files go up first and create the draft area, then the
   * files that stay are copied in. Only then does anything get handed over.
   */
  async function save() {
    confirm = "";
    if (busy) return;
    busy = true;
    note = "";
    error = "";

    const dropped = dropping;

    try {
      let itemid = 0;
      let carried = 0;
      const failures: string[] = [];

      const fresh = draft.filter((f) => f.path);
      if (fresh.length > 0) {
        phase = `Uploading ${fresh.length} ${fresh.length === 1 ? "file" : "files"}…`;
        itemid = (await api.assignUploadFiles(0, fresh.map((f) => f.path!))).itemid;
      }

      const kept = draft.filter((f) => f.existing);
      if (kept.length > 0) {
        phase = `Keeping ${kept.length} ${kept.length === 1 ? "file" : "files"}…`;
        const copied = await api.assignCopyFiles(
          itemid,
          kept.map((f) => f.existing!)
        );
        itemid = copied.itemid;
        carried = copied.copied.length;
        for (const f of copied.failed) failures.push(`${f.filename}: ${f.reason}`);
      }

      phase = keepsDrafts ? "Saving draft…" : "Handing in…";
      // The save always consumes a draft area. To keep no files at all the area
      // has to exist but be empty — that is what makes Moodle delete the files
      // that are missing from it. Only ask for one when there is something to
      // drop, so a text-only assignment saves without an extra round trip.
      let filesItemid: number | null = null;
      if (filePlugin) {
        if (draft.length > 0) filesItemid = itemid;
        else if (existingFiles.length > 0) filesItemid = (await api.assignEmptyDraft()).itemid;
        else filesItemid = 0;
      }
      const body = textPlugin ? textToHtml(text) : null;
      await api.assignSaveSubmission(a.id, filesItemid, body);

      if (keepsDrafts) {
        phase = "Submitting…";
        await api.assignSubmit(a.id, true);
      }

      const bits: string[] = [];
      bits.push(keepsDrafts ? "Draft saved and handed in." : "Submission handed in.");
      if (draft.length > 0) bits.push(`${draft.length} ${draft.length === 1 ? "file" : "files"}`);
      if (carried > 0) bits.push(`${carried} kept`);
      if (dropped.length > 0)
        bits.push(`${dropped.length} ${dropped.length === 1 ? "file" : "files"} removed`);
      if (textPlugin && draftWords > 0) bits.push(`${draftWords} words`);
      note = bits.join(" · ");
      if (failures.length > 0) error = `Some files could not be kept — ${failures.join(" · ")}`;

      editing = false;
      draft = [];
      text = "";
      try {
        await onchanged();
      } catch {
        /* The submission is already in; a failed refresh is not a failed save. */
      }
    } catch (e) {
      error = String(e);
    } finally {
      phase = "";
      busy = false;
    }
  }

  /**
   * Deletes the submission through Moodle's own remove form.
   *
   * It is not a web-service call: `assign::save_submission` refuses an empty
   * submission before any plugin runs, so saving nothing can never delete
   * anything. The assignment page's *Remove submission* button instead hits
   * `view.php?action=removesubmission`, guarded by a session key — which is why
   * this can answer `needs_login` on a fresh launch.
   */
  async function remove() {
    confirm = "";
    if (busy) return;
    busy = true;
    phase = "Removing…";
    note = "";
    error = "";
    needLogin = false;
    try {
      await api.assignRemove(a.cmid, a.id);
      note = "Submission removed.";
      try {
        await onchanged();
      } catch {
        /* Removed either way; the refreshed view catches up on reload. */
      }
    } catch (e) {
      const msg = String(e);
      if (msg.includes("needs_login")) needLogin = true;
      else error = msg;
    } finally {
      phase = "";
      busy = false;
    }
  }

  /** Opens the login window; the removal runs once the session is captured. */
  async function signIn() {
    error = "";
    try {
      await api.openWebSession();
    } catch (e) {
      error = String(e);
    }
  }

  onMount(() => {
    let off: (() => void) | undefined;
    listen("web-session-ready", () => {
      if (needLogin) void remove();
    }).then((fn) => (off = fn));
    return () => off?.();
  });

  /* ------------------------------------------------------------------ view */

  const tone = $derived.by(() => {
    if (st?.graded) return "success" as const;
    if (submitted) return "accent" as const;
    if (st?.locked) return "muted" as const;
    return "warn" as const;
  });

  const stateLabel = $derived.by(() => {
    if (st?.graded) return "Graded";
    if (submitted) return "Submitted";
    if (st?.locked) return "Locked";
    if (st?.cansubmit) return "Not submitted";
    return hasSubmission ? "Draft" : "Nothing yet";
  });

  const saveLabel = $derived(
    keepsDrafts ? "Save and hand in" : hasSubmission ? "Save changes" : "Submit"
  );
</script>

<section class="block alm-plate">
  <div class="head">
    <h2 class="bh">Your submission</h2>
    <Badge tone={tone}>{stateLabel}</Badge>
  </div>

  {#if note || error}
    <div class="msg" class:bad={!!error} role="status">
      <Icon name={error ? "alert" : "check-circle"} size={13} />
      <div class="mbody">
        {#if error}<p class="mtext">{error}</p>{/if}
        {#if note}<p class="mtext">{note}</p>{/if}
      </div>
      <button class="link" onclick={dismiss}>Dismiss</button>
    </div>
  {/if}

  {#if st?.submission?.timemodified && hasSubmission}
    <p class="stamp mono">Updated {fmtDateTime(st.submission.timemodified)}</p>
  {/if}

  {#if !editing}
    {#if hasFiles}
      <ul class="files">
        {#each existingFiles as f, i (f.fileurl ?? i)}
          {@const meta = fileMeta(f.mimetype, f.filename)}
          <li class="file">
            <span class="ic {meta.tone}"><Icon name={meta.icon} size={15} /></span>
            <span class="body">
              <span class="name">{f.filename ?? "file"}</span>
              <span class="meta mono">
                {#if f.filesize}{fmtBytes(f.filesize)}{/if}
                {#if f.timemodified}· {fmtDateTime(f.timemodified)}{/if}
              </span>
            </span>
            {#if f.fileurl}
              <button
                class="link"
                disabled={busy}
                onclick={async () => {
                  try {
                    await api.openPath(await api.downloadFile(f.fileurl!, f.filename ?? "download"));
                  } catch (e) {
                    error = String(e);
                  }
                }}
              >
                Open
              </button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}

    {#if hasText}
      <div class="text-block">
        <p class="text-label">Online text</p>
        <p class="text-body">{existingText}</p>
      </div>
    {/if}

    {#if !hasSubmission}
      <p class="none">Nothing has been added yet.</p>
    {/if}

    {#if editable && (filePlugin || textPlugin)}
      <div class="acts">
        <Button variant="primary" size="sm" disabled={busy} onclick={begin}>
          {hasSubmission ? "Edit submission" : "Add submission"}
        </Button>
        {#if hasSubmission}
          <Button
            variant="danger"
            size="sm"
            disabled={busy}
            onclick={() => (confirm = "remove")}
          >
            Remove submission
          </Button>
        {/if}
        {#if busy}<span class="phase mono">{phase}</span>{/if}
      </div>
      {#if hasSubmission && filePlugin && existingFiles.length > 1}
        <p class="hint">
          Drop single files in the editor; this removes the whole submission.
        </p>
      {/if}

      {#if confirm === "remove"}
        <div class="confirm" role="alertdialog" aria-label="Remove submission">
          <p class="ct">
            Remove the submission? Its files and any online text are deleted from
            Moodle. This cannot be undone.
          </p>
          <div class="cacts">
            <Button variant="ghost" size="sm" onclick={() => (confirm = "")}>Cancel</Button>
            <Button variant="danger" size="sm" disabled={busy} onclick={remove}>Remove</Button>
          </div>
        </div>
      {/if}

      {#if needLogin}
        <div class="confirm login" role="alertdialog" aria-label="Sign in to remove">
          <p class="ct">
            Moodle deletes a submission through its own web form, and that needs a
            browser session — the API token cannot do it. Sign in; the submission is
            removed as soon as the window closes.
          </p>
          <div class="cacts">
            <Button variant="ghost" size="sm" onclick={() => (needLogin = false)}>Not now</Button>
            <Button variant="primary" size="sm" disabled={busy} onclick={signIn}>Sign in</Button>
          </div>
        </div>
      {/if}
    {:else if !editable}
      <p class="closed">{closedReason}</p>
    {:else}
      <p class="closed">This assignment does not take a file or text submission.</p>
    {/if}
  {:else}
    <!-- Editing -->
    {#if filePlugin}
      <div class="fhead">
        <span class="flabel">Files</span>
        {#if maxFiles > 0 || maxBytes > 0}
          <span class="flimit mono">
            {#if maxFiles > 0}{draft.length}/{maxFiles}{/if}
            {#if maxFiles > 0 && maxBytes > 0}·{/if}
            {#if maxBytes > 0}up to {fmtBytes(maxBytes)} each{/if}
          </span>
        {/if}
      </div>

      {#if draft.length === 0}
        <p class="none">No files selected.</p>
      {:else}
        <ul class="files">
          {#each draft as f (f.id)}
            {@const meta = fileMeta(undefined, f.name)}
            <li class="file">
              <span class="ic {meta.tone}"><Icon name={meta.icon} size={15} /></span>
              <span class="body">
                <span class="name">{f.name}</span>
                <span class="meta mono">
                  {#if f.size}{fmtBytes(f.size)}{/if}
                  {#if f.existing}· kept{/if}
                </span>
              </span>
              <button
                class="xbtn"
                disabled={busy}
                title="Remove from the submission"
                aria-label="Remove {f.name}"
                onclick={() => drop(f)}
              >
                <Icon name="close" size={13} />
              </button>
            </li>
          {/each}
        </ul>
      {/if}

      <div class="acts">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || (maxFiles > 0 && draft.length >= maxFiles)}
          onclick={addFiles}
        >
          Add files
        </Button>
        {#if busy}<span class="phase mono">{phase}</span>{/if}
      </div>
    {/if}

    {#if dropping.length > 0}
      <p class="dropnote">
        <Icon name="alert" size={12} />
        <span>
          {dropping.length} {dropping.length === 1 ? "file" : "files"} will be deleted
          when this is saved — {dropping.map((f) => f.filename ?? "file").join(", ")}.
        </span>
      </p>
    {/if}

    {#if textPlugin}
      <div class="fhead">
        <span class="flabel">Online text</span>
        <span class="flimit mono">{draftWords} words</span>
      </div>
      <textarea
        class="editor"
        bind:value={text}
        disabled={busy}
        rows="8"
        placeholder="Type your answer…"
        aria-label="Online text"
      ></textarea>
    {/if}

    <div class="foot">
      <Button variant="ghost" size="sm" disabled={busy} onclick={cancel}>Cancel</Button>
      <Button
        variant="primary"
        size="sm"
        disabled={busy || draftEmpty || (!filePlugin && !textPlugin)}
        onclick={() => (confirm = "save")}
      >
        {saveLabel}
      </Button>
    </div>

    {#if draftEmpty}
      <p class="blocknote">
        {#if hasSubmission}
          Nothing is left in the draft. Moodle refuses a submission with nothing in
          it — use Remove submission if the whole thing should go, or add a
          replacement.
        {:else}
          Add a file or some text before handing in.
        {/if}
      </p>
    {/if}

    {#if confirm === "save"}
      <div class="confirm" role="alertdialog" aria-label="Confirm submission">
        <p class="ct">
          {#if keepsDrafts}
            This saves the submission and hands it in for grading.
          {:else}
            This hands the submission in. There is no draft stage on this assignment, so
            Moodle records it immediately.
          {/if}
          {#if a.cutoffdate && a.cutoffdate * 1000 > Date.now()}
            You can still edit it until {fmtDateTime(a.cutoffdate)}.
          {/if}
          {#if draft.length > 0}
            {draft.length} {draft.length === 1 ? "file" : "files"} attached.
          {/if}
          {#if dropping.length > 0}
            {dropping.length} {dropping.length === 1 ? "file" : "files"} will be
            deleted from the submission.
          {/if}
        </p>
        <div class="cacts">
          <Button variant="ghost" size="sm" onclick={() => (confirm = "")}>Cancel</Button>
          <Button variant="primary" size="sm" disabled={busy} onclick={save}>
            {keepsDrafts ? "Hand in" : "Submit"}
          </Button>
        </div>
      </div>
    {/if}
  {/if}
</section>

<style>
  .block {
    padding: var(--sp-4);
  }
  .block::after { opacity: 0.28; }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-3);
    margin-bottom: var(--sp-3);
    padding-bottom: 9px;
    border-bottom: 1px solid rgba(80,176,176,0.16);
  }
  .bh {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-family: var(--font-display, "Cormorant Garamond", serif);
    font-size: 1.08rem;
    font-weight: 600;
    text-transform: none;
    letter-spacing: 0;
    color: var(--text-strong);
  }
  .bh::before { content:""; width:7px; height:7px; flex:none; background:var(--color-seafoam, #50B0B0); clip-path:polygon(50% 0,59% 41%,100% 50%,59% 59%,50% 100%,41% 59%,0 50%,41% 41%); }
  .stamp {
    margin: 0 0 var(--sp-3);
    font-size: 10.5px;
    color: var(--faint);
  }

  .files {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .file {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: 9px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--panel-2);
  }
  .ic {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    flex: none;
    border-radius: var(--r-sm);
    background: var(--bg-elev);
    color: var(--muted);
  }
  .ic.danger {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 15%, transparent);
  }
  .ic.accent {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 15%, transparent);
  }
  .ic.success {
    color: var(--success);
    background: color-mix(in srgb, var(--success) 15%, transparent);
  }
  .ic.warn {
    color: var(--warn);
    background: color-mix(in srgb, var(--warn) 15%, transparent);
  }
  .ic.info {
    color: var(--info);
    background: color-mix(in srgb, var(--info) 15%, transparent);
  }
  .body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .name {
    font-size: 13px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .meta {
    font-size: 10.5px;
    color: var(--faint);
  }
  .xbtn {
    flex: none;
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--faint);
    cursor: pointer;
  }
  .xbtn:hover:not(:disabled) {
    border-color: var(--danger);
    color: var(--danger);
  }

  .text-block {
    margin-top: var(--sp-3);
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--panel-2);
  }
  .text-label {
    margin: 0 0 4px;
    font-size: 10.5px;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--faint);
  }
  .text-body {
    margin: 0;
    font-size: 13px;
    line-height: 1.65;
    color: var(--text);
    white-space: pre-wrap;
  }

  .fhead {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sp-3);
    margin: var(--sp-3) 0 var(--sp-2);
  }
  .fhead:first-child {
    margin-top: 0;
  }
  .flabel {
    font-size: 11px;
    font-weight: 650;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }
  .flimit {
    font-size: 10.5px;
    color: var(--faint);
  }

  .editor {
    width: 100%;
    box-sizing: border-box;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg-elev);
    color: var(--text);
    font-family: inherit;
    font-size: 13px;
    line-height: 1.65;
    resize: vertical;
  }
  .editor:focus {
    outline: none;
    border-color: var(--accent);
  }

  .acts {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }
  .foot {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-2);
    margin-top: var(--sp-4);
    padding-top: var(--sp-3);
    border-top: 1px solid var(--border);
  }
  .phase {
    font-size: 10.5px;
    color: var(--faint);
  }

  .none {
    margin: 0;
    font-size: 12.5px;
    color: var(--faint);
  }
  .hint {
    margin: var(--sp-2) 0 0;
    font-size: 11.5px;
    line-height: 1.55;
    color: var(--faint);
  }
  .dropnote,
  .blocknote {
    margin: var(--sp-3) 0 0;
    padding: 8px 10px;
    border: 1px solid color-mix(in srgb, var(--warn) 35%, var(--border));
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--warn) 7%, transparent);
    font-size: 11.5px;
    line-height: 1.55;
    color: var(--text);
  }
  .dropnote {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin-top: var(--sp-2);
  }
  .dropnote :global(svg) {
    flex: none;
    margin-top: 2px;
    color: var(--warn);
  }
  .closed {
    margin: var(--sp-3) 0 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--muted);
  }

  .msg {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 8px 11px;
    margin-bottom: var(--sp-3);
    border: 1px solid color-mix(in srgb, var(--success) 35%, var(--border));
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--success) 8%, transparent);
    font-size: 11.5px;
    color: var(--text);
  }
  .msg.bad {
    border-color: color-mix(in srgb, var(--danger) 40%, var(--border));
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    color: var(--danger);
  }
  .msg :global(svg) {
    flex: none;
    margin-top: 1px;
  }
  .mtext {
    margin: 0;
    line-height: 1.55;
  }
  .mbody {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .confirm {
    margin-top: var(--sp-3);
    padding: 10px 12px;
    border: 1px solid color-mix(in srgb, var(--warn) 40%, var(--border));
    border-radius: var(--r-md);
    background: color-mix(in srgb, var(--warn) 8%, transparent);
  }
  .confirm.login {
    border-color: color-mix(in srgb, var(--accent) 40%, var(--border));
    background: color-mix(in srgb, var(--accent) 7%, transparent);
  }
  .ct {
    margin: 0;
    font-size: 12px;
    line-height: 1.6;
    color: var(--text);
  }
  .cacts {
    display: flex;
    justify-content: flex-end;
    gap: var(--sp-2);
    margin-top: var(--sp-3);
  }

  .link {
    flex: none;
    border: 0;
    background: none;
    padding: 0;
    color: var(--accent);
    font: inherit;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: underline;
    align-self: center;
  }

  /* Below 560 the panel is the full column: no gutter of its own to give back,
     and the two actions a student depends on — Add/Edit submission and the
     final Submit — stack full-width so neither is clipped off the edge. The
     panel is the only place a submission happens, so the submit button keeps a
     real hit area rather than the 12px text height it would otherwise get. */
  @media (max-width: 560px) {
    .block {
      padding: var(--sp-3);
      border-radius: var(--r-md);
    }
    .head {
      align-items: flex-start;
      flex-wrap: wrap;
    }

    .file {
      gap: var(--sp-2);
      padding: 9px 10px;
    }
    .name {
      white-space: normal;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow-wrap: anywhere;
    }

    .foot {
      flex-direction: column-reverse;
      align-items: stretch;
      gap: var(--sp-2);
    }
    .foot :global(.btn),
    .cacts :global(.btn) {
      width: 100%;
      min-height: var(--tap, 44px);
      justify-content: center;
    }
    /* `Add files` is the file picker: full width, and tall enough to tap. */
    .acts {
      flex-direction: column;
      align-items: stretch;
    }
    .acts :global(.btn) {
      width: 100%;
      min-height: var(--tap, 44px);
      justify-content: center;
    }
    .cacts {
      flex-direction: column-reverse;
      align-items: stretch;
    }
    .phase {
      text-align: center;
    }

    .editor {
      min-height: calc(var(--tap, 44px) * 3);
    }
    .msg {
      flex-wrap: wrap;
    }
    .msg .link {
      min-height: var(--tap, 44px);
      align-self: flex-start;
      text-align: left;
    }
  }
</style>