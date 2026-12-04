// Exercises the Android manifest guard without running Gradle.
//
//   node scripts/android-manifestcheck.mjs
//
// The guard is the only part of the Android build that edits a file the build
// then trusts, and it edits a file that `tauri android init` regenerates. A bug
// here is invisible until an APK ships with backup on or hardware acceleration
// off, so each branch gets a case: missing, present-but-wrong, already correct,
// and a commented-out decoy that must not be touched.
import {
  ensureApplicationAttributes,
} from "./android/manifest.mjs";

let checks = 0;
let problems = 0;

function check(label, condition, detail) {
  checks++;
  if (condition) return;
  problems++;
  console.error(`  x ${label}${detail === undefined ? "" : `\n      ${detail}`}`);
}

function applicationTag(xml) {
  // Blank comments before searching, exactly like the guard does. Without this
  // a commented-out `<application android:allowBackup="true">` decoy would be
  // what the assertions read, and the test would be measuring its own bug.
  const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, (comment) => " ".repeat(comment.length));
  const match = /<application[^>]*>/.exec(withoutComments);
  if (!match) return "";
  // Map the index back onto the original text: the comment blanking preserves
  // length, so the offsets line up one to one.
  return xml.slice(match.index, match.index + match[0].length);
}

function attr(xml, name) {
  const tag = applicationTag(xml);
  const match = new RegExp(`${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match ? match[1] : undefined;
}

function countAttr(xml, name) {
  const tag = applicationTag(xml);
  return (tag.match(new RegExp(name, "g")) ?? []).length;
}

/* -------------------------------------------------------------- templates */

const bare = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name">
        <activity android:name=".MainActivity" />
    </application>
</manifest>`;

/* ------------------------------------------------------------------- cases */

const first = ensureApplicationAttributes(bare);
check("bare template is repaired", first.repaired === true);
check("backup disabled", attr(first.xml, "android:allowBackup") === "false");
check("full backup disabled", attr(first.xml, "android:fullBackupContent") === "false");
check("hardware acceleration on", attr(first.xml, "android:hardwareAccelerated") === "true");
check("application class named", attr(first.xml, "android:name") === ".LeadsApplication");
check("manifest still parses as one application tag", (first.xml.match(/<application/g) ?? []).length === 1);
check("activity survives", first.xml.includes('android:name=".MainActivity"'));

// Idempotent: a second run on its own output must not touch anything, or every
// build would rewrite the manifest and dirty the working tree for no reason.
const second = ensureApplicationAttributes(first.xml);
check("second run is a no-op", second.repaired === false);
check("second run keeps the text identical", second.xml === first.xml);

// Present but wrong is the dangerous case: the original guard only looked for
// the attribute *name*, so hardwareAccelerated="false" passed as satisfied.
const wrong = bare
  .replace('android:icon="@mipmap/ic_launcher"', 'android:icon="@mipmap/ic_launcher"\n        android:hardwareAccelerated="false"');
const repairedWrong = ensureApplicationAttributes(wrong);
check("wrong value is repaired", repairedWrong.repaired === true);
check("wrong value is corrected", attr(repairedWrong.xml, "android:hardwareAccelerated") === "true");
check("no duplicate attribute", countAttr(repairedWrong.xml, "android:hardwareAccelerated") === 1);

// A decoy inside a comment must not be mistaken for the real tag.
const commented = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <!-- <application android:allowBackup="true"> -->
    <application
        android:icon="@mipmap/ic_launcher">
        <activity android:name=".MainActivity" />
    </application>
</manifest>`;
const fromComment = ensureApplicationAttributes(commented);
check("comment decoy is ignored", attr(fromComment.xml, "android:allowBackup") === "false");
check("comment is preserved", fromComment.xml.includes('<!-- <application android:allowBackup="true"> -->'));

// Single-line <application ...> has no newline to hang attributes on.
const singleLine = '<manifest><application android:label="LeADS"><activity android:name=".MainActivity" /></application></manifest>';
const fromSingle = ensureApplicationAttributes(singleLine);
check("single-line tag is repaired", fromSingle.repaired === true);
check("single-line keeps its label", attr(fromSingle.xml, "android:label") === "LeADS");
check("single-line gets the app class", attr(fromSingle.xml, "android:name") === ".LeadsApplication");

// A manifest with no <application> at all must fail loudly, not silently pass.
let threw = false;
try {
  ensureApplicationAttributes('<manifest android:versionCode="1" />');
} catch {
  threw = true;
}
check("missing application tag throws", threw);

/* ---------------------------------------------------------------- report */

console.log(`\nandroid-manifestcheck: ${checks} checks, ${problems} problems`);
process.exit(problems === 0 ? 0 : 1);
