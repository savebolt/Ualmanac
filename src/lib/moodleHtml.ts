/**
 * Moodle content HTML → app-renderable HTML.
 *
 * `mod_page_get_pages_by_courses` returns the page body as Moodle stored it:
 * editor markup, `<script>` tags if the teacher pasted them, inline styles,
 * and `@@PLUGINFILE@@/image.png` placeholders instead of URLs. None of that is
 * safe or legible inside the app, so this rewrites it once, up front.
 *
 * The result is fed to `{@html}` by `MoodleHtml.svelte`, which also intercepts
 * link clicks so the webview never navigates away.
 */

/** A module file, as it appears in `module.contents`. */
export type MoodleFile = { filename?: string; fileurl?: string };

/** Elements that either execute, embed a foreign document, or ask for input. */
const DROP = [
  "script",
  "style",
  "link",
  "meta",
  "base",
  "noscript",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "svg",
  "canvas",
  "video",
  "audio",
  "source",
];

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const PLUGINFILE = "@@PLUGINFILE@@";

/**
 * Rewrites one page body.
 *
 * - `files` comes from the module record and resolves `@@PLUGINFILE@@`.
 * - `base` (the module URL) resolves relative links and image paths, which
 *   older content still contains.
 * - Styling is dropped on purpose: the app's type scale and colours win over
 *   whatever the Moodle editor wrote.
 */
export function renderMoodleHtml(
  raw: string | undefined,
  files: MoodleFile[] = [],
  base?: string
): string {
  if (!raw || typeof DOMParser === "undefined") return "";

  const doc = new DOMParser().parseFromString(raw, "text/html");

  // Embedded video/docs cannot run inside the webview. Turn each frame into a
  // link so the content is still reachable instead of silently disappearing.
  for (const frame of doc.querySelectorAll("iframe")) {
    const src = frame.getAttribute("src") ?? "";
    if (!/^https?:/i.test(src)) {
      frame.remove();
      continue;
    }
    const a = doc.createElement("a");
    a.setAttribute("href", src);
    a.setAttribute("rel", "noreferrer");
    a.textContent = /youtube\.com|youtu\.be|vimeo\.com/i.test(src)
      ? "Open video in browser"
      : "Open embedded content in browser";
    frame.replaceWith(a);
  }

  for (const selector of DROP) doc.querySelectorAll(selector).forEach((el) => el.remove());

  // Moodle's editor pads content with empty paragraphs and leading/trailing
  // <br>s. Once an iframe becomes a link, that padding is all that is left.
  for (const p of doc.querySelectorAll("p")) {
    const keeps = Array.from(p.childNodes).some((n) =>
      n.nodeType === 1
        ? (n as Element).tagName !== "BR"
        : Boolean(n.textContent?.trim())
    );
    if (!keeps) {
      p.remove();
      continue;
    }
    const isPadding = (n: ChildNode | null) =>
      !!n && (n.nodeName === "BR" || (n.nodeType === 3 && !n.textContent?.trim()));
    while (isPadding(p.firstChild)) p.firstChild!.remove();
    while (isPadding(p.lastChild)) p.lastChild!.remove();
  }

  // @@PLUGINFILE@@/foto.png → the file URL that carries the token.
  const byName = new Map<string, string>();
  for (const f of files) {
    if (!f.filename || !f.fileurl) continue;
    byName.set(decode(f.filename).toLowerCase(), f.fileurl);
  }

  const resolve = (value: string): string => {
    const url = value.trim();
    if (url.startsWith(PLUGINFILE)) {
      const name = decode(url.slice(PLUGINFILE.length + 1).split("?")[0]).toLowerCase();
      return byName.get(name) ?? "";
    }
    if (!base) return url;
    try {
      return new URL(url, base).toString();
    } catch {
      return url;
    }
  };

  for (const el of doc.querySelectorAll("[src]")) {
    const src = resolve(el.getAttribute("src") ?? "");
    if (/^https?:\/\//i.test(src)) el.setAttribute("src", src);
    else el.removeAttribute("src");
  }

  // An image whose file the module does not list would render as a broken box.
  doc.querySelectorAll("img").forEach((img) => {
    if (!img.getAttribute("src")) {
      img.remove();
      return;
    }
    img.removeAttribute("width");
    img.removeAttribute("height");
    img.removeAttribute("srcset");
  });

  for (const a of doc.querySelectorAll("a[href]")) {
    const href = resolve(a.getAttribute("href") ?? "");
    if (!/^(https?:|mailto:)/i.test(href)) {
      a.removeAttribute("href");
      continue;
    }
    a.setAttribute("href", href);
    a.removeAttribute("target");
    a.setAttribute("rel", "noreferrer");
  }

  for (const el of doc.querySelectorAll("*")) {
    for (const attr of [...el.attributes]) {
      if (attr.name.startsWith("on")) el.removeAttribute(attr.name);
    }
    el.removeAttribute("style");
    el.removeAttribute("class");
    el.removeAttribute("id");
  }

  return doc.body.innerHTML;
}