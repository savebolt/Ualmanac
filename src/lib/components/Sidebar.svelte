<script lang="ts">
  import { page } from "$app/state";
  import Icon from "$lib/components/Icon.svelte";
  import Ornament from "$lib/components/Ornament.svelte";
  import { notify } from "$lib/notify.svelte";

  const links = [
    { href: "/", label: "Almanac", icon: "dashboard" as const, eyebrow: "Season" },
    { href: "/courses", label: "Chapters", icon: "courses" as const, eyebrow: "Study" },
    { href: "/grades", label: "Harvest", icon: "grades" as const, eyebrow: "Yield" },
    { href: "/calendar", label: "Ephemeris", icon: "calendar" as const, eyebrow: "Time" },
    { href: "/notifications", label: "Correspondence", icon: "bell" as const, eyebrow: "Notes" },
  ];

  let { onnavigate }: { onnavigate?: () => void } = $props();

  function active(href: string): boolean {
    const path = page.url.pathname;
    if (href === "/") return path === "/";
    return path === href || path.startsWith(href + "/");
  }
  function picked(e: MouseEvent) {
    if (!onnavigate) return;
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    onnavigate();
  }
</script>

<nav class="side" aria-label="Main">
  <div class="side-frame"></div>

  <div class="nav-section">
    <p class="nav-eyebrow">— Navigation —</p>
    {#each links as l (l.href)}
      <a href={l.href} class="item" class:on={active(l.href)} onclick={picked}>
        <span class="ic seafoam"><Icon name={l.icon} size={16} variant="seafoam" /></span>
        <span class="lb">
          <span class="lb-eyebrow">{l.eyebrow}</span>
          <span class="lb-label">{l.label}</span>
        </span>
        {#if l.href === "/notifications" && notify.unread > 0}
          <span class="badge">{notify.unread > 99 ? "99+" : notify.unread}</span>
        {/if}
        {#if active(l.href)}
          <span class="active-dot"><Ornament variant="star4" size={8} /></span>
        {/if}
      </a>
    {/each}
  </div>

  <div class="nav-ornament">
    <Ornament variant="divider" size={14} />
  </div>

  <div class="nav-section">
    <p class="nav-eyebrow">— Collection —</p>
    <a href="/settings" class="item" class:on={active("/settings")} onclick={picked}>
      <span class="ic seafoam"><Icon name="settings" size={16} variant="seafoam" /></span>
      <span class="lb">
        <span class="lb-eyebrow">Config</span>
        <span class="lb-label">Atelier</span>
      </span>
      {#if active("/settings")}<span class="active-dot"><Ornament variant="star4" size={8} /></span>{/if}
    </a>
  </div>

  <div class="spacer"></div>

  <div class="celestial-footer">
    <svg class="footer-botanical" viewBox="0 0 180 90" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="1.4">
        <path d="M18 76C61 67 75 42 91 11M64 61C101 61 126 45 153 18" />
      </g>
      <g fill="currentColor">
        <path d="M42 66C24 64 17 53 16 39C33 42 44 51 42 66Z" />
        <path d="M62 54C46 48 43 35 47 22C62 30 69 40 62 54Z" />
        <path d="M75 39C67 24 73 13 83 5C91 19 88 31 75 39Z" />
        <path d="M100 57C109 41 122 38 136 42C128 56 115 62 100 57Z" />
        <path d="M123 43C126 28 137 20 151 19C150 34 140 43 123 43Z" />
      </g>
      <path d="M91 64l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z" fill="#F2F0E8" />
      <circle cx="151" cy="65" r="3" fill="#F2F0E8" />
      <circle cx="31" cy="19" r="2" fill="#F2F0E8" />
    </svg>
    <div class="moon-phase">
      <Ornament variant="star4" size={9} />
      <span>MMXXVI Edition</span>
      <Ornament variant="star4" size={9} />
    </div>
  </div>
</nav>

<style>
  .side {
    display:flex;
    flex-direction:column;
    gap: 8px;
    padding: 24px 20px 20px;
    height:100%;
    overflow-y:auto;
    position: relative;
    z-index: 1;
  }
  .side-frame { display: none; }
  .nav-eyebrow {
    margin: 0 0 12px;
    font-size: 0.59rem;
    letter-spacing: 0.22em;
    text-transform: uppercase;
    font-weight: 600;
    color: var(--color-seafoam-light);
    padding: 0 10px;
  }
  .nav-section {
    display:flex;
    flex-direction:column;
    gap:2px;
    position: relative;
    z-index: 1;
  }
  .spacer { flex:1; }
  .nav-ornament {
    display:flex;
    justify-content:center;
    padding: 10px 0;
    opacity:0.28;
    position: relative;
    z-index: 1;
  }

  .item {
    position:relative;
    display:flex;
    align-items:center;
    gap: 12px;
    padding: 10px 12px;
    border: 1px solid transparent;
    color: var(--color-text-muted);
    font-size: 13.5px;
    text-decoration:none;
    transition: all 180ms ease;
    overflow:hidden;
  }
  .item:hover {
    background: rgba(0,122,154,0.12);
    border-color: rgba(80,176,176,0.22);
    color: var(--color-text-primary);
    text-decoration:none;
  }
  .item.on {
    background: #001E50;
    border-color: rgba(80,176,176,0.5);
    color: var(--color-text-primary);
  }
  .item.on::before {
    content: "";
    position: absolute;
    inset: 0 auto 0 0;
    width: 3px;
    background: var(--color-seafoam-light);
  }
  .ic {
    display:grid;
    place-items:center;
    flex:none;
    width:28px;
    height:28px;
    color: var(--color-seafoam);
  }
  .item.on .ic { color: var(--color-seafoam-light); }
  .lb {
    display:flex;
    flex-direction:column;
    gap:0;
    line-height:1;
    min-width:0;
  }
  .lb-eyebrow {
    font-size:0.60rem;
    letter-spacing:0.18em;
    text-transform:uppercase;
    font-weight:600;
    opacity:0.6;
  }
  .lb-label {
    font-family: var(--font-display);
    font-size:1.03rem;
    font-weight:500;
    letter-spacing:0.005em;
    white-space:nowrap;
  }
  .badge {
    margin-left:auto;
    min-width:20px;
    height:20px;
    padding:0 6px;
    border-radius:2px;
    background: var(--color-accent-primary);
    color: white;
    font-size:10px;
    font-weight:700;
    display:grid;
    place-items:center;
  }
  .active-dot {
    margin-left:auto;
    color: var(--color-seafoam-light);
    display: flex;
  }
  .item.on .active-dot { color: var(--color-seafoam-light); }

  .celestial-footer {
    position:relative;
    z-index:1;
    display:flex;
    flex-direction:column;
    align-items:center;
    gap:4px;
    padding: 18px 0 4px;
    border-top: 1px solid rgba(128,192,176,0.2);
    margin-top: 6px;
    color: #50B0B0;
  }
  .footer-botanical { width: 150px; height: 75px; opacity: .8; }
  .moon-phase {
    display:flex;
    align-items:center;
    gap:10px;
    font-size:0.6rem;
    letter-spacing:0.18em;
    text-transform:uppercase;
    color: var(--color-text-muted);
  }

  @media (max-width: 860px) and (pointer: coarse) {
    .item { min-height:44px; }
  }
</style>
