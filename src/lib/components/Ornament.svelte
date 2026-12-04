<script lang="ts">
  let {
    variant = "star",
    size = 20,
    class: klass = "",
    animate = false,
  }: {
    variant?: "star" | "star4" | "star8" | "moon" | "sunburst" | "leaf" | "branch" | "constellation" | "divider" | "compass" | "seal" | "sprig" | "wreath";
    size?: number;
    class?: string;
    animate?: boolean;
  } = $props();
</script>

{#if variant === "star"}
  <svg class="ornament ornament-celestial {klass}" class:spin={animate} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 0L13.8 8.2L22 12L13.8 15.8L12 24L10.2 15.8L2 12L10.2 8.2Z" />
  </svg>
{:else if variant === "star4"}
  <svg class="ornament ornament-celestial {klass}" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 0C12.8 5.2 16.8 9.2 22 12C16.8 14.8 12.8 18.8 12 24C11.2 18.8 7.2 14.8 2 12C7.2 9.2 11.2 5.2 12 0Z" />
  </svg>
{:else if variant === "star8"}
  <svg class="ornament ornament-celestial {klass}" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 2v20M2 12h20M4.9 4.9l14.2 14.2M19.1 4.9L4.9 19.1" />
    <circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" />
  </svg>
{:else if variant === "moon"}
  <svg class="ornament ornament-celestial {klass}" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 2a9.5 9.5 0 1 0 0 20a7.5 7.5 0 1 1 0-20Z" />
  </svg>
{:else if variant === "sunburst"}
  <svg class="ornament ornament-celestial {klass}" width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true">
    <circle cx="16" cy="16" r="4.5" fill="currentColor" stroke="none" />
    {#each [0,30,60,90,120,150,180,210,240,270,300,330] as a}
      <line x1="16" y1="16" x2={16 + 11*Math.cos(a*Math.PI/180)} y2={16 + 11*Math.sin(a*Math.PI/180)} />
    {/each}
  </svg>
{:else if variant === "leaf"}
  <svg class="ornament ornament-botanical {klass}" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M2 20c3-2 6-3 9-9 2-4 6-8 11-9-1 6-4 11-8 14-4 3-8 4-12 4Z" />
    <path d="M7 16c1.5-1 3-2.5 4.5-5" stroke="var(--color-bg-primary)" stroke-width="0.8" fill="none" />
  </svg>
{:else if variant === "branch"}
  <svg class="ornament ornament-botanical {klass}" width={size*2} height={size} viewBox="0 0 48 24" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" aria-hidden="true">
    <path d="M2 12C10 12 16 8 24 8c8 0 14 4 22 4M12 8c-1 2 0 4 2 6M20 6c-0.5 1.5 0.5 3 2 4M32 8c1 1.5 1 3.5-0.5 5M40 10c0.5 1 0 2.5-2 4" />
    <circle cx="12" cy="8" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="20" cy="6" r="1.3" fill="currentColor" stroke="none" />
    <circle cx="40" cy="10" r="1.3" fill="currentColor" stroke="none" />
  </svg>
{:else if variant === "sprig"}
  <svg class="ornament ornament-botanical {klass}" width={size} height={size*1.4} viewBox="0 0 20 28" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" aria-hidden="true">
    <path d="M10 26C10 18 8 12 3 6M10 26C10 18 12 12 17 6" />
    <ellipse cx="4" cy="10" rx="2.5" ry="5" transform="rotate(-20 4 10)" fill="currentColor" opacity="0.9" stroke="none" />
    <ellipse cx="16" cy="10" rx="2.5" ry="5" transform="rotate(20 16 10)" fill="currentColor" opacity="0.9" stroke="none" />
    <ellipse cx="10" cy="6" rx="2" ry="4" fill="currentColor" opacity="0.9" stroke="none" />
  </svg>
{:else if variant === "constellation"}
  <svg class="ornament ornament-celestial {klass}" width={size*2.5} height={size} viewBox="0 0 60 24" fill="none" stroke="currentColor" stroke-width="0.9" aria-hidden="true">
    <circle cx="6" cy="12" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="20" cy="6" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="34" cy="14" r="1.6" fill="currentColor" stroke="none" />
    <circle cx="50" cy="8" r="1.2" fill="currentColor" stroke="none" />
    <path d="M6 12L20 6M20 6L34 14M34 14L50 8" opacity="0.5" />
    <circle cx="6" cy="12" r="3" fill="none" opacity="0.2" />
    <circle cx="34" cy="14" r="3" fill="none" opacity="0.2" />
  </svg>
{:else if variant === "divider"}
  <svg class="ornament {klass}" width={size*6} height={size*0.6} viewBox="0 0 144 14" fill="none" stroke="currentColor" stroke-width="0.9" stroke-linecap="round" aria-hidden="true">
    <path d="M2 7h40M102 7h40" />
    <path d="M62 7l5-4 5 4-5 4z" opacity="0.7" />
    <path d="M82 7l-5-4-5 4 5 4z" opacity="0.7" />
    <circle cx="72" cy="7" r="3" />
    <path d="M72 4v6M69 7h6" opacity="0.5" />
  </svg>
{:else if variant === "wreath"}
  <svg class="ornament ornament-botanical {klass}" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true">
    <path d="M12 2C8 2 3 6 3 12s5 10 9 10M12 2c4 0 9 4 9 10s-5 10-9 10" opacity="0.5" />
    <circle cx="7" cy="8" r="1" fill="currentColor" stroke="none" />
    <circle cx="17" cy="8" r="1" fill="currentColor" stroke="none" />
    <circle cx="6" cy="14" r="1" fill="currentColor" stroke="none" />
    <circle cx="18" cy="14" r="1" fill="currentColor" stroke="none" />
    <path d="M12 6v3M10 4.5l2 1.5l2-1.5" />
  </svg>
{:else if variant === "compass"}
  <svg class="ornament ornament-celestial {klass}" width={size} height={size} viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" aria-hidden="true">
    <circle cx="24" cy="24" r="15" /><circle cx="24" cy="24" r="10" opacity="0.4" />
    <path d="M24 4v5M24 39v5M4 24h5M39 24h5" />
    <path d="M24 12l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" />
    <circle cx="24" cy="24" r="1.5" fill="currentColor" stroke="none" />
  </svg>
{:else}
  <svg class="ornament {klass}" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.1" aria-hidden="true">
    <path d="M12 4l1.5 4.5L18 10l-4.5 1.5L12 16l-1.5-4.5L6 10l4.5-1.5z" />
  </svg>
{/if}

<style>
  .ornament { display:inline-block; vertical-align:middle; }
  .spin { animation: spin 8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
</style>
