<script lang="ts">
  import { sync, relativeTime } from "$lib/sync.svelte";
  import Icon from "./Icon.svelte";

  const meta = $derived(
    ({
      idle: { icon: "cloud", tone: "muted", text: "Idle" },
      cached: { icon: "cloud", tone: "warn", text: "Cached" },
      syncing: { icon: "sync", tone: "info", text: "Syncing" },
      synced: { icon: "check", tone: "success", text: "Synced" },
      offline: { icon: "cloud-off", tone: "muted", text: "Offline" },
      error: { icon: "alert", tone: "danger", text: "Error" },
    } as const)[sync.state]
  );

  const tooltip = $derived(
    `${meta.text} — ${sync.detail}${sync.lastSyncedAt ? ` · updated ${relativeTime(sync.lastSyncedAt)}` : ""}`
  );
</script>

<div class="sync {sync.state}" role="status" aria-live="polite" title={tooltip}>
  <span class="ic" class:spin={sync.state === "syncing"} class:pulse={sync.state === "cached"}>
    <Icon name={meta.icon} size={14} stroke={2} />
  </span>
  <span class="txt">{meta.text}</span>
</div>

<style>
  .sync {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 4px 10px 4px 8px;
    border-radius: 2px;
    border: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
    background: var(--color-bg-card, #001A4D);
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 0.04em;
    transition: color 200ms ease, border-color 200ms ease, background 200ms ease;
    user-select: none;
  }
  .ic { display: grid; place-items: center; }
  .txt {
    font-family: var(--font-body, "DM Sans", sans-serif);
    text-transform: uppercase;
    font-size: 10px;
    letter-spacing: 0.06em;
    font-weight: 600;
  }

  .muted { color: var(--color-text-muted, #819EAA); }
  .synced {
    color: var(--color-success, #50B89A);
    border-color: rgba(80,184,154,0.36);
    background: rgba(80,184,154,0.10);
  }
  .cached {
    color: var(--color-warning, #D9B85B);
    border-color: rgba(217,184,91,0.36);
    background: rgba(217,184,91,0.10);
  }
  .syncing {
    color: var(--color-seafoam-light, #80C0B0);
    border-color: rgba(80,176,176,0.38);
    background: rgba(0,122,154,0.13);
  }
  .offline { color: var(--color-text-muted, #819EAA); }
  .error {
    color: var(--color-error, #D97878);
    border-color: rgba(217,120,120,0.36);
    background: rgba(217,120,120,0.10);
  }

  .spin :global(svg) { animation: sync-spin 1s linear infinite; }
  @keyframes sync-spin { to { transform: rotate(360deg); } }
  .pulse { animation: sync-pulse 1.6s ease-in-out infinite; }
  @keyframes sync-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.45; } }
</style>
