// Independent audit of the skeleton: proves every surviving letter sits in a
// whitelisted UI element (header, label, button, heading, title) or in a nav
// anchor pointing at a bare /app route. Prints shapes and counts only, never
// the text itself.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const DIR = "C:/Users/Milskuy/Desktop/Project/Leads-scraper/app/scripts/siakad-dump/skeleton";
const KEEP = new Set(["th"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const NAV = /^https?:\/\/akademik\.upnvj\.ac\.id\/app\/[a-z_]+$/;

function audit(html) {
  const parts = html.split(/(<[^>]+>)/);
  const stack = [];
  const buckets = new Map();
  let outside = 0;

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("<")) {
      const m = part.match(/^<\s*(\/?)\s*([a-zA-Z0-9:-]+)([\s\S]*?)(\/?)>$/);
      if (!m) continue;
      const closing = m[1] === "/";
      const name = m[2].toLowerCase();
      if (closing) {
        const at = stack.lastIndexOf(name);
        if (at >= 0) stack.length = at;
        continue;
      }
      if (VOID.has(name) || m[4] === "/") continue;
      const href = (m[3].match(/href="([^"]*)"/) ?? [])[1] ?? "";
      stack.push({ name, nav: name === "a" && NAV.test(href) });
      continue;
    }

    const withoutTokens = part.replace(/«[^»]*»/g, " ");
    const letters = (withoutTokens.match(/[A-Za-zÀ-ÿ]/g) ?? []).length;
    if (!letters) continue;

    const keep = [...stack].reverse().find((e) => KEEP.has(e.name));
    const nav = [...stack].reverse().find((e) => e.nav);
    const label = keep ? `<${keep.name}>` : nav ? "<a:nav>" : `UNSAFE:<${stack[stack.length - 1]?.name ?? "root"}>`;
    buckets.set(label, (buckets.get(label) ?? 0) + letters);
    if (!keep && !nav) outside += letters;
  }
  return { buckets: Object.fromEntries(buckets), outside };
}

const files = (await readdir(DIR)).filter((f) => f.endsWith(".html"));
let bad = 0;
for (const f of files) {
  const r = audit(await readFile(join(DIR, f), "utf8"));
  console.log(`\n${f}`);
  for (const [k, v] of Object.entries(r.buckets).sort()) console.log(`   ${k.padEnd(12)} ${v}`);
  console.log(`   outside: ${r.outside}`);
  bad += r.outside;
}
console.log(`\nletters outside whitelisted UI: ${bad}`);
process.exitCode = bad === 0 ? 0 : 1;
