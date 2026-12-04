// Pure manifest repair for the Android build. No SDK, no filesystem: this module
// only edits a string, so a test can exercise every branch without a toolchain.
//
// gen/android is untracked and regenerable. `tauri android init` (or deleting the
// directory) recreates the manifest from a template, so anything added by hand
// disappears and the next APK silently loses it. The build re-applies the
// attributes below on every run instead of assuming they survived.
//
// Attributes every build must carry on `<application>`:
//
//   allowBackup / fullBackupContent — accounts.json holds Moodle web-service
//     tokens, so an Android backup would hand them to the next device.
//
//   hardwareAccelerated — `true` has been the platform default since targetSdk
//     14, but a default is still a default: a library that sets it false, or a
//     future template, turns the webview into software drawing with no error and
//     no symptom other than sluggish scroll. Declaring it removes the question.
//
//   name — points <application> at scripts/android/LeadsApplication.kt, which
//     asks for the panel's fastest refresh rate. Without it the class compiles
//     into the APK but is never instantiated, and a 120Hz phone stays at 60.

export const REQUIRED_APPLICATION_ATTRIBUTES = [
  'android:allowBackup="false"',
  'android:fullBackupContent="false"',
  'android:hardwareAccelerated="true"',
  'android:name=".LeadsApplication"',
];

// Only the `<application` opening tag, up to its `>`, may be touched. Anchoring
// on `<application[\s>]` keeps `<activity` from matching, and comment ranges are
// blanked first (length-preserving) so a commented-out example can never be the
// thing that gets edited instead of the real tag.
export function ensureApplicationAttributes(xml) {
  const attributes = REQUIRED_APPLICATION_ATTRIBUTES;

  const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, (comment) => " ".repeat(comment.length));
  const open = /<application[\s>]/.exec(withoutComments);
  if (!open) {
    throw new Error("no <application> opening tag in the Android manifest");
  }

  const opening = /^<application[^>]*>/.exec(xml.slice(open.index));
  if (!opening) {
    throw new Error("<application> opening tag is not closed on a single line");
  }
  const head = opening[0];
  const tag = head.slice(0, -1);

  // An attribute counts as satisfied only when its *value* matches. Checking
  // just the name would accept `hardwareAccelerated="false"`, which is exactly
  // the state this guard exists to rule out.
  if (attributes.every((attribute) => tag.includes(attribute))) {
    return { xml, repaired: false };
  }

  // Rewrite an attribute present with the wrong value before appending the
  // genuinely missing ones, so the tag never carries the same name twice.
  let nextTag = tag;
  const absent = [];
  for (const attribute of attributes) {
    if (nextTag.includes(attribute)) continue;
    const name = attribute.slice(0, attribute.indexOf("="));
    const present = new RegExp(String.raw`\s${name}\s*=\s*"[^"]*"`).exec(nextTag);
    if (present) {
      nextTag =
        nextTag.slice(0, present.index) +
        " " +
        attribute +
        nextTag.slice(present.index + present[0].length);
    } else {
      absent.push(attribute);
    }
  }

  // One line per missing attribute, directly after `<application`, reusing the
  // indentation of the attributes already there.
  const firstBreak = nextTag.indexOf("\n");
  let patchedTag;
  if (firstBreak === -1) {
    patchedTag = nextTag + absent.map((attribute) => " " + attribute).join("");
  } else {
    const indent = /^[ \t]*/.exec(nextTag.slice(firstBreak + 1))[0];
    patchedTag =
      nextTag.slice(0, firstBreak) +
      absent.map((attribute) => "\n" + indent + attribute).join("") +
      nextTag.slice(firstBreak);
  }

  return {
    xml: xml.slice(0, open.index) + patchedTag + ">" + xml.slice(open.index + head.length),
    repaired: true,
  };
}
