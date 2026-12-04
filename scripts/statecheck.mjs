#!/usr/bin/env node
// Checks the vault contract against the code.
//
//   node scripts/statecheck.mjs [--allow-missing]
//
// Two things must agree:
//   1. `KEY_PATTERNS` in src/lib/memoryKeys.ts
//   2. the `leads.ui.*` rows in the vault note (Architecture/Page memory.md)
//
// It also rejects a raw string literal passed to readUi / writeUi / removeUi /
// uiWriter: keys have to come from memoryKeys.ts, otherwise the checker cannot
// see them.
//
// The vault lives outside the repo, so its location is configurable:
//   LEADS_VAULT=C:\path\to\LeADS
//   LEADS_MEMORY_NOTE=C:\path\to\Page memory.md
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
const srcRoot = join(appRoot, "src");

const vault =
  process.env.LEADS_VAULT ?? join(homedir(), "Documents", "Obsidian Vault", "LeADS");
const notePath =
  process.env.LEADS_MEMORY_NOTE ?? join(vault, "Architecture", "Page memory.md");

const allowMissing = process.argv.includes("--allow-missing");
const problems = [];
const notes = [];

/* ------------------------------------------------------------------ code */

const memoryKeysPath = join(srcRoot, "lib", "memoryKeys.ts");
const memoryKeys = readFileSync(memoryKeysPath, "utf8");
const block = /export const KEY_PATTERNS = \[([\s\S]*?)\] as const;/.exec(memoryKeys)?.[1];
if (!block) {
  problems.push(`memoryKeys.ts: KEY_PATTERNS block not found`);
}
const codePatterns = [...(block ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
if (codePatterns.length === 0) {
  problems.push("memoryKeys.ts: KEY_PATTERNS is empty");
}

const seen = new Set();
for (const pattern of codePatterns) {
  if (seen.has(pattern)) problems.push(`memoryKeys.ts: duplicate pattern "${pattern}"`);
  seen.add(pattern);
}

/* ------------------------------------------------------------- raw keys */

const sourceFiles = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full);
    else if (/\.(ts|svelte)$/.test(entry)) sourceFiles.push(full);
  }
}
walk(srcRoot);

const rawLiteral =
  /\b(?:readUi|writeUi|removeUi|uiWriter)(?:<[^>]*>)?\(\s*["'`]/;
for (const file of sourceFiles) {
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (rawLiteral.test(line)) {
      problems.push(
        `${relative(appRoot, file)}:${index + 1}: raw key literal — use keys.* from memoryKeys.ts`,
      );
    }
  });
}

/* ------------------------------------------------------------------ note */

let docPatterns = [];
try {
  const note = readFileSync(notePath, "utf8");
  const rows = [...note.matchAll(/^\|\s*`leads\.ui\.([^`]+)`/gm)];
  docPatterns = rows.map((m) => m[1]);
  if (docPatterns.length === 0) {
    problems.push(`${notePath}: no "leads.ui.*" rows found`);
  }
} catch {
  if (allowMissing) {
    notes.push(`note not found, skipped: ${notePath}`);
  } else {
    problems.push(
      `note not found: ${notePath} (set LEADS_VAULT, or pass --allow-missing)`,
    );
  }
}

if (docPatterns.length > 0) {
  const docSet = new Set(docPatterns);
  for (const pattern of codePatterns) {
    if (!docSet.has(pattern)) {
      problems.push(`documented? no — code has "leads.ui.${pattern}"`);
    }
  }
  for (const pattern of docSet) {
    if (!codePatterns.includes(pattern)) {
      problems.push(`stale doc — note lists "leads.ui.${pattern}" but code does not`);
    }
  }
}

/* ---------------------------------------------------------------- result */

for (const note of notes) console.log(`note: ${note}`);

if (problems.length) {
  console.error(`statecheck: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `statecheck: ${codePatterns.length} keys, ${docPatterns.length} documented rows, 0 problems`,
);