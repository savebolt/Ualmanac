<script lang="ts">
  import { courseArt } from "$lib/courseArt";
  import type { CourseFamily } from "$lib/courseFamily";
  import { nameSeed } from "$lib/courseSeed";

  let { name, family }: { name: string; family: CourseFamily } = $props();

  const art = $derived(courseArt(name, family));
  const INK = ["#50B0B0", "#80C0B0", "#0098C0", "#D9B85B"];
  const tint = $derived(INK[nameSeed(name) % INK.length]);
</script>

<svg
  class="course-art"
  viewBox="0 0 {art.viewW} {art.viewH}"
  preserveAspectRatio="xMidYMid slice"
  aria-hidden="true"
  focusable="false"
>
  {#each art.marks as m, i (i)}
    {#if m.kind === "bar"}
      <rect
        x={m.x - m.w / 2}
        y={m.y - m.h / 2}
        width={m.w}
        height={m.h}
        fill="none"
        stroke={tint}
        stroke-width="1"
        transform="rotate({m.rot} {m.x} {m.y})"
      />
    {:else if m.kind === "dot"}
      <circle cx={m.x} cy={m.y} r={Math.max(1.5, m.r / 4)} fill={tint} />
    {:else if m.kind === "ring"}
      <circle cx={m.x} cy={m.y} r={m.r} fill="none" stroke={tint} stroke-width="1" />
    {:else if m.kind === "arc"}
      <path
        d="M {m.x - m.r} {m.y} A {m.r} {m.r} 0 0 1 {m.x + m.r} {m.y}"
        fill="none"
        stroke={tint}
        stroke-width="1"
        transform="rotate({m.rot} {m.x} {m.y})"
      />
    {:else if m.kind === "ray"}
      <path
        d="M {m.x} {m.y - m.r} L {m.x} {m.y + m.r} M {m.x - m.r} {m.y} L {m.x + m.r} {m.y}"
        fill="none"
        stroke={tint}
        stroke-width="0.8"
        transform="rotate({m.rot} {m.x} {m.y})"
      />
    {:else if m.kind === "cross"}
      <path
        d="M {m.x - m.r / 2} {m.y} H {m.x + m.r / 2} M {m.x} {m.y - m.r / 2} V {m.y + m.r / 2}"
        fill="none"
        stroke={tint}
        stroke-width="1.2"
        transform="rotate({m.rot} {m.x} {m.y})"
      />
    {:else if m.kind === "node"}
      <circle cx={m.x} cy={m.y} r={Math.max(1.5, m.r / 3)} fill="none" stroke={tint} stroke-width="1" />
      <line x1={m.x} y1={m.y} x2={m.x + m.r} y2={m.y} stroke={tint} stroke-width="0.8" />
    {/if}
  {/each}
</svg>

<style>
  .course-art {
    display: block;
    width: 100%;
    height: 56px;
    opacity: 0.55;
    pointer-events: none;
  }
</style>
