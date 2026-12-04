#!/usr/bin/env node
// Builds, installs and launches the Android app in one command.
//
//   node scripts/android-build.mjs [--target x86_64|arm64] [--release]
//                                  [--install] [--launch] [--skip-frontend]
//
// Why this exists instead of `npx tauri android build`:
//
//   `tauri android build` hands the jniLibs step to cargo-mobile2, which symlinks
//   gen/android/app/src/main/jniLibs/<abi>/libapp_lib.so to the cargo output.
//   Windows refuses that without Developer Mode:
//
//     Failed to create the symbolic link ... (file clobbering enabled):
//     Creation symbolic link is not allowed for this system.
//
//   No CLI flag or env var switches it to a copy. Running gradlew.bat on its own
//   does not work either: Tauri-generated `rustBuild*` tasks read
//   gen/android/.tauri/cli-options-server.json, which only exists while
//   `tauri android build` is running.
//
//   So the sequence is: cargo builds the .so, we copy it into jniLibs, and Gradle
//   assembles the APK with the matching rustBuild task excluded.
//
// The gradle `-x` list is computed from the flags on purpose: Gradle hard-fails
// with "Task 'X' not found in root project" when asked to exclude a task that is
// not in the current task graph, so excluding the universal or the other ABI's
// rust task unconditionally would break both this run and --release.
//
// The APK path is discovered after Gradle, never constructed. AGP names the output
// directory after the ABI on its own terms and has changed that mapping before;
// globbing is the only form of this that survives.
//
// `--release` is signed as a post-step with apksigner, because an unsigned APK
// cannot be installed by Android.
//
// `--launch` implies `--install`. Anything that talks to adb uses the device adb
// reports, so boot the emulator (or plug the phone in) first.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { ensureApplicationAttributes } from "./android/manifest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, "..");
const srcTauri = join(appRoot, "src-tauri");
const genAndroid = join(srcTauri, "gen", "android");

const localAppData = process.env.LOCALAPPDATA;
if (!localAppData) {
  throw new Error("LOCALAPPDATA is not set; this script targets a Windows host");
}

const javaHome = join(localAppData, "Programs", "Java", "temurin-21");
const androidHome = join(localAppData, "Android", "Sdk");
const adb = join(androidHome, "platform-tools", "adb.exe");

const appId = "id.ac.upnvj.leads.app";
const activity = `${appId}/.MainActivity`;

// Release signing material lives outside the repo on purpose: it is a secret, and
// a checked-in keystore would be one `git add .` away from being published.
const keystoreDir = join(homedir(), ".leads-keys");
const keystorePath = join(keystoreDir, "leads-release.jks");
const keystorePasswordPath = join(keystoreDir, "leads-release.password");
const keystoreAlias = "leads";

/* ------------------------------------------------------------------ flags */

const TARGETS = {
  x86_64: {
    triple: "x86_64-linux-android",
    // The jniLibs directory and the APK path use the ABI name, not the cargo
    // triple: Gradle calls arm64 "arm64-v8a", never "arm64".
    jniLibsAbi: "x86_64",
    // ...but the APK output directory drops the "-v8a": jniLibs says
    // "arm64-v8a" while outputs/apk says "arm64", which is the whole bug.
    apkAbi: "x86_64",
    cargoName: "X86_64",
  },
  arm64: {
    triple: "aarch64-linux-android",
    jniLibsAbi: "arm64-v8a",
    apkAbi: "arm64",
    cargoName: "Arm64",
  },
};

const help = `Usage: node scripts/android-build.mjs [options]

  --target <abi>    x86_64 (default, emulator) or arm64 (device)
  --release         optimised build instead of debug, signed with the release key
  --install         adb install -r the finished APK
  --launch          install, then force-stop and start ${appId} (implies --install)
  --skip-frontend   reuse the existing app/build output instead of running npm run build
  --help            show this message
`;

function fail(message) {
  console.error(`android-build: ${message}`);
  process.exit(1);
}

// stdout is needed for the paths apksigner prints, so `run` cannot always inherit.
// On failure the child output is replayed either way; it is never swallowed.
function run(command, args, cwd, env, { capture = false } = {}) {
  // shell: true is required on Windows for gradlew.bat and the NDK's .cmd
  // wrappers. stdio inherit keeps real compiler and Gradle output visible.
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    shell: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (capture) {
      if (result.stdout) process.stderr.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    fail(`${currentStep} failed (exit ${result.status}): ${command} ${args.join(" ")}`);
  }
  return capture ? (result.stdout ?? "") + (result.stderr ?? "") : "";
}

/* ------------------------------------------------------------ environment */

let currentStep = "";

function step(title) {
  currentStep = title;
  console.log(`\n==> ${title}`);
}

const argv = process.argv.slice(2);
const opts = {
  target: "x86_64",
  release: false,
  install: false,
  launch: false,
  skipFrontend: false,
};

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  // Both `--target x` and `--target=x` are accepted.
  const eq = arg.indexOf("=");
  const name = eq === -1 ? arg : arg.slice(0, eq);
  const inline = eq === -1 ? undefined : arg.slice(eq + 1);

  switch (name) {
    case "--target": {
      const value = inline ?? argv[++i];
      if (value === undefined) {
        fail(`--target needs a value (${Object.keys(TARGETS).join(" or ")})`);
      }
      if (!Object.hasOwn(TARGETS, value)) {
        fail(`unknown target "${value}", expected ${Object.keys(TARGETS).join(" or ")}`);
      }
      opts.target = value;
      break;
    }
    case "--release":
      opts.release = true;
      break;
    case "--install":
      opts.install = true;
      break;
    case "--launch":
      opts.launch = true;
      // Launching a stale APK is never what anyone means.
      opts.install = true;
      break;
    case "--skip-frontend":
      opts.skipFrontend = true;
      break;
    case "--help":
    case "-h":
      process.stdout.write(help);
      process.exit(0);
      break;
    default:
      fail(`unknown option "${arg}" (try --help)`);
  }
}

const target = TARGETS[opts.target];
const profile = opts.release ? "release" : "debug";
const gradleVariant = `${target.cargoName}${opts.release ? "Release" : "Debug"}`;

function findNdk() {
  const ndkRoot = join(androidHome, "ndk");
  try {
    const versions = readdirSync(ndkRoot).filter((entry) =>
      statSync(join(ndkRoot, entry)).isDirectory(),
    );
    if (versions.length === 1) return join(ndkRoot, versions[0]);
    if (versions.length > 1) {
      fail(`${ndkRoot} holds ${versions.length} NDKs (${versions.join(", ")}), keep one`);
    }
    fail(`${ndkRoot} is empty; install an NDK through the SDK manager`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  // Only reached when the ndk directory cannot be listed at all.
  return join(ndkRoot, "27.2.12479018");
}

const javaExe = join(javaHome, "bin", "java.exe");
if (!existsSync(javaExe)) {
  fail(`JAVA_HOME is incomplete, ${javaExe} is missing (install temurin-21 or fix the path)`);
}
if (!existsSync(join(androidHome, "platform-tools"))) {
  fail(`Android SDK not found at ${androidHome}`);
}

const ndkHome = findNdk();
const ndkBin = join(ndkHome, "toolchains", "llvm", "prebuilt", "windows-x86_64", "bin");
const linker = join(ndkBin, `${target.triple}24-clang.cmd`);
if (!existsSync(linker)) {
  fail(`linker not found: ${linker} (no usable NDK for ${opts.target} under ${ndkHome})`);
}

// Cargo reads CARGO_TARGET_<TRIPLE>_LINKER, while cc-rs reads the C-style names
// spelled with the triple verbatim, dashes and all, so CC_x86_64-linux-android
// is a legitimate process.env key. Setting AR stops cc-rs hunting for a host ar.
const tripleEnv = target.triple.toUpperCase().replaceAll("-", "_");
const env = {
  ...process.env,
  JAVA_HOME: javaHome,
  ANDROID_HOME: androidHome,
  ANDROID_SDK_ROOT: androidHome,
  NDK_HOME: ndkHome,
  PATH: `${join(javaHome, "bin")};${process.env.PATH ?? ""}`,
  [`CARGO_TARGET_${tripleEnv}_LINKER`]: linker,
  [`CC_${target.triple}`]: linker,
  [`CXX_${target.triple}`]: join(ndkBin, `${target.triple}24-clang++.cmd`),
  [`AR_${target.triple}`]: join(ndkBin, "llvm-ar.exe"),
};

/* ------------------------------------------------------------------ apk */

// AGP decides the output directory name itself and it is not the jniLibs ABI:
// arm64 builds land in outputs/apk/arm64/debug/app-arm64-debug.apk, while jniLibs
// wants arm64-v8a. Rather than encode that mapping a second time, look at what
// Gradle actually wrote and require exactly one candidate.
function discoverApk() {
  const dir = join(genAndroid, "app", "build", "outputs", "apk", target.apkAbi, profile);
  if (!existsSync(dir)) {
    fail(`gradle finished but ${dir} does not exist`);
  }
  // gen/android/app/build.gradle.kts defines no signingConfig for the release
  // build type, so AGP writes exactly one product for it: app-<abi>-release-unsigned.apk.
  // That unsigned file is the artifact to sign, not one to skip. Debug is the
  // opposite: Gradle signs it with the debug key, so a stray -unsigned apk there
  // means something unexpected wrote into the output directory.
  const candidates = readdirSync(dir)
    .filter((entry) => entry.endsWith(".apk"))
    .filter((entry) => opts.release || !/-unsigned\.apk$/i.test(entry))
    .map((entry) => join(dir, entry));
  if (candidates.length === 0) {
    fail(`gradle finished but no APK was found in ${dir}`);
  }
  if (candidates.length > 1) {
    fail(`expected exactly one APK in ${dir}, found ${candidates.length}:\n  ${candidates.join("\n  ")}`);
  }
  return candidates[0];
}

/* --------------------------------------------------------------- signing */

// Numeric version sort: build-tools 36.1.0 must beat 36.0.0, which string
// comparison gets wrong once a component reaches two digits.
function compareVersions(a, b) {
  const pa = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const pb = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function findApksigner() {
  const buildTools = join(androidHome, "build-tools");
  if (!existsSync(buildTools)) {
    fail(`no build-tools under ${androidHome}; install one through the SDK manager`);
  }
  const versions = readdirSync(buildTools)
    .filter((entry) => statSync(join(buildTools, entry)).isDirectory())
    .sort(compareVersions);
  if (versions.length === 0) {
    fail(`${buildTools} is empty; install build-tools through the SDK manager`);
  }
  for (let i = versions.length - 1; i >= 0; i--) {
    const candidate = join(buildTools, versions[i], "apksigner.bat");
    if (existsSync(candidate)) return candidate;
  }
  fail(`no apksigner.bat in any of ${buildTools} (${versions.join(", ")})`);
}

function missingSigningMaterial() {
  const missing = [];
  if (!existsSync(keystorePath)) missing.push(keystorePath);
  if (!existsSync(keystorePasswordPath)) missing.push(keystorePasswordPath);
  if (missing.length === 0) return false;
  fail(
    `--release needs signing material that is missing: ${missing.join(", ")}\n` +
      `  keystore:       ${keystorePath}\n` +
      `  password file:  ${keystorePasswordPath}\n` +
      `Both live outside the repo on purpose and must never be committed.\n` +
      `An unsigned APK cannot be installed, so this build stops instead.`,
  );
}

// Signing is a post-step rather than a Gradle signingConfig on purpose: the
// Gradle project lives in gen/android, which is untracked and regenerated by
// `tauri android init`, so a signing block added there would vanish on the next
// init and --release would quietly go back to unsigned.
function signRelease(apk) {
  missingSigningMaterial();

  // Signing in place would overwrite what Gradle produced, leaving the build
  // output to depend on whether this script ran. --out leaves the artifact
  // intact and yields a filename the user can identify when copying the APK to
  // a phone: app-<abi>-release-unsigned.apk is a lie once the file is signed.
  // A previous run signs over the same name and apksigner --out overwrites it.
  const signedDir = join(genAndroid, "app", "build", "outputs", "apk", target.apkAbi, "signed");
  const signed = join(signedDir, `LeADS-${target.apkAbi}-${profile}.apk`);
  mkdirSync(signedDir, { recursive: true });

  // Reading the secret into this process and handing it to apksigner via env:
  // keeps it out of argv, which every user on the machine can read from the
  // process list. Only the variable name goes on the command line.
  const password = readFileSync(keystorePasswordPath, "utf8").trim();
  if (password.length === 0) {
    fail(`${keystorePasswordPath} is empty`);
  }
  const passwordEnv = { ...env, LEADS_ANDROID_KS_PASS: password };

  const apksigner = findApksigner();
  console.log(`apksigner: ${apksigner}`);

  step("Signing the release APK (apksigner, v2 + v3)");
  // v1-only is rejected by Android 11+; v2 and v3 are named explicitly so a
  // future apksigner default cannot silently downgrade the signature.
  run(
    apksigner,
    [
      "sign",
      "--ks", keystorePath,
      "--ks-key-alias", keystoreAlias,
      "--ks-pass", "env:LEADS_ANDROID_KS_PASS",
      "--key-pass", "env:LEADS_ANDROID_KS_PASS",
      "--v2-signing-enabled", "true",
      "--v3-signing-enabled", "true",
      "--out", signed,
      apk,
    ],
    appRoot,
    passwordEnv,
  );

  step("Verifying the signature (apksigner verify --print-certs)");
  const verified = run(
    apksigner,
    ["verify", "--verbose", "--print-certs", signed],
    appRoot,
    env,
    { capture: true },
  );
  process.stdout.write(verified);

  const schemes = [1, 2, 3, 4].filter((version) => {
    const pattern = new RegExp(String.raw`Verified using v${version} scheme[^:]*:\s*(true|false)`, "i");
    const match = pattern.exec(verified);
    return match ? match[1].toLowerCase() === "true" : false;
  });
  if (!schemes.includes(2) || !schemes.includes(3)) {
    fail(`apksigner verify passed but v2 and v3 are not both present (found: ${schemes.join(", ") || "none"})`);
  }
  console.log(`signature schemes: ${schemes.map((version) => "v" + version).join(" ")}`);
  return signed;
}

/* ------------------------------------------------------------------ steps */

function main() {
  console.log(`android-build: ${opts.target} / ${profile} (${target.triple})`);
  // Fail on missing signing material before a multi-minute release build, not
  // after it.
  if (opts.release) {
    missingSigningMaterial();
  }

  step("Building the frontend (npm run build)");
  if (opts.skipFrontend) {
    console.log("skipped by --skip-frontend, reusing app/build");
  } else {
    run("npm", ["run", "build"], appRoot, env);
  }

  step(`Building libapp_lib.so (cargo build --target ${target.triple} --lib)`);
  // custom-protocol is mandatory: without it Tauri's build script sets dev = true,
  // the app loads http://localhost:1420 instead of the embedded assets, and the
  // device shows "Failed to request http://localhost:1420/". It reads as redundant
  // next to a plain `cargo build --lib`. It is not. DO NOT REMOVE.
  run(
    "cargo",
    [
      "build",
      "--manifest-path",
      join(srcTauri, "Cargo.toml"),
      "--target",
      target.triple,
      "--lib",
      "--features",
      "custom-protocol",
      ...(opts.release ? ["--release"] : []),
    ],
    srcTauri,
    env,
  );

  step(`Copying libapp_lib.so into jniLibs/${target.jniLibsAbi}`);
  // This copy stands in for the symlink cargo-mobile2 would have created. It is
  // the entire reason this script exists; see the header comment.
  const soSource = join(srcTauri, "target", target.triple, profile, "libapp_lib.so");
  const jniLibsDir = join(genAndroid, "app", "src", "main", "jniLibs", target.jniLibsAbi);
  if (!existsSync(soSource)) {
    fail(`cargo did not produce ${soSource}`);
  }
  mkdirSync(jniLibsDir, { recursive: true });
  copyFileSync(soSource, join(jniLibsDir, "libapp_lib.so"));
  const soMb = (statSync(soSource).size / 1024 / 1024).toFixed(1);
  console.log(`copied ${soSource}`);
  console.log(`    -> ${join(jniLibsDir, "libapp_lib.so")} (${soMb} MB)`);

  // Kotlin that has to survive `tauri android init`. gen/android is regenerated
  // from a template, so a class added under its source tree is lost on the next
  // init while the manifest still points at it — a build failure at best, a
  // silent downgrade to 60Hz at worst if the attribute is regenerated too.
  // Keeping the source here and copying it in makes gen/ disposable.
  step("Copying the app-level Kotlin (scripts/android → gen/android)");
  const kotlinSourceDir = join(here, "android");
  const kotlinPackageDir = join(genAndroid, "app", "src", "main", "java", "id", "ac", "upnvj", "leads", "app");
  if (existsSync(kotlinSourceDir)) {
    mkdirSync(kotlinPackageDir, { recursive: true });
    for (const entry of readdirSync(kotlinSourceDir)) {
      if (!entry.endsWith(".kt")) continue;
      copyFileSync(join(kotlinSourceDir, entry), join(kotlinPackageDir, entry));
      console.log(`    -> ${join(kotlinPackageDir, entry)}`);
    }
  }

  // gen/android is untracked and regenerable, so the attributes this build
  // depends on cannot be trusted to survive `tauri android init` or a deleted
  // gen/. Re-apply them on every build instead of assuming they are still there.
  const manifest = join(genAndroid, "app", "src", "main", "AndroidManifest.xml");
  if (!existsSync(manifest)) {
    fail(`${manifest} is missing, run npx tauri android init first`);
  }
  const guarded = ensureApplicationAttributes(readFileSync(manifest, "utf8"));
  if (guarded.repaired) {
    console.warn(`android-build: warning: ${manifest} was missing a required <application> attribute`);
    console.warn('android-build: warning: re-applied allowBackup="false", fullBackupContent="false", hardwareAccelerated="true"');
    console.warn("android-build: warning: accounts.json holds Moodle tokens, so backup has to stay off");
    writeFileSync(manifest, guarded.xml, "utf8");
  }
  // Only this variant's rust task is in the graph; -x on any other one is a hard
  // Gradle failure, so the excluded name is derived from the flags, never listed.
  step(`Assembling the APK (gradlew assemble${gradleVariant})`);
  run("gradlew.bat", [`assemble${gradleVariant}`, "-x", `rustBuild${gradleVariant}`], genAndroid, env);

  const apk = discoverApk();

  // Debug builds keep the debug key Gradle already applies; only release needs
  // this, and only release must never ship unsigned. For release the unsigned
  // Gradle artifact is only the signing input: the file to install or copy to a
  // phone is the signed output.
  let artifact = apk;
  if (opts.release) {
    artifact = signRelease(apk);
    console.log(`input APK: ${apk}`);
  }

  // Printed last so the path the user needs is the final thing on screen.
  const apkMb = (statSync(artifact).size / 1024 / 1024).toFixed(1);
  console.log(`\nAPK: ${artifact} (${apkMb} MB)`);

  function adbRun(args, what) {
    if (!existsSync(adb)) {
      fail(`adb not found at ${adb}`);
    }
    const result = spawnSync(adb, args, { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      fail(`${what} failed (exit ${result.status}): adb ${args.join(" ")}`);
    }
  }

  if (opts.install) {
    step("Installing on the connected device (adb install -r)");
    adbRun(["install", "-r", artifact], "adb install");
  }

  if (opts.launch) {
    step(`Launching ${activity}`);
    // A running instance would keep showing the old build, so stop it first.
    adbRun(["shell", "am", "force-stop", appId], "am force-stop");
    adbRun(["shell", "am", "start", "-n", activity], "am start");
  }

  console.log("\nandroid-build: done");
}

// Running the file runs the build; importing it only reaches the pure function,
// so a harness can exercise ensureApplicationAttributes without building anything.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}