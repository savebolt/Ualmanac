<script lang="ts">
  import { auth } from "$lib/auth.svelte";
  import Button from "$lib/components/Button.svelte";
  import Icon from "$lib/components/Icon.svelte";
  import AlmanacScene from "$lib/components/AlmanacScene.svelte";

  const facts = [
    ["Courses", "Your complete catalogue"],
    ["Assignments", "Moodle calendar"],
    ["Grades", "Per-course breakdown"],
  ];

  let pasting = $state(false);
  let pasted = $state("");

  function submitPasted() {
    const link = pasted.trim();
    if (!link) return;
    void auth.complete(link);
  }
</script>

<div class="wrap">
  <main class="book">
    <section class="cover" aria-label="Ualmanac — a seasonal guide to studies">
      <div class="cover-head">
        <p class="edition">The original study companion <span>✦</span> MMXXVI</p>
        <h1>Ualmanac</h1>
        <p class="cover-sub">A seasonal guide to studies</p>
      </div>
      <div class="scene"><AlmanacScene /></div>
      <p class="cover-foot">Gathered with care <span>·</span> Kept on your device</p>
    </section>

    <section class="entry">
      <header class="mark">
        <p class="eyebrow">Open your almanac</p>
        <h2>A new season<br /><em>of learning.</em></h2>
        <p class="lede">Courses, materials, grades and deadlines — gathered like pressed specimens and bound in midnight blue.</p>
      </header>

      <dl class="facts">
        {#each facts as [k, v] (k)}
          <div class="fact"><dt>{k}</dt><dd>{v}</dd></div>
        {/each}
      </dl>

      {#if auth.waiting}
        <div class="waiting" role="status" aria-live="polite">
          <div class="waiting-head">
            <span class="pulse" aria-hidden="true"></span>
            <p class="waiting-text">Awaiting the browser…</p>
          </div>
          <Button variant="ghost" size="sm" onclick={() => auth.cancelLogin()}>Cancel</Button>
        </div>
      {:else}
        <Button variant="primary" onclick={() => auth.login()} loading={auth.busy}>
          <span class="si seafoam"><Icon name="user" size={16} variant="seafoam" /></span> Enter with OneUPNVJ
        </Button>
      {/if}

      {#if auth.error}<p class="err">{auth.error}</p>{/if}

      <div class="paste">
        <button class="paste-toggle" aria-expanded={pasting} onclick={() => (pasting = !pasting)}>
          <span class="si seafoam"><Icon name="chevron-down" size={13} variant="seafoam" /></span> Paste the link instead
        </button>
        {#if pasting}
          <div class="paste-row">
            <input
              class="paste-input"
              type="text"
              bind:value={pasted}
              placeholder="leads-upnvj://token=…"
              aria-label="Deep link"
              spellcheck="false"
              autocomplete="off"
              onkeydown={(e) => e.key === "Enter" && submitPasted()}
            />
            <Button variant="ghost" size="sm" disabled={!pasted.trim() || auth.busy} onclick={submitPasted}>Submit</Button>
          </div>
        {/if}
      </div>

      <p class="hint">Opens official UPNVJ single sign-on. Your password never touches this application.</p>
      <div class="entry-foot" aria-hidden="true"><span></span><i>✦</i><span></span></div>
    </section>
  </main>
</div>

<style>
  .wrap {
    min-height:calc(100dvh - var(--chrome-h,0px));
    min-height:calc(100dvh - var(--chrome-h,0px) - env(safe-area-inset-top,0px) - env(safe-area-inset-bottom,0px));
    display:grid;
    grid-template-columns:minmax(0,1fr);
    place-items:center;
    padding:40px;
    background:#01143F;
  }
  .book {
    width:min(1000px,100%);
    display:grid;
    grid-template-columns:1.05fr .95fr;
    background:#001030;
    border:6px solid #006080;
    outline:1px solid rgba(128,192,176,.4);
    outline-offset:6px;
    box-shadow:0 12px 36px rgba(0,8,30,.35);
    animation:rise 360ms cubic-bezier(.2,0,0,1) both;
  }
  @keyframes rise { from { opacity:0; transform:translateY(10px); } }
  .cover { display:flex; flex-direction:column; min-width:0; padding:34px 32px 20px; border-right:1px solid rgba(128,192,176,.4); }
  .cover-head { text-align:center; position:relative; z-index:1; }
  .edition { margin:0 0 16px; font-size:.6rem; font-weight:600; letter-spacing:.18em; text-transform:uppercase; color:#80C0B0; }
  .edition span { color:#F2F0E8; padding:0 8px; }
  h1 { margin:0; font-size:clamp(3.8rem,6vw,5.6rem); line-height:.85; letter-spacing:-.05em; font-weight:400; color:#F2F0E8; }
  .cover-sub { margin:14px 0 0; font-size:.67rem; font-weight:500; letter-spacing:.22em; text-transform:uppercase; color:#80C0B0; }
  .scene { height:330px; margin:24px -12px 10px; overflow:hidden; }
  .cover-foot { margin:auto 0 0; padding-top:12px; border-top:1px solid rgba(80,176,176,.25); text-align:center; font-size:.58rem; letter-spacing:.14em; text-transform:uppercase; color:#819EAA; }
  .cover-foot span { color:#80C0B0; padding:0 8px; }
  .entry { display:flex; flex-direction:column; justify-content:center; min-width:0; padding:48px 42px; }
  .eyebrow { margin:0 0 18px; font-size:.63rem; font-weight:600; letter-spacing:.2em; text-transform:uppercase; color:#80C0B0; }
  h2 { margin:0; font-size:3rem; line-height:.95; font-weight:400; letter-spacing:-.035em; }
  h2 em { color:#80C0B0; font-weight:400; }
  .lede { margin:22px 0 24px; font-size:.85rem; line-height:1.7; color:#B5C9CB; }
  .facts { margin:0 0 24px; border-top:1px solid rgba(80,176,176,.25); }
  .fact { display:flex; align-items:center; justify-content:space-between; gap:14px; padding:10px 0; border-bottom:1px solid rgba(80,176,176,.18); }
  .fact dt { font-size:.6rem; color:#80C0B0; text-transform:uppercase; letter-spacing:.15em; font-weight:600; }
  .fact dd { margin:0; font-size:.72rem; color:#B5C9CB; text-align:right; }
  .entry :global(.btn.primary) { width:100%; padding:12px 18px; }
  .err { margin:16px 0 0; font-size:.82rem; color:#D97878; overflow-wrap:anywhere; }
  .waiting { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:8px 8px 8px 12px; border:1px solid rgba(80,176,176,.3); background:#001E50; }
  .waiting-head { display:flex; align-items:center; gap:8px; min-width:0; }
  .waiting-text { margin:0; font-size:.8rem; color:#B5C9CB; }
  .pulse { width:7px; height:7px; flex:none; border-radius:50%; background:#D9B85B; animation:pulse 1.6s ease-in-out infinite; }
  @keyframes pulse { 50% { opacity:.35; } }
  .paste { margin-top:16px; }
  .paste-toggle { display:inline-flex; align-items:center; gap:5px; padding:0; border:none; background:transparent; color:#819EAA; font:inherit; font-size:11.5px; cursor:pointer; }
  .paste-toggle:hover { color:#F2F0E8; }
  .paste-toggle :global(svg) { transform:rotate(-90deg); transition:transform 140ms ease; }
  .paste-toggle[aria-expanded="true"] :global(svg) { transform:none; }
  .paste-row { display:flex; align-items:center; gap:8px; margin-top:10px; }
  .paste-input { flex:1; min-width:0; padding:8px 10px; border:1px solid #007A9A; background:#01143F; color:#F2F0E8; font:inherit; font-size:12px; }
  .paste-input:focus { border-color:#80C8D0; outline:none; }
  .paste-input::placeholder { color:#819EAA; }
  .hint { margin:16px 0 0; font-size:.7rem; line-height:1.65; color:#819EAA; }
  .entry-foot { display:flex; align-items:center; gap:10px; margin-top:24px; color:#50B0B0; }
  .entry-foot span { flex:1; height:1px; background:rgba(80,176,176,.25); }
  .entry-foot i { font-style:normal; font-size:10px; }
  @media (max-width:800px) {
    .wrap { padding:28px; }
    .book { grid-template-columns:1fr; max-width:520px; }
    .cover { padding:28px 28px 16px; border-right:0; border-bottom:1px solid rgba(128,192,176,.4); }
    .scene { height:230px; }
    .entry { padding:36px; }
  }
  @media (max-width:480px) {
    .wrap { padding:22px 18px 32px; }
    .book { border-width:4px; }
    .cover { padding:24px 18px 14px; }
    h1 { font-size:3.7rem; }
    .edition { font-size:.5rem; }
    .scene { height:175px; margin-top:16px; }
    .entry { padding:28px 22px; }
    h2 { font-size:2.6rem; }
    .lede { margin-top:18px; }
  }
  @media (prefers-reduced-motion:reduce) { .book,.pulse { animation:none; } }
</style>
