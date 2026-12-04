<script lang="ts">
  import type { Snippet } from "svelte";

  type Tone = "neutral" | "accent" | "success" | "warn" | "danger" | "info" | "muted";

  let { tone = "neutral", children }: { tone?: Tone; children: Snippet } = $props();
</script>

<span class="badge {tone}">{@render children()}</span>

<style>
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 1px;
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 9.5px;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    line-height: 1.55;
    border: 1px solid var(--color-border-seafoam, rgba(80,176,176,0.28));
    background: var(--color-bg-deep, #001030);
    box-shadow: inset 0 0 0 1px rgba(128,192,176,0.04);
    color: var(--color-text-primary, #F2F0E8);
    white-space: nowrap;
  }
  .neutral {
    background: var(--color-bg-card, #001A4D);
    border-color: var(--color-border-seafoam, rgba(80,176,176,0.28));
    color: var(--color-text-primary, #F2F0E8);
  }
  .accent {
    color: var(--color-seafoam-light, #80C0B0);
    border-color: rgba(0,122,154,0.40);
    background: rgba(0,122,154,0.14);
  }
  .success {
    color: #7AD0B0;
    border-color: rgba(80,184,154,0.36);
    background: rgba(80,184,154,0.13);
  }
  .warn {
    color: #D9C06A;
    border-color: rgba(217,184,91,0.36);
    background: rgba(217,184,91,0.12);
  }
  .danger {
    color: #E09090;
    border-color: rgba(217,120,120,0.36);
    background: rgba(217,120,120,0.12);
  }
  .info {
    color: var(--color-seafoam-light, #80C0B0);
    border-color: rgba(80,176,192,0.36);
    background: rgba(80,176,192,0.12);
  }
  .muted {
    color: var(--color-text-muted, #819EAA);
    border-color: rgba(242,240,232,0.10);
    background: rgba(242,240,232,0.06);
  }
</style>
