<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { notify } from "$lib/notify.svelte";
  import { profileStore, initials } from "$lib/profile.svelte";
  import { personName } from "$lib/format";
  import { auth } from "$lib/auth.svelte";
  import { accountsStore } from "$lib/accounts.svelte";
  import { clearPageMemory } from "$lib/memory";
  import Icon from "./Icon.svelte";

  const BAR_MAX = 640;

  const tabs = [
    { href: "/", label: "Dashboard", icon: "dashboard" as const },
    { href: "/courses", label: "Courses", icon: "courses" as const },
    { href: "/grades", label: "Grades", icon: "grades" as const },
    { href: "/calendar", label: "Calendar", icon: "calendar" as const },
  ];

  const phone =
    typeof window !== "undefined" && "matchMedia" in window
      ? window.matchMedia(`(max-width: ${BAR_MAX}px)`)
      : null;

  let narrow = $state(phone?.matches ?? false);
  let moreOpen = $state(false);

  function active(href: string): boolean {
    const path = page.url.pathname;
    if (href === "/") return path === "/";
    return path === href || path.startsWith(href + "/");
  }

  async function doLogout() {
    moreOpen = false;
    profileStore.clear();
    clearPageMemory();
    await auth.logout();
    location.href = "/";
  }

  function doSwitch(id: string) {
    moreOpen = false;
    void accountsStore.switch(id);
  }

  function doAdd() {
    void accountsStore.add();
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !moreOpen) return;
    const t = e.target as HTMLElement | null;
    const tag = t?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t?.isContentEditable) return;
    moreOpen = false;
    e.preventDefault();
  }

  onMount(() => {
    const sync = () => {
      narrow = phone?.matches ?? false;
      if (!narrow) moreOpen = false;
    };
    sync();
    phone?.addEventListener("change", sync);
    return () => phone?.removeEventListener("change", sync);
  });
</script>

{#if narrow}
  {#if moreOpen}
    <button
      class="scrim"
      aria-label="Close more menu"
      tabindex="-1"
      onclick={() => (moreOpen = false)}
    ></button>
  {/if}

  <nav class="bar" aria-label="Sections">
    {#each tabs as t (t.href)}
      <a href={t.href} class="tab" class:on={active(t.href)} onclick={() => (moreOpen = false)}>
        <span class="ic"><Icon name={t.icon} size={20} /></span>
        <span class="lb">{t.label}</span>
        {#if active(t.href)}<span class="dot"></span>{/if}
      </a>
    {/each}
    <button
      class="tab"
      class:on={moreOpen || active("/notifications") || active("/settings")}
      aria-expanded={moreOpen}
      aria-haspopup="dialog"
      onclick={() => (moreOpen = !moreOpen)}
    >
      <span class="ic">
        <Icon name="menu" size={20} />
        {#if notify.unread > 0}<span class="pip"></span>{/if}
      </span>
      <span class="lb">More</span>
      {#if moreOpen || active("/notifications") || active("/settings")}<span class="dot"></span>{/if}
    </button>
  </nav>

  {#if moreOpen}
    <div class="sheet" role="dialog" aria-label="More">
      <button class="grab" aria-label="Close more menu" onclick={() => (moreOpen = false)}>
        <span></span>
      </button>

      <div class="who">
        <span class="av">
          {#if profileStore.data?.userpictureurl}
            <img src={profileStore.data.userpictureurl} alt="" />
          {:else}
            <span>{initials(personName(profileStore.data?.fullname))}</span>
          {/if}
        </span>
        <span class="nm">
          <span class="n">{personName(profileStore.data?.fullname, "Signed in")}</span>
          <span class="un mono">{profileStore.data?.username ?? ""}</span>
        </span>
      </div>

      <a class="row" href="/notifications" onclick={() => (moreOpen = false)}>
        <Icon name="bell" size={17} />
        <span class="rl">Notifications</span>
        {#if notify.unread > 0}
          <span class="badge">{notify.unread > 99 ? "99+" : notify.unread}</span>
        {/if}
      </a>
      <a class="row" href="/settings" onclick={() => (moreOpen = false)}>
        <Icon name="settings" size={17} />
        <span class="rl">Settings</span>
      </a>
      <a class="row" href="/settings#appearance" onclick={() => (moreOpen = false)}>
        <Icon name="palette" size={17} />
        <span class="rl">Appearance</span>
      </a>

      {#if accountsStore.list.length > 0 || accountsStore.canLogin}
        <div class="accts">
          {#each accountsStore.list as account (account.id)}
            {@const sub = account.name ?? account.email}
            {#if account.id === accountsStore.activeId}
              <div class="row on">
                <Icon name="check" size={17} />
                <span class="acc">
                  <span class="albl">{account.label}</span>
                  {#if sub}<span class="asub mono">{sub}</span>{/if}
                </span>
              </div>
            {:else}
              <button class="row" onclick={() => doSwitch(account.id)}>
                <Icon name="user" size={17} />
                <span class="acc">
                  <span class="albl">{account.label}</span>
                  {#if sub}<span class="asub mono">{sub}</span>{/if}
                </span>
                <span class="sw">Switch</span>
              </button>
            {/if}
          {/each}
          {#if accountsStore.canLogin}
            <button class="row" onclick={doAdd}>
              <Icon name="user" size={17} />
              <span class="rl">Add account</span>
            </button>
          {/if}
          {#if accountsStore.error}
            <p class="aerr">{accountsStore.error}</p>
          {/if}
        </div>
      {/if}

      <button class="row danger" onclick={doLogout}>
        <Icon name="logout" size={17} />
        <span class="rl">Log out</span>
      </button>
    </div>
  {/if}
{/if}

<svelte:window onkeydown={onkeydown} />

<style>
  .bar {
    position: fixed;
    inset: auto 0 0 0;
    z-index: 50;
    height: var(--bottom-nav-h, 68px);
    padding-bottom: env(safe-area-inset-bottom, 0px);
    background: var(--color-bg-deep, #001030);
    border-top: 1px solid var(--color-border-primary, #0E3A6E);
    box-sizing: content-box;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    padding-left: env(safe-area-inset-left, 0px);
    padding-right: env(safe-area-inset-right, 0px);
  }
  .tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-height: var(--tap, 44px);
    padding: 6px 2px 10px;
    border: 0;
    background: transparent;
    color: var(--color-text-muted, #819EAA);
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 10px;
    font-weight: 500;
    line-height: 1;
    text-decoration: none;
    cursor: pointer;
    position: relative;
    transition: color 150ms ease;
  }
  .tab:hover { color: var(--color-text-primary, #F2F0E8); text-decoration: none; }
  .tab.on { color: var(--color-accent-primary, #007A9A); }
  .ic { position: relative; display: grid; place-items: center; }
  .lb { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }

  .dot {
    position: absolute;
    bottom: 3px;
    left: 50%;
    transform: translateX(-50%);
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: var(--color-accent-primary, #007A9A);
  }

  .pip {
    position: absolute;
    top: -2px;
    right: -4px;
    width: 7px;
    height: 7px;
    border-radius: 999px;
    background: var(--color-accent-primary, #007A9A);
    border: 1px solid var(--color-bg-deep, #001030);
  }

  .scrim {
    position: fixed;
    inset: 0 0 calc(var(--bottom-nav-h, 68px) + env(safe-area-inset-bottom, 0px)) 0;
    z-index: 45;
    border: 0;
    padding: 0;
    background: rgba(0,8,30,0.50);
    cursor: pointer;
  }

  .sheet {
    position: fixed;
    inset: auto 0 calc(var(--bottom-nav-h, 68px) + env(safe-area-inset-bottom, 0px)) 0;
    z-index: 55;
    max-height: 80dvh;
    overflow-y: auto;
    border-radius: 6px 6px 0 0;
    border-top: 1px solid var(--color-border-primary, #0E3A6E);
    background: var(--color-bg-card, #001A4D);
    box-shadow: 0 12px 36px rgba(0,8,30,0.45);
    animation: rise 200ms cubic-bezier(0.2,0,0,1) both;
    padding: 0 12px 12px;
  }
  @keyframes rise { from { transform: translateY(14px); opacity: 0; } }

  .grab {
    display: grid;
    place-items: center;
    width: 100%;
    height: 20px;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
  }
  .grab span {
    width: 34px;
    height: 4px;
    border-radius: 999px;
    background: var(--color-border-primary, #0E3A6E);
  }

  .who {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 8px 12px;
    border-bottom: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
    margin-bottom: 8px;
  }
  .av {
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    flex: none;
    border-radius: 999px;
    border: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
    background: var(--color-bg-deep, #001030);
    color: var(--color-seafoam, #50B0B0);
    font-size: 12px;
    font-weight: 700;
    overflow: hidden;
  }
  .av img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .nm { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
  .n, .un, .albl, .asub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .n { font-size: 13px; font-weight: 600; color: var(--color-text-primary, #F2F0E8); }
  .un { font-size: 11.5px; color: var(--color-text-muted, #819EAA); font-family: var(--font-body); }

  .row {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 44px;
    padding: 8px 10px;
    border: 0;
    border-radius: 2px;
    background: transparent;
    color: var(--color-text-primary, #F2F0E8);
    font: inherit;
    font-size: 13px;
    text-align: left;
    text-decoration: none;
    cursor: pointer;
    transition: background 150ms ease;
  }
  .row:hover { background: rgba(0,122,154,0.12); text-decoration: none; }
  .row.on { color: var(--color-accent-primary, #007A9A); cursor: default; }
  .row.on:hover { background: transparent; }
  .row.danger { color: var(--color-error, #D97878); }
  .row.danger:hover { background: rgba(217,120,120,0.12); }
  .rl { flex: 1; min-width: 0; }
  .accts {
    padding-bottom: 8px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
  }
  .acc { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
  .albl { font-size: 13px; }
  .asub { font-size: 11px; color: var(--color-text-muted, #819EAA); font-family: var(--font-body); }
  .sw { flex: none; font-size: 11px; color: var(--color-text-muted, #819EAA); }
  .row:hover .sw { color: var(--color-seafoam, #50B0B0); }
  .badge {
    min-width: 18px;
    height: 18px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--color-accent-primary, #007A9A);
    color: var(--color-text-primary, #F2F0E8);
    font-size: 10.5px;
    font-weight: 700;
    line-height: 1;
    display: grid;
    place-items: center;
    flex: none;
  }
  .aerr {
    margin: 2px 0 0;
    padding: 0 10px 4px;
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--color-error, #D97878);
  }

  @media (prefers-reduced-motion: reduce) { .sheet { animation: none; } }
</style>
