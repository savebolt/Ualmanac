<script lang="ts">
  /**
   * Submission comments on one assignment.
   *
   * The plugin keys each call on two different ids: `cmid` is the comment
   * context and `submissionid` is its itemid. Passing the module id in place of
   * the submission id silently reads another student's thread, so both are
   * required props rather than derived here.
   *
   * Moodle returns comments newest first. Reading order is oldest first, so the
   * list is reversed once on load instead of being re-sorted on every render.
   *
   * Posting takes plain text, not HTML: the store applies FORMAT_MOODLE, which
   * escapes markup and keeps the line breaks, so HTML would be shown literally.
   *
   * Deleting is offered only where Moodle's own `delete` flag says so, and takes
   * two clicks. A removed comment disappears from the list rather than showing a
   * tombstone, so the row is dropped locally instead of refetching.
   */
  import { api, type MoodleComment } from "$lib/api";
  import { fmtDateTime, personName } from "$lib/format";
  import { profileStore } from "$lib/profile.svelte";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";
  import MoodleHtml from "./MoodleHtml.svelte";

  let {
    cmid,
    submissionid,
    canpost,
  }: {
    /** Comment context instance. */
    cmid: number;
    /** The submission the comments hang off. */
    submissionid: number;
    /** False once the assignment is locked, graded, or closed for submissions. */
    canpost: boolean;
  } = $props();

  let comments = $state<MoodleComment[]>([]);
  let loading = $state(true);
  /** Load failure: shown as a line, because an empty list would be a lie. */
  let loadError = $state("");
  /**
   * Moodle's own answer to "may this user post here?". The page flag is only a
   * fast guess from the submission status; a graded or locked submission can
   * still come back with `canpost: false`, and the composer follows Moodle.
   */
  let serverCanPost = $state(true);

  let draft = $state("");
  let busy = $state(false);
  let note = $state("");
  let postError = $state("");

  /**
   * Removal is two clicks, because a comment cannot be restored. `armedId` is
   * the comment waiting for confirmation, `removingId` the one in flight; they
   * are separate so a failed call can clear the guard without losing the row.
   */
  let armedId = $state<number | null>(null);
  let removingId = $state<number | null>(null);
  let removeError = $state("");

  /** No word-count rule here: Moodle accepts any non-empty text. */
  const ready = $derived(draft.trim().length > 0);

  /**
   * The site returns `[[fullnamedisplay]]` as every commenter's name: Moodle
   * builds it from its `fullnamedisplay` language string, and that string is
   * missing here, so the raw placeholder comes through the web service. Printing
   * it would be worse than showing no name, and inventing a real one is not an
   * option, so an unusable name falls back to "You" for the signed-in account and
   * to a neutral label for anyone else.
   */
  function displayName(c: MoodleComment): string {
    const name = personName(c.fullname);
    return name || (c.userid != null && c.userid === profileStore.data?.userid ? "You" : "Participant");
  }

  /* ---------------------------------------------------------------- load */

  async function load() {
    loading = true;
    loadError = "";
    try {
      const res = await api.assignComments(cmid, submissionid);
      comments = [...(res?.comments ?? [])].reverse();
      serverCanPost = res?.canpost !== false;
    } catch (e) {
      loadError = String(e);
    } finally {
      loading = false;
    }
  }

  /**
   * Loads on mount and again when the pair changes: SvelteKit reuses this
   * component when one assignment replaces another, so mount alone would leave
   * the previous submission's thread on screen.
   */
  let loadedFor = $state("");
  $effect(() => {
    const key = `${cmid}:${submissionid}`;
    if (loadedFor === key) return;
    loadedFor = key;
    void load();
  });

  /* ---------------------------------------------------------------- post */

  /**
   * The posted record comes back as JSON of unknown exact shape: the web-service
   * answers with a one-item list, and some versions wrap the entry further.
   * Anything unrecognisable falls back to a reload, so the list is never built
   * from a guess.
   */
  function asComment(raw: unknown): MoodleComment | null {
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (!first || typeof first !== "object") return null;
    const obj = first as Record<string, unknown>;
    const inner = obj.comment;
    const candidate = (inner && typeof inner === "object" ? inner : obj) as MoodleComment;
    if (typeof candidate.id !== "number" && typeof candidate.content !== "string") return null;
    return candidate;
  }

  async function post() {
    if (busy || !ready) return;
    busy = true;
    note = "";
    postError = "";
    try {
      // Plain text: Moodle stores comments as FORMAT_MOODLE and applies its own
      // formatting, so markup would show up as literal tags.
      const result = await api.assignAddComment(cmid, submissionid, draft.trim());
      const posted = asComment(result);
      if (posted) {
        comments = [...comments, posted];
        loadError = "";
      } else {
        await load();
      }
      draft = "";
      note = "Comment posted.";
    } catch (e) {
      postError = String(e);
    } finally {
      busy = false;
    }
  }

  /* -------------------------------------------------------------- remove */

  /** Whether this row may offer a remove action at all. */
  function canDelete(c: MoodleComment): boolean {
    return c.delete === true && typeof c.id === "number";
  }

  function armRemove(id: number) {
    if (busy || removingId !== null) return;
    removeError = "";
    armedId = armedId === id ? null : id;
  }

  /**
   * Deletes once armed. The row is dropped from the local list instead of being
   * refetched: Moodle removes it outright rather than flagging it, so a reload
   * would look identical and only cost a round trip.
   */
  async function remove(c: MoodleComment) {
    if (busy || removingId !== null || typeof c.id !== "number") return;
    if (armedId !== c.id) {
      armRemove(c.id);
      return;
    }
    const id = c.id;
    removingId = id;
    removeError = "";
    note = "";
    try {
      await api.assignDeleteComment(id);
      comments = comments.filter((x) => x.id !== id);
      armedId = null;
      note = "Comment removed.";
    } catch (e) {
      // Moodle refuses with `nopermissiontodelentry` when its own `delete` flag
      // was stale, so the message is shown verbatim rather than swallowed.
      removeError = String(e);
      armedId = null;
    } finally {
      removingId = null;
    }
  }
</script>

<section class="block alm-plate">
  <div class="head">
    <h2 class="bh">Comments</h2>
    {#if !loading && !loadError && comments.length > 0}
      <span class="cnt mono">{comments.length}</span>
    {/if}
  </div>

  {#if loading}
    <p class="line">Loading comments…</p>
  {:else if loadError}
    <p class="line">
      {loadError}
      <button class="retry" onclick={() => load()}>Retry</button>
    </p>
  {:else if comments.length === 0}
    <p class="line">No comments yet.</p>
  {:else}
    <ul class="list">
      {#each comments as c, i (c.id ?? i)}
        <li class="cmt">
          <div class="chead">
            <span class="cname">{displayName(c)}</span>
            {#if c.timecreated}
              <span class="ctime mono">{fmtDateTime(c.timecreated)}</span>
            {/if}
            {#if canDelete(c)}
              {@const armed = armedId === c.id}
              <button
                class="rm"
                class:armed
                disabled={busy || removingId !== null}
                aria-label={armed ? "Confirm removing this comment" : "Remove this comment"}
                onclick={() => remove(c)}
                onblur={() => {
                  if (armedId === c.id) armedId = null;
                }}
              >
                {#if removingId === c.id}
                  Removing…
                {:else if armed}
                  Remove?
                {:else}
                  <Icon name="logout" size={12} />
                  Remove
                {/if}
              </button>
            {/if}
          </div>
          <MoodleHtml html={c.content ?? ""} />
        </li>
      {/each}
    </ul>
  {/if}

  {#if removeError}
    <p class="err">{removeError}</p>
  {/if}
  {#if note}
    <p class="note done"><Icon name="check-circle" size={12} />{note}</p>
  {/if}

  {#if canpost && serverCanPost}
    <div class="composer">
      <textarea
        class="editor"
        bind:value={draft}
        disabled={busy}
        rows="3"
        placeholder="Write a comment…"
        aria-label="Comment"
      ></textarea>
      <div class="cacts">
        <Button variant="primary" size="sm" disabled={busy || !ready} onclick={post} loading={busy}>
          Add comment
        </Button>
      </div>
      {#if postError}
        <p class="err">{postError}</p>
      {/if}
    </div>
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
    gap: var(--sp-2);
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
  .cnt {
    font-size: 9.5px;
    color: var(--faint);
    background: var(--color-bg-deep, #001030);
    padding: 1px 6px;
    border: 1px solid rgba(80,176,176,0.22);
    border-radius: 1px;
  }

  .line {
    margin: 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .retry {
    border: 0;
    background: none;
    padding: 0;
    margin-left: 4px;
    color: var(--accent);
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: underline;
  }

  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
  }
  .cmt {
    padding: 10px 0;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  }
  .cmt:first-child {
    padding-top: 0;
  }
  .cmt:last-child {
    padding-bottom: 0;
    border-bottom: none;
  }
  .chead {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    flex-wrap: wrap;
    margin-bottom: 4px;
  }
  .cname {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--text-strong);
  }
  .ctime {
    font-size: 10.5px;
    color: var(--muted);
  }
  /**
   * Destructive action, so it stays muted until hovered and turns into the
   * danger tone once armed. `margin-left: auto` keeps it on the right of the
   * head row without its own wrapper.
   */
  .rm {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 0;
    background: none;
    padding: 0;
    font: inherit;
    font-size: 11px;
    color: var(--faint);
    cursor: pointer;
  }
  .rm:hover:not(:disabled) {
    color: var(--danger);
  }
  .rm.armed {
    color: var(--danger);
    font-weight: 600;
  }
  .rm:disabled {
    cursor: default;
    opacity: 0.6;
  }
  .rm :global(svg) {
    flex: none;
  }

  .composer {
    margin-top: var(--sp-3);
    padding-top: var(--sp-3);
    border-top: 1px solid var(--border);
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
  .cacts {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    margin-top: var(--sp-2);
  }
  .note {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11.5px;
    color: var(--success);
  }
  /**
   * The feedback line now sits under the list rather than inside the composer,
   * because a comment can be removed when the composer is hidden.
   */
  .note.done {
    margin: var(--sp-2) 0 0;
    font-size: 11.5px;
  }
  .note :global(svg) {
    flex: none;
  }
  .err {
    margin: var(--sp-2) 0 0;
    font-size: 11.5px;
    line-height: 1.55;
    color: var(--danger);
    overflow-wrap: anywhere;
  }

  /* Below 560 the thread is the full width of a phone: the panel gutter
     shrinks, the author line wraps instead of pushing "Remove" off the row,
     and an unbroken name or URL wraps inside the card rather than through it.
     The composer is a plain block child, so the only thing that could overflow
     it is its own text, which wraps. */
  @media (max-width: 560px) {
    .block {
      padding: var(--sp-3);
      border-radius: var(--r-md);
    }
    .cmt {
      padding: 10px 0;
    }
    .chead {
      gap: 6px;
    }
    .cname {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .ctime {
      overflow-wrap: anywhere;
    }
    /* Replies are not visually nested here (the list is flat), but the
       destructive action is pinned right; on a phone it drops under the author
       instead of shrinking the timestamp. */
    .rm {
      margin-left: auto;
      min-height: var(--tap, 44px);
    }
    .editor {
      min-height: calc(var(--tap, 44px) * 2);
    }
    .cacts {
      justify-content: stretch;
    }
    .cacts :global(.btn) {
      width: 100%;
      min-height: var(--tap, 44px);
      justify-content: center;
    }
    .line {
      overflow-wrap: anywhere;
    }
  }
</style>
