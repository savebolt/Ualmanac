<script lang="ts">
  import { profileStore, initials } from "$lib/profile.svelte";
  import { personName } from "$lib/format";
  import { auth } from "$lib/auth.svelte";
  import { accountsStore } from "$lib/accounts.svelte";
  import Icon from "./Icon.svelte";
  import Button from "./Button.svelte";
  import SyncStatus from "./SyncStatus.svelte";
  import ThemeSwitcher from "./ThemeSwitcher.svelte";
  import { clearPageMemory } from "$lib/memory";
  import Ornament from "./Ornament.svelte";

  let {
    title,
    onrefresh,
    refreshing = false,
    ontogglemenu,
    onback,
    onforward,
    canback = false,
    canforward = false,
    backtitle = "Back",
    forwardtitle = "Forward",
  }: {
    title: string;
    onrefresh?: () => void;
    refreshing?: boolean;
    ontogglemenu?: () => void;
    onback?: () => void;
    onforward?: () => void;
    canback?: boolean;
    canforward?: boolean;
    backtitle?: string;
    forwardtitle?: string;
  } = $props();

  let menuOpen = $state(false);

  async function doLogout() {
    menuOpen = false;
    profileStore.clear();
    clearPageMemory();
    await auth.logout();
    location.href = "/";
  }
  function doSwitch(id: string) {
    menuOpen = false;
    void accountsStore.switch(id);
  }
  function doAdd() { void accountsStore.add(); }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !menuOpen) return;
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable) return;
    menuOpen = false;
    e.preventDefault();
  }
</script>

<header class="top" data-tauri-drag-region>
  <div class="top-inner" data-tauri-drag-region>
    <div class="left" data-tauri-drag-region>
      {#if ontogglemenu}
        <button class="icon-btn burger" onclick={ontogglemenu} aria-label="Toggle navigation">
          <Icon name="menu" size={18} />
        </button>
      {/if}
      {#if onback || onforward}
        <div class="navbtns" data-tauri-drag-region>
          <button class="icon-btn nav-arrow" onclick={onback} disabled={!canback} title={backtitle} aria-label={backtitle}>
            <Icon name="arrow-left" size={16} />
          </button>
          <button class="icon-btn nav-arrow" onclick={onforward} disabled={!canforward} title={forwardtitle} aria-label={forwardtitle}>
            <Icon name="arrow-right" size={16} />
          </button>
        </div>
      {/if}
      <div class="title-wrap" data-tauri-drag-region>
        <span class="title-eyebrow mono" data-tauri-drag-region>Almanac /</span>
        <h1 class="title" data-tauri-drag-region>{title}</h1>
      </div>
    </div>

    <div class="right" data-tauri-drag-region>
      <div class="syncWrap"><SyncStatus /></div>
      {#if onrefresh}
        <Button size="sm" variant="ghost" onclick={onrefresh} loading={refreshing} title="Refresh now">
          <Icon name="refresh" size={14} />
          <span class="hide-sm">Refresh</span>
        </Button>
      {/if}
      <ThemeSwitcher />

      <div class="profile">
        <button class="avatar" onclick={() => (menuOpen = !menuOpen)} aria-expanded={menuOpen}>
          {#if profileStore.data?.userpictureurl}
            <img src={profileStore.data.userpictureurl} alt="" />
          {:else}
            <span>{initials(personName(profileStore.data?.fullname))}</span>
          {/if}
        </button>

        {#if menuOpen}
          <div class="menu">
            <div class="who">
              <Ornament variant="star4" size={10} />
              <p class="nm">{personName(profileStore.data?.fullname, "Signed in")}</p>
              <p class="un mono">{profileStore.data?.username ?? ""}</p>
            </div>

            {#if accountsStore.list.length > 0 || accountsStore.canLogin}
              <div class="accts">
                {#each accountsStore.list as account (account.id)}
                  {@const sub = account.name ?? account.email}
                  {#if account.id === accountsStore.activeId}
                    <div class="mi on">
                      <Icon name="check" size={15} />
                      <span class="acc"><span class="albl">{account.label}</span>{#if sub}<span class="asub mono">{sub}</span>{/if}</span>
                    </div>
                  {:else}
                    <button class="mi" onclick={() => doSwitch(account.id)}>
                      <Icon name="user" size={15} />
                      <span class="acc"><span class="albl">{account.label}</span>{#if sub}<span class="asub mono">{sub}</span>{/if}</span>
                      <span class="sw">Switch</span>
                    </button>
                  {/if}
                {/each}
                {#if accountsStore.canLogin}
                  <button class="mi" onclick={doAdd}><Icon name="user" size={15} /> Add account</button>
                {/if}
                {#if accountsStore.error}<p class="aerr">{accountsStore.error}</p>{/if}
              </div>
            {/if}

            <a class="mi" href="/settings" onclick={() => (menuOpen = false)}><Icon name="settings" size={15} /> Atelier</a>
            <button class="mi danger" onclick={doLogout}><Icon name="logout" size={15} /> Sign out</button>
          </div>
        {/if}
      </div>
    </div>
  </div>
  <div class="top-ornament"></div>
</header>

<svelte:window
  onclick={(e) => { const t = e.target as HTMLElement; if (!t.closest(".profile")) menuOpen = false; }}
  onkeydown={onkeydown}
/>

<style>
  .top {
    height: var(--topbar-h);
    display:flex;
    flex-direction: column;
    border-bottom: 1px solid rgba(80,176,176,.28);
    background: #01143F;
    position: sticky;
    top:0;
    z-index:40;
    user-select: none;
  }
  .top-inner {
    flex:1;
    display:flex;
    align-items:center;
    justify-content:space-between;
    gap: var(--sp-4);
    padding: 0 var(--sp-5);
  }
  .top-ornament {
    height:3px;
    background: repeating-linear-gradient(90deg, transparent 0 18px, rgba(128,192,176,.32) 18px 19px, transparent 19px 36px);
  }
  .left { display:flex; align-items:center; gap: var(--sp-3); min-width:0; }
  .title-wrap { display:flex; align-items: baseline; gap: 8px; min-width:0; }
  .title-eyebrow {
    font-size:0.62rem;
    letter-spacing:0.16em;
    text-transform:uppercase;
    color: var(--color-seafoam);
    opacity:0.7;
    flex:none;
  }
  .title {
    font-family: var(--font-display);
    font-size: 1.15rem;
    font-weight: 500;
    letter-spacing: -0.01em;
    color: var(--color-text-primary);
    white-space:nowrap;
    overflow:hidden;
    text-overflow:ellipsis;
  }
  .right { display:flex; align-items:center; gap: var(--sp-2); }
  .syncWrap { display:flex; align-items:center; }

  .icon-btn {
    display:grid; place-items:center;
    width:34px; height:34px;
    border-radius:2px;
    border:1px solid rgba(128,192,176,0.22);
    background: rgba(1,20,63,0.5);
    color: var(--color-text-muted);
    cursor:pointer;
    transition: all 160ms ease;
  }
  .icon-btn:hover:not(:disabled) { color: var(--color-text-primary); border-color: var(--color-accent-primary); background: rgba(0,122,154,0.18); }
  .icon-btn:disabled { opacity:0.28; cursor:default; }
  .navbtns { display:flex; align-items:center; gap:4px; flex:none; }
  .navbtns .icon-btn { width:28px; height:28px; background:transparent; border-color:transparent; }
  .navbtns .icon-btn:hover:not(:disabled) { background: rgba(0,122,154,0.16); border-color: rgba(80,176,176,0.22); }
  .burger { display:none; }

  .profile { position:relative; }
  .avatar {
    width:36px; height:36px;
    border-radius:2px;
    border:1px solid rgba(80,176,176,0.32);
    background: rgba(0,122,154,0.18);
    color: var(--color-seafoam-light);
    font-size:12px; font-weight:700;
    cursor:pointer; overflow:hidden;
    display:grid; place-items:center; padding:0;
  }
  .avatar:hover { border-color: var(--color-accent-bright); }
  .avatar img { width:100%; height:100%; object-fit:cover; display:block; }

  .menu {
    position:absolute;
    top: calc(100% + 10px); right:0; z-index:60;
    width:232px; padding:6px;
    background: var(--color-bg-secondary);
    border:1px solid var(--color-border-accent);
    border-radius:4px;
    box-shadow: var(--shadow);
    animation: pop 160ms both;
  }
  @keyframes pop { from { opacity:0; transform: translateY(-6px); } }
  .who { padding:10px 12px 12px; border-bottom:1px solid var(--color-border-subtle); margin-bottom:5px; display:flex; flex-direction:column; align-items:flex-start; gap:2px; }
  .nm { margin:0; font-family: var(--font-display); font-size:14px; font-weight:600; color: var(--color-text-primary); }
  .un { margin:0; font-size:11px; color: var(--color-text-muted); }
  .mi {
    display:flex; align-items:center; gap:10px;
    width:100%; padding:8px 10px; border:none; border-radius:2px;
    background:transparent; color:var(--color-text-primary);
    font:inherit; font-size:13px; cursor:pointer; text-align:left; text-decoration:none;
    transition: background 140ms;
  }
  .mi:hover { background: rgba(0,122,154,0.16); text-decoration:none; }
  .mi.danger { color: var(--color-error); }
  .mi.danger:hover { background: rgba(217,120,120,0.14); }
  .accts { padding-bottom:5px; margin-bottom:5px; border-bottom:1px solid var(--color-border-subtle); }
  .acc { display:flex; flex-direction:column; min-width:0; gap:1px; }
  .albl,.asub { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .asub { font-size:11px; color: var(--color-text-muted); }
  .mi.on { color: var(--color-seafoam-light); cursor:default; }
  .mi.on:hover { background:transparent; }
  .sw { margin-left:auto; flex:none; font-size:11px; color: var(--color-text-muted); }
  .aerr { margin:2px 0 0; padding:0 10px 4px; font-size:11.5px; line-height:1.5; color:var(--color-error); }

  @media (max-width: 860px) { .burger { display:grid; } }
  @media (max-width: 760px) { .hide-sm { display:none; } }
  @media (max-width: 560px) {
    .navbtns { display:none; }
    .right .syncWrap :global(.txt) { display:none; }
    .title-eyebrow { display:none; }
  }
  @media (max-width: 480px) { .syncWrap { display:none; } }
</style>
