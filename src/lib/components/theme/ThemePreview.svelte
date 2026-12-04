<script lang="ts">
  /**
   * A miniature of the real shell, painted with the live tokens. It is not a
   * screenshot and not four abstract swatches: the sidebar, the active row, a
   * card, the status dots and a primary button all read from the same
   * variables the app uses.
   */
</script>

<div class="preview" aria-hidden="true">
  <!-- The same three layers the shell paints, over a checkerboard that only
       shows where the backdrop colour has some transparency. -->
  <div class="stage">
    <div class="checker"></div>
    <div class="bd-color"></div>
    <div class="bd-image"></div>
    <div class="bd-overlay"></div>
  </div>
  <div class="side">
    <div class="brand"><i></i><span>LeADS</span></div>
    <div class="nav">
      <span class="item on"><i></i><b></b></span>
      <span class="item"><i></i><b></b></span>
      <span class="item"><i></i><b></b></span>
      <span class="item"><i></i><b></b></span>
    </div>
  </div>
  <div class="main">
    <div class="bar">
      <span class="title"></span>
      <span class="chip">Synced</span>
    </div>
    <div class="body">
      <div class="card">
        <span class="tag">ASSIGNMENT</span>
        <span class="name">Database Programming</span>
        <span class="line w1"></span>
        <span class="line w2"></span>
        <span class="row">
          <span class="cta">Open</span>
          <span class="due">due in 2 days</span>
        </span>
      </div>
      <div class="col">
        <div class="mini"><span class="dot ok"></span><span class="line w1"></span></div>
        <div class="mini"><span class="dot warn"></span><span class="line w2"></span></div>
        <div class="mini"><span class="dot danger"></span><span class="line w1"></span></div>
      </div>
    </div>
  </div>
</div>

<style>
  .preview {
    position: relative;
    display: flex;
    height: 172px;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    /* No background here: the backdrop layers below paint it, so transparency
       actually shows the checkerboard instead of an opaque box. */
    background: transparent;
    pointer-events: none;
    user-select: none;
  }
  /* Everything above the backdrop layers, so the shell never covers them. */
  .side,
  .main {
    position: relative;
    z-index: 1;
  }
  .stage {
    position: absolute;
    inset: 0;
    z-index: 0;
  }
  .checker,
  .bd-color,
  .bd-image,
  .bd-overlay {
    position: absolute;
    inset: 0;
  }
  /* A neutral checkerboard drawn from a single 16px SVG tile: the only honest
     way to show "this is transparent". No CSS gradient, and the tile works on
     both a light and a dark palette. */
  .checker {
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Crect width='8' height='8' fill='%23808080' fill-opacity='0.28'/%3E%3Crect x='8' y='8' width='8' height='8' fill='%23808080' fill-opacity='0.28'/%3E%3C/svg%3E");
    background-size: 16px 16px;
  }
  .bd-color {
    background: var(--bd-color);
  }
  .bd-image {
    background-image: var(--bd-image);
    background-size: var(--bd-size);
    background-position: var(--bd-pos);
    background-repeat: no-repeat;
    filter: blur(var(--bd-blur));
    /* Same over-scale as the real backdrop: blur pulls fringe in from the
       edges, and the preview clips it just like .backdrop does. */
    transform: scale(1.06);
  }
  .bd-overlay {
    background: var(--bd-overlay);
  }
  /* No opaque base of its own: the checkerboard is what shows through when the
     backdrop colour (or a surface) is below 100%. `.bd-color` covers it at the
     default, which is exactly the old look. */
  .side {
    flex: none;
    width: 92px;
    padding: 10px 8px;
    background: var(--bg-elev);
    border-right: 1px solid var(--border);
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 5px;
    margin-bottom: 12px;
    color: var(--text-strong);
    font-family: var(--font-display);
    font-size: 10px;
    font-weight: 700;
    letter-spacing: 0.03em;
  }
  .brand i {
    width: 8px;
    height: 8px;
    background: var(--accent);
  }
  .nav {
    display: grid;
    gap: 3px;
  }
  .item {
    position: relative;
    display: flex;
    align-items: center;
    gap: 5px;
    height: 15px;
    padding: 0 5px;
    border-radius: var(--r-sm);
  }
  .item i {
    width: 5px;
    height: 5px;
    background: var(--faint);
  }
  .item b {
    width: 38px;
    height: 3px;
    background: var(--faint);
    opacity: 0.7;
  }
  .item.on {
    background: color-mix(in srgb, var(--accent) 14%, transparent);
  }
  .item.on::before {
    content: "";
    position: absolute;
    left: 0;
    top: 3px;
    bottom: 3px;
    width: 2px;
    background: var(--accent);
  }
  .item.on i,
  .item.on b {
    background: var(--accent);
    opacity: 1;
  }

  .main {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: 26px;
    padding: 0 10px;
    border-bottom: 1px solid var(--border);
    background: color-mix(
      in srgb,
      var(--bg-elev-solid, var(--bg-elev)) var(--a-topbar, 100%),
      transparent
    );
  }
  .title {
    width: 54px;
    height: 4px;
    background: var(--text-strong);
  }
  .chip {
    padding: 1px 6px;
    border: 1px solid var(--border);
    border-radius: var(--r-full);
    color: var(--muted);
    font-size: 7px;
    letter-spacing: 0.04em;
  }
  .body {
    display: grid;
    grid-template-columns: 1.35fr 1fr;
    gap: 8px;
    padding: 10px;
    min-height: 0;
  }
  /* The panel and the mini rows read the alpha the palette already painted
     into `--panel`/`--panel-2`. */
  .card {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--panel);
    min-width: 0;
    backdrop-filter: blur(var(--glass-blur));
  }
  .tag {
    color: var(--accent);
    font-size: 6.5px;
    font-weight: 700;
    letter-spacing: 0.1em;
  }
  .name {
    color: var(--text-strong);
    font-size: 9px;
    font-weight: 650;
    line-height: 1.2;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .line {
    height: 2px;
    background: var(--faint);
    opacity: 0.6;
  }
  .w1 {
    width: 88%;
  }
  .w2 {
    width: 62%;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-top: auto;
  }
  .cta {
    position: relative;
    isolation: isolate;
    overflow: hidden;
    padding: 2px 7px;
    border-radius: var(--r-sm);
    background: var(--accent);
    color: var(--accent-contrast);
    font-size: 7.5px;
    font-weight: 700;
  }
  .cta::before {
    content: "";
    position: absolute;
    inset: calc(-1 * var(--grad-blur, 0px));
    z-index: -1;
    border-radius: inherit;
    background: var(--accent-fill);
    filter: blur(var(--grad-blur, 0px));
    will-change: filter;
  }
  .due {
    color: var(--muted);
    font-size: 7px;
    font-family: var(--font-mono);
  }
  .col {
    display: grid;
    gap: 4px;
    align-content: start;
  }
  .mini {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 5px 6px;
    border: 1px solid var(--border);
    border-radius: var(--r-sm);
    background: var(--panel-2);
  }
  .dot {
    flex: none;
    width: 5px;
    height: 5px;
    border-radius: 50%;
  }
  .ok {
    background: var(--success);
  }
  .warn {
    background: var(--warn);
  }
  .danger {
    background: var(--danger);
  }

  @media (max-width: 560px) {
    .preview {
      height: 148px;
    }
    .side {
      width: 72px;
    }
    .col {
      display: none;
    }
    .body {
      grid-template-columns: 1fr;
    }
  }
</style>
