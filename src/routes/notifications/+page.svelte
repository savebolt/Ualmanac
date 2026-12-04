<script lang="ts">
  import { onMount } from "svelte";
  import { goto } from "$app/navigation";
  import { api, cached, TTL, type Notification } from "$lib/api";
  import { shell } from "$lib/shell.svelte";
  import { notify } from "$lib/notify.svelte";
  import { stripHtml, fmtDateTime } from "$lib/format";
  import Skeleton from "$lib/components/Skeleton.svelte";
  import EmptyState from "$lib/components/EmptyState.svelte";
  import ErrorBanner from "$lib/components/ErrorBanner.svelte";
  import Icon from "$lib/components/Icon.svelte";

  type Tab = "reminders" | "moodle";

  let tab = $state<Tab>("reminders");
  let list = $state<Notification[]>([]);
  let loading = $state(true);
  let error = $state("");

  const kindLabel: Record<string, string> = {
    deadline: "Deadline",
    digest: "Digest",
    new: "New",
    changed: "Changed",
    moodle: "Moodle",
    session: "Session",
    sync: "Sync",
    test: "Test",
  };

  async function load(force = false) {
    loading = true;
    error = "";
    try {
      list = await cached<Notification[]>({
        key: "notifications",
        ttl: TTL.notifications,
        force,
        label: "Loading notifications…",
        fetcher: () => api.notifications(),
        onUpdate: (d) => (list = d),
      });
    } catch (e) {
      error = String(e);
    } finally {
      loading = false;
    }
  }

  function open(n: Notification) {
    if (n.contexturl) api.openExternal(n.contexturl);
  }

  function openReminder(target: string) {
    if (target.startsWith("/")) void goto(target);
  }

  async function show(next: Tab) {
    tab = next;
    if (next === "reminders") await notify.markSeen();
  }

  onMount(() => {
    shell.setTitle("Notifications");
    shell.register(() => load(true));
    void notify.refresh().then(() => {
      if (notify.unread > 0) void notify.markSeen();
    });
    load();
    return () => shell.unregister();
  });
</script>

<div class="page">
  <div class="page-head">
    <div>
      <p class="eyebrow">Dispatches</p>
      <h1>Notifications</h1>
      <p class="sub">
        {#if tab === "reminders"}
          {notify.log.length} reminder{notify.log.length === 1 ? "" : "s"}
        {:else}
          {list.length} message{list.length === 1 ? "" : "s"}
        {/if}
      </p>
    </div>
  </div>

  <div class="tabs" role="tablist" aria-label="Notification type">
    <button
      class="tab"
      class:on={tab === "reminders"}
      role="tab"
      aria-selected={tab === "reminders"}
      onclick={() => show("reminders")}
    >
      Reminders
      {#if notify.unread > 0}<span class="tab-count">{notify.unread}</span>{/if}
    </button>
    <button
      class="tab"
      class:on={tab === "moodle"}
      role="tab"
      aria-selected={tab === "moodle"}
      onclick={() => show("moodle")}
    >
      Moodle
    </button>
  </div>

  {#if tab === "moodle" && error}
    <ErrorBanner message={error} onretry={() => load(true)} ondismiss={() => (error = "")} />
  {/if}

  {#if tab === "reminders"}
    {#if notify.paused}
      <div class="pausedbar">
        <Icon name="clock" size={15} />
        <span>Reminders are paused. They resume on their own, or now:</span>
        <button class="mini" onclick={() => notify.resume()}>Resume</button>
      </div>
    {/if}

    {#if notify.permission === "denied"}
      <div class="permbar">
        <Icon name="alert" size={15} />
        <span>
          Android is blocking notifications, so reminders will not appear. Allow LeADS
          notifications in system settings, then reopen the app.
        </span>
      </div>
    {/if}

    {#if notify.log.length === 0}
      <EmptyState
        icon="bell"
        title="No reminders yet"
        message="Deadline reminders, new activities and Moodle messages will be listed here after they fire."
      />
    {:else}
      <div class="list">
        {#each notify.log as entry, i (entry.at + "-" + i)}
          <button
            class="note alm-row"
            onclick={() => openReminder(entry.target)}
            disabled={!entry.target}
          >
            <span class="nic">
              <Icon
                name={entry.kind === "moodle"
                  ? "bell"
                  : entry.kind === "session" || entry.kind === "sync"
                    ? "alert"
                    : entry.kind === "new" || entry.kind === "changed"
                      ? "sparkles"
                      : "clock"}
                size={16}
              />
            </span>
            <span class="nbody">
              <span class="nsub">{entry.title}</span>
              {#if entry.body}
                <span class="nmsg">{entry.body}</span>
              {/if}
              <span class="nmeta mono">
                {fmtDateTime(entry.at)}
                <span class="kindtag">{kindLabel[entry.kind] ?? entry.kind}</span>
              </span>
            </span>
            {#if entry.target}<Icon name="chevron-right" size={14} />{/if}
          </button>
        {/each}
      </div>
    {/if}
  {:else if loading && list.length === 0}
    <div class="list">
      {#each [1, 2, 3] as i (i)}<Skeleton block height={78} />{/each}
    </div>
  {:else if list.length === 0}
    <EmptyState
      icon="bell"
      title="No notifications"
      message="Moodle notifications and announcements will show up here."
    />
  {:else}
    <div class="list">
      {#each list as n (n.id)}
        <button class="note alm-row" onclick={() => open(n)} disabled={!n.contexturl}>
          <span class="nic"><Icon name="bell" size={16} /></span>
          <span class="nbody">
            <span class="nsub">{n.subject ?? "Notification"}</span>
            {#if n.fullmessage}
              <span class="nmsg">{stripHtml(n.fullmessage).slice(0, 220)}</span>
            {/if}
            <span class="nmeta mono">
              {#if n.timecreated}{fmtDateTime(n.timecreated)}{/if}
              {#if n.component}· {n.component}{/if}
            </span>
          </span>
          {#if n.contexturl}<Icon name="external" size={14} />{/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

<style>
  .tabs { display:flex; gap:8px; margin-bottom:16px; border-bottom:1px solid rgba(80,176,176,0.22); }
  .tab { display:inline-flex; align-items:center; gap:7px; padding:9px 2px; margin-bottom:-1px; border:none; border-bottom:2px solid transparent; background:transparent; color:#819EAA; font:inherit; font-size:0.7rem; font-weight:600; cursor:pointer; font-family:"DM Sans",sans-serif; letter-spacing:0.12em; text-transform:uppercase; }
  .tab:hover { color:#F2F0E8; } .tab.on { color:#50B0B0; border-bottom-color:#007A9A; } .tab + .tab { margin-left:16px; }
  .tab-count { min-width:17px; height:17px; padding:0 5px; border-radius:1px; background:#007A9A; color:#F2F0E8; font-size:10px; font-weight:700; display:grid; place-items:center; font-family:"JetBrains Mono",monospace; box-shadow:inset 0 0 0 1px rgba(128,192,176,.12); }
  .pausedbar { display:flex; align-items:center; gap:8px; flex-wrap:wrap; padding:10px 14px; margin-bottom:12px; border:1px solid rgba(217,184,91,0.35); border-radius:1px; background:rgba(217,184,91,0.1); color:#D9B85B; font-size:0.82rem; font-family:"DM Sans",sans-serif; }
  .permbar { display:flex; align-items:flex-start; gap:8px; padding:10px 14px; margin-bottom:12px; border:1px solid rgba(217,120,120,0.35); border-radius:1px; background:rgba(217,120,120,0.08); color:#D97878; font-size:0.82rem; line-height:1.5; font-family:"DM Sans",sans-serif; }
  .mini { margin-left:auto; padding:4px 9px; border:1px solid currentColor; border-radius:1px; background:transparent; color:inherit; font:inherit; font-size:11.5px; font-weight:600; cursor:pointer; }
  .list { display:flex; flex-direction:column; gap:8px; }
  .note { display:flex; align-items:flex-start; gap:12px; width:100%; padding:13px 15px 13px 14px; color:#B5C9CB; font:inherit; text-align:left; cursor:pointer; transition:border-color 140ms ease, background 140ms ease, box-shadow 140ms ease; }
  .note:hover:not(:disabled) { border-color:#007A9A; border-left-color:#50B0B0; background:#001E50; box-shadow:inset 0 0 0 1px rgba(0,152,192,.08); } .note:disabled { cursor:default; }
  .nic { display:grid; place-items:center; width:33px; height:33px; border-radius:1px; background:#001030; border:1px solid rgba(128,192,176,0.30); box-shadow:inset 0 0 0 2px rgba(80,176,176,.04); color:#50B0B0; flex:none; transform:rotate(45deg); } .nic :global(svg) { transform:rotate(-45deg); } .nbody { flex:1; min-width:0; display:flex; flex-direction:column; gap:3px; }
  .nsub { font-family:"Cormorant Garamond",serif; font-size:1.02rem; font-weight:600; color:#F2F0E8; letter-spacing:-0.005em; } .nmsg { font-family:"DM Sans",sans-serif; font-size:0.82rem; color:#819EAA; line-height:1.5; white-space:pre-line; }
  .nmeta { display:flex; align-items:center; gap:8px; font-family:"JetBrains Mono",monospace; font-size:0.68rem; color:#5A7A88; margin-top:2px; }
  .kindtag { padding:1px 6px; border-radius:1px; background:#001030; border:1px solid rgba(80,176,176,0.20); color:#819EAA; font-family:"DM Sans",sans-serif; font-size:9.5px; letter-spacing:0.1em; text-transform:uppercase; }
  @media (max-width:560px) { .tabs { flex-wrap:wrap; margin-bottom:12px; } .tab { min-height:44px; } .pausedbar { gap:6px; } .mini { margin-left:0; min-height:44px; } .note { gap:8px; padding:11px; } .nsub { overflow-wrap:anywhere; } .nmsg { overflow-wrap:anywhere; } .nmeta { flex-wrap:wrap; gap:4px 7px; align-items:flex-start; } .kindtag { flex:none; } }
</style>