// Copies the freshly built binary into dist/LeADS.exe.
// Usage: node scripts/copy-dist.mjs [release|fast]
//   release (default) — `npm run build:dist`, full optimised build
//   fast              — `npm run build:quick`, quick iteration build
//
// A running LeADS holds its own exe open, and Windows refuses to overwrite a
// file that is mapped as an image. Renaming the old copy is allowed, though, so
// the build can land while the app is still open: the running process keeps
// going from the renamed file, and the next launch gets the new build.
import { copyFileSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
const repoRoot = resolve(appRoot, "..");

const profile = process.argv[2] ?? "release";
if (profile !== "release" && profile !== "fast") {
  throw new Error(`unknown profile "${profile}", expected release or fast`);
}

const src = join(appRoot, "src-tauri", "target", profile, "app.exe");
const dest = join(repoRoot, "dist", "LeADS.exe");
const staged = `${dest}.new`;
const previous = `${dest}.prev`;

mkdirSync(dirname(dest), { recursive: true });

let swapped = false;
try {
  copyFileSync(src, dest);
} catch (error) {
  if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;

  // Stage the new build, move the locked one aside, then take its place.
  copyFileSync(src, staged);
  try {
    unlinkSync(previous);
  } catch {
    /* no stale copy to clear */
  }
  renameSync(dest, previous);
  renameSync(staged, dest);
  swapped = true;
}

const kb = (statSync(dest).size / 1024).toFixed(0);
console.log(`copied ${profile} build -> ${dest} (${kb} KB)`);
if (profile === "fast") {
  console.log("note: this is a FAST build. Run `npm run build:dist` before a real release.");
}
if (swapped) {
  console.log("note: LeADS was running, so the old build was moved to dist\\LeADS.exe.prev");
  console.log("      close and relaunch it to pick up the new build.");
}