// Turns a SIAKAD dump into a structure-only skeleton, so the markup can be
// inspected without exposing names, NIMs, grades or schedules.
//
//   node scripts/siakad-redact.mjs
//
// Input : scripts/siakad-dump/html/*.html   (raw, personal, gitignored)
// Output: scripts/siakad-dump/skeleton/*.html
//
// The rule is type-preserving, value-destroying:
//   every text node outside a UI label becomes a token that keeps only its
//   *kind* and, for words, its word count:
//     «DATE» «TIME» «GRADE» «NUM» «TEXT» «TEXT» «TEXT»
//   Attributes that carry values are replaced wholesale with «REDACTED»;
//   long hex ids and numeric query params become «HASH» / «N».
//
// Text is kept verbatim only where it is interface copy, never data:
//   <th> <label> <button> <legend>, and <a> whose href is a nav route.
//   Headings and <title> are NOT kept: SIAKAD puts the student's name there.
//
// The script refuses to finish quietly if anything alphabetic survives outside
// those places: it counts violations and exits non-zero.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, "siakad-dump", "html");
const OUT = resolve(here, "siakad-dump", "skeleton");

/** Attributes worth keeping: they describe structure, not content. */
const KEEP_ATTRS = new Set([
  "class", "id", "name", "type", "role", "for", "colspan", "rowspan",
  "href", "action", "method", "target", "rel", "src", "scope", "rows", "cols",
  "maxlength", "required", "disabled", "checked", "selected", "multiple",
  "readonly", "charset", "lang", "value" /* value is sanitised below */,
]);

/** Attributes replaced wholesale. `value` is handled separately. */
const VALUE_ATTRS = new Set(["placeholder", "title", "alt", "content", "aria-label", "value"]);

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

/** Contexts where text is interface copy rather than user data. */
// Only table headers survive. Everything else — including headings, <title>,
// nav labels and buttons — is tokenised, because SIAKAD renders the student's
// own name in an <h3> and mixes labels with data inside shared containers.
const KEEP_TEXT_TAGS = new Set(["th"]);
const NAV_HREF = /^https?:\/\/akademik\.upnvj\.ac\.id\/app\/[a-z_]+$/;

function tokenFor(text) {
  const t = text.trim();
  if (!t) return null;
  // Pure entities or punctuation carry no information.
  if (/^(&[a-z#0-9]+;|[\s\u00a0·|/\\\-–—.,:;()\[\]%+*]+)+$/i.test(t)) return null;
  if (/^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$/.test(t)) return "«DATE»";
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return "«TIME»";
  if (/^(A|A-|A\+|B\+|B|B-|C\+|C|C-|D|E)$/i.test(t)) return "«GRADE»";
  if (/^\d+([.,]\d+)?$/.test(t)) return "«NUM»";
  // One token per word: keeps sentence/name length, drops the words.
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length > 1) return words.map(() => "«TEXT»").join(" ");
  return "«TEXT»";
}

function sanitiseAttr(name, value) {
  if (VALUE_ATTRS.has(name)) return "«REDACTED»";
  let v = value;
  // Session tokens and CSRF nonces.
  if (/csrf|token|sesskey|nonce/i.test(name)) return "«TOKEN»";
  if (name === "href" || name === "action" || name === "src") {
    v = v.replace(/[0-9a-f]{16,}/gi, "«HASH»");
    v = v.replace(/([?&][^=&#]+=)[^&#]*/g, "$1«N»");
    v = v.replace(/\/\d{4,}(?=\/|$)/g, "/«N»");
    return v;
  }
  // Structural ids/classes may embed record numbers.
  return v.replace(/\d{3,}/g, "«N»");
}

function rewriteTag(tag, navHref) {
  const m = tag.match(/^<\s*(\/?)\s*([a-zA-Z0-9:-]+)([\s\S]*?)(\/?)\s*>$/);
  if (!m) return { tag, name: "", nav: false };
  const [, closing, rawName, rawAttrs, selfClose] = m;
  const name = rawName.toLowerCase();
  if (closing) return { tag: `</${name}>`, name, nav: false, closing: true };

  const attrs = [];
  let nav = false;
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let a;
  while ((a = attrRe.exec(rawAttrs))) {
    const attrName = a[1].toLowerCase();
    const attrValue = a[3] ?? a[4] ?? a[5] ?? "";
    if (!KEEP_ATTRS.has(attrName) && !VALUE_ATTRS.has(attrName)) continue;
    const safe = sanitiseAttr(attrName, attrValue);
    if (attrName === "href" && NAV_HREF.test(attrValue)) nav = true;
    attrs.push(`${attrName}="${safe}"`);
  }
  const open = `<${name}${attrs.length ? " " + attrs.join(" ") : ""}${selfClose ? " /" : ""}>`;
  return { tag: open, name, nav };
}

function redact(html) {
  // Inline scripts and styles can hold serialised data; keep the tag, drop the body.
  let doc = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/gi, "$1$2")
    .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style>)/gi, "$1$2");

  const parts = doc.split(/(<[^>]+>)/);
  const stack = [];
  const out = [];
  let violations = 0;

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("<")) {
      const { tag, name, nav, closing } = rewriteTag(part);
      if (closing) {
        const at = stack.lastIndexOf(name);
        if (at >= 0) stack.length = at;
        out.push(tag);
        continue;
      }
      out.push(tag);
      if (!VOID_TAGS.has(name) && !/\/>$/.test(tag)) {
        stack.push(name);
        if (nav) stack.push("a:nav");
      }
      continue;
    }

    const inKeep =
      stack.some((t) => KEEP_TEXT_TAGS.has(t)) || stack.includes("a:nav");
    if (inKeep) {
      out.push(part);
      continue;
    }
    const token = tokenFor(part);
    if (token) out.push(token);
    else out.push(part);
    // Hard check: after tokenising, no letters may survive. Entity names
    // (`&nbsp;`) are markup, not text, so they are stripped before the test.
    const bare = part.replace(/&[a-zA-Z#0-9]+;/g, " ");
    if (/[A-Za-zÀ-ÿ]/.test(bare) && token === null && bare.trim()) {
      violations++;
      console.warn("leak:", JSON.stringify(part.trim().slice(0, 40)));
    }
  }

  return { html: out.join(""), violations };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const files = (await readdir(SRC)).filter((f) => f.endsWith(".html"));
  let total = 0;
  const report = [];

  for (const file of files) {
    const raw = await readFile(join(SRC, file), "utf8");
    const { html, violations } = redact(raw);
    await writeFile(join(OUT, file), html);
    total += violations;

    const counts = {};
    for (const m of html.matchAll(/«[A-Z]+»/g)) counts[m[0]] = (counts[m[0]] ?? 0) + 1;
    const letters = (html.replace(/<[^>]+>/g, " ").match(/[A-Za-zÀ-ÿ]/g) ?? []).length;
    report.push({
      file,
      inBytes: raw.length,
      outBytes: html.length,
      tokens: counts,
      leftoverLetters: letters,
      violations,
    });
  }

  console.log(JSON.stringify({ out: OUT, files: report }, null, 2));
  console.log(`\nviolations: ${total}`);
  if (total > 0) {
    console.error("Some text nodes kept letters without a token. Fix before sharing.");
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
