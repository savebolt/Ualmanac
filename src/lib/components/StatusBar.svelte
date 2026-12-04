<script lang="ts">
  import { sync, relativeTime } from "$lib/sync.svelte";
  import { siakad } from "$lib/siakad.svelte";
  import Icon from "./Icon.svelte";

  let now = $state(Date.now());
  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => clearInterval(t);
  });

  const meta = $derived(
    ({
      idle: { icon: "cloud", tone: "muted", text: "Not loaded yet" },
      cached: { icon: "cloud", tone: "warn", text: "Cached" },
      syncing: { icon: "sync", tone: "info", text: "Syncing" },
      synced: { icon: "check", tone: "success", text: "Synced" },
      offline: { icon: "cloud-off", tone: "muted", text: "Offline" },
      error: { icon: "alert", tone: "danger", text: "Failed" },
    } as const)[sync.state]
  );

  const age = $derived.by(() => {
    void now;
    return sync.lastSyncedAt ? relativeTime(sync.lastSyncedAt) : "";
  });

  const siakadText = $derived.by(() => {
    if (siakad.loggedIn) {
      const left = siakad.minutesLeft;
      return left > 0 ? `SIAKAD · ${left} min left` : "SIAKAD · expiring";
    }
    return siakad.showingCached ? "SIAKAD · cached" : "SIAKAD · signed out";
  });

  const siakadTone = $derived.by(() => {
    if (!siakad.loggedIn) return "muted";
    return siakad.minutesLeft > 10 ? "success" : "warn";
  });
</script>

<div class="bar">
  <div class="left">
    <span class="ic {meta.tone}" class:spin={sync.state === "syncing"} class:pulse={sync.state === "cached"}>
      <Icon name={meta.icon} size={12} stroke={2} />
    </span>
    <span class="txt">
      {meta.text}{#if age}<span class="age">{` · ${age}`}</span>{/if}
    </span>
  </div>

  <a class="sia {siakadTone}" href="/settings" title="SIAKAD session — manage in Settings">
    {siakadText}
  </a>
</div>

<style>
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex: none;
    height: 28px;
    padding: 0 22px;
    border-top: 1px solid var(--color-border-primary, #0E3A6E);
    background: var(--color-bg-deep, #001030);
    color: var(--color-text-muted, #819EAA);
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 10.5px;
    user-select: none;
  }
  .left { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .ic { display: grid; place-items: center; flex: none; }
  .txt {
    font-family: var(--font-body, "DM Sans", sans-serif);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .age { opacity: 0.7; }

  .muted { color: var(--color-text-muted, #819EAA); }
  .success { color: var(--color-success, #50B89A); }
  .warn { color: var(--color-warning, #D9B85B); }
  .info { color: var(--color-seafoam, #50B0B0); }
  .danger { color: var(--color-error, #D97878); }

  .sia {
    flex: none;
    color: var(--color-text-muted, #819EAA);
    font-family: var(--font-body, "DM Sans", sans-serif);
    text-decoration: none;
    white-space: nowrap;
    transition: color 150ms ease;
  }
  .sia:hover { text-decoration: none; color: var(--color-text-primary, #F2F0E8); }
  .sia.success { color: var(--color-success, #50B89A); }
  .sia.warn { color: var(--color-warning, #D9B85B); }

  .spin :global(svg) { animation: bar-spin 1s linear infinite; }
  @keyframes bar-spin { to { transform: rotate(360deg); } }
  .pulse { animation: bar-pulse 1.6s ease-in-out infinite; }
  @keyframes bar-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.45; } }

  @media (max-width: 640px) { .bar { display: none; } }
</style>
