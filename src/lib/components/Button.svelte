<script lang="ts">
  import type { Snippet } from "svelte";

  type Variant = "primary" | "ghost" | "subtle" | "danger";
  type Size = "sm" | "md";

  let {
    variant = "ghost",
    size = "md",
    disabled = false,
    loading = false,
    title,
    onclick,
    children,
  }: {
    variant?: Variant;
    size?: Size;
    disabled?: boolean;
    loading?: boolean;
    title?: string;
    onclick?: (e: MouseEvent) => void;
    children: Snippet;
  } = $props();
</script>

<button
  class="btn {variant} {size}"
  {disabled}
  {title}
  aria-busy={loading}
  onclick={(e) => onclick?.(e)}
>
  {#if loading}
    <span class="spin" aria-hidden="true"></span>
  {/if}
  <span class="label">{@render children()}</span>
</button>

<style>
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    border: 1px solid transparent;
    border-radius: 2px;
    font-family: var(--font-body, "DM Sans", sans-serif);
    font-size: 0.8125rem;
    font-weight: 500;
    letter-spacing: 0.02em;
    cursor: pointer;
    white-space: nowrap;
    transition:
      background 150ms ease,
      border-color 150ms ease,
      color 150ms ease,
      opacity 150ms ease;
  }
  .btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .label {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }

  .md { padding: 9px 18px; }
  .sm { padding: 6px 12px; font-size: 0.75rem; }

  /* primary: teal bg, ivory text */
  .primary {
    background: var(--color-accent-primary, #007A9A);
    color: var(--color-text-primary, #F2F0E8);
    border-color: var(--color-accent-primary, #007A9A);
  }
  .primary:hover:not(:disabled) {
    background: #008EAD;
    border-color: #008EAD;
  }
  .primary:active:not(:disabled) {
    background: #006080;
    border-color: #006080;
  }

  /* ghost: transparent + teal/seafoam border */
  .ghost {
    background: transparent;
    border-color: var(--color-border-seafoam, rgba(80,176,176,0.28));
    color: var(--color-text-primary, #F2F0E8);
  }
  .ghost:hover:not(:disabled) {
    border-color: var(--color-seafoam, #50B0B0);
    background: rgba(0,122,154,0.10);
  }
  .ghost:active:not(:disabled) {
    background: rgba(0,122,154,0.18);
  }

  /* subtle: seafoam text */
  .subtle {
    background: transparent;
    color: var(--color-seafoam, #50B0B0);
    border-color: transparent;
  }
  .subtle:hover:not(:disabled) {
    background: rgba(80,176,176,0.12);
    color: var(--color-seafoam-light, #80C0B0);
  }

  /* danger: muted red border/text */
  .danger {
    background: transparent;
    border-color: rgba(217,120,120,0.42);
    color: #D97878;
  }
  .danger:hover:not(:disabled) {
    background: rgba(217,120,120,0.12);
    border-color: #D97878;
  }

  .spin {
    width: 13px;
    height: 13px;
    border: 2px solid currentColor;
    border-top-color: transparent;
    border-radius: 50%;
    animation: btn-spin 0.7s linear infinite;
    opacity: 0.85;
  }
  @keyframes btn-spin { to { transform: rotate(360deg); } }
</style>
