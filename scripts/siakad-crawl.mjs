// Captures SIAKAD (https://akademik.upnvj.ac.id) so Phase 5 can be built against
// real markup instead of guesses.
//
//   npm run siakad:crawl                        # launch, log in by hand, dump the default routes
//   npm run siakad:crawl -- --keep              # leave the browser open afterwards
//   npm run siakad:crawl -- --routes=/app/uts,/app/uas
//   npm run siakad:crawl -- --reuse             # keep the saved profile, skip a second login
//
// A dedicated Chrome profile keeps the SIAKAD session out of your daily browser.
// Nothing is uploaded; credentials are typed by you, in Chrome, never here.
//
// Output (app/scripts/siakad-dump/):
//   manifest.json          every captured response + request shape
//   html/<route>.html      rendered DOM after the page settled
//   net/<n>-<name>         raw HTML / JSON / JS responses, as served
//   skeleton/              written afterwards by siakad-redact.mjs
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "akademik.upnvj.ac.id";
const PORT = 9333;
const DEFAULT_ROUTES = ["/app", "/app/jadwal", "/app/kelas_kuliah", "/app/krs", "/app/transkrip"];
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
const SETTLE_MS = 3500;
const MAX_BODY = 8 * 1024 * 1024;

const here = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(here, "siakad-dump");
const PROFILE = join(tmpdir(), "leads-siakad-profile");
const KEEP = process.argv.includes("--keep");
/** `--reuse` keeps the Chrome profile, so a still-live session skips the login. */
const REUSE = process.argv.includes("--reuse");

/** `--routes=/app/uts,/app/uas` overrides the default set. */
function routesFromArgs() {
  const flag = process.argv.find((a) => a.startsWith("--routes="));
  if (!flag) return DEFAULT_ROUTES;
  const list = flag
    .slice("--routes=".length)
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => (r.startsWith("/") ? r : `/${r}`));
  return list.length ? list : DEFAULT_ROUTES;
}

const ROUTES = routesFromArgs();

const CHROME_CANDIDATES = [
  join(process.env.ProgramFiles ?? "", "Google/Chrome/Application/chrome.exe"),
  join(process.env["ProgramFiles(x86)"] ?? "", "Google/Chrome/Application/chrome.exe"),
  join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
];

function chromePath() {
  const found = CHROME_CANDIDATES.find((p) => p && existsSync(p));
  if (!found) throw new Error("Chrome not found; set LEADS_CHROME to chrome.exe");
  return process.env.LEADS_CHROME ?? found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimal CDP client: one request/response map plus event fan-out. */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Set();
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: ok, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else ok(msg.result);
        return;
      }
      if (msg.method) for (const h of this.handlers) h(msg);
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) {
    this.handlers.add(fn);
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    return r?.result?.value;
  }
}

async function pageTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const pages = list.filter((t) => t.type === "page");
      const page = pages.find((t) => t.url.includes(HOST)) ?? pages[0];
      if (page) return page;
    } catch {
      /* browser still starting */
    }
    await sleep(500);
  }
  throw new Error("Chrome did not expose a page target");
}

function slug(pathname, mime) {
  const base = pathname.replace(/^\/+|\/+$/g, "").replace(/[^a-z0-9._-]+/gi, "_") || "root";
  const ext = mime.includes("json") ? "json" : mime.includes("html") ? "html" : mime.includes("css") ? "css" : "js";
  return `${base}.${ext}`;
}

async function main() {
  // Keep skeleton/: it is the redacted, shareable output of a previous run.
  await rm(join(OUT, "html"), { recursive: true, force: true });
  await rm(join(OUT, "net"), { recursive: true, force: true });
  await rm(join(OUT, "manifest.json"), { force: true });
  await mkdir(join(OUT, "html"), { recursive: true });
  await mkdir(join(OUT, "net"), { recursive: true });
  // `--reuse` keeps the profile: the SIAKAD cookie lasts an hour, so a second
  // run can start already signed in instead of asking for a fresh login.
  if (!REUSE) await rm(PROFILE, { recursive: true, force: true });

  const child = spawn(
    chromePath(),
    [
      `--remote-debugging-port=${PORT}`,
      "--remote-allow-origins=*",
      `--user-data-dir=${PROFILE}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-sync",
      `https://${HOST}/`,
    ],
    { detached: false, stdio: "ignore" },
  );

  const target = await pageTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.addEventListener("open", ok, { once: true });
    ws.addEventListener("error", fail, { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send("Page.enable");
  await cdp.send("Network.enable");

  const requests = new Map(); // requestId -> { url, method, postData }
  const captured = []; // manifest rows
  let n = 0;

  cdp.on((msg) => {
    if (msg.method === "Network.requestWillBeSent") {
      const { requestId, request } = msg.params;
      requests.set(requestId, {
        url: request.url,
        method: request.method,
        postData: request.postData,
      });
      return;
    }
    if (msg.method === "Network.responseReceived") {
      const meta = requests.get(msg.params.requestId);
      if (meta) {
        meta.status = msg.params.response.status;
        meta.mime = (msg.params.response.mimeType ?? "").split(";")[0];
      }
      return;
    }
    if (msg.method !== "Network.loadingFinished") return;

    const meta = requests.get(msg.params.requestId);
    if (!meta || !meta.url.includes(HOST)) return;
    requests.delete(msg.params.requestId);

    const mime = meta.mime ?? "";
    if (!/json|html|javascript|css/.test(mime)) return;
    if (msg.params.encodedDataLength > MAX_BODY) return;

    cdp
      .send("Network.getResponseBody", { requestId: msg.params.requestId })
      .then(async (body) => {
        const raw = body.base64Encoded ? Buffer.from(body.body, "base64") : Buffer.from(body.body, "utf8");
        if (raw.length > MAX_BODY) return;
        const name = `${String(++n).padStart(3, "0")}-${slug(new URL(meta.url).pathname, mime)}`;
        await writeFile(join(OUT, "net", name), raw);
        captured.push({ ...meta, mime, bytes: raw.length, file: `net/${name}` });
      })
      .catch(() => {});
  });

  // The SPA shows /app only after Keycloak redirects back, so this is the real
  // "logged in" signal; the idle page never reaches it.
  console.log(`Log in to SIAKAD in the Chrome window (waiting up to ${LOGIN_TIMEOUT_MS / 60000} min)...`);
  const started = Date.now();
  let loggedIn = false;
  while (Date.now() - started < LOGIN_TIMEOUT_MS) {
    if (await cdp.eval(`location.pathname.startsWith("/app")`).catch(() => false)) {
      loggedIn = true;
      break;
    }
    await sleep(1000);
  }
  if (!loggedIn) {
    console.error("Timed out waiting for /app. Is the site up? Dump not written.");
    await cdp.send("Browser.close").catch(() => {});
    process.exitCode = 1;
    return;
  }

  for (const route of ROUTES) {
    console.log(`Capturing ${route} ...`);
    await cdp.send("Page.navigate", { url: `https://${HOST}${route}` });
    await sleep(SETTLE_MS);
    const html = await cdp.eval("document.documentElement.outerHTML").catch(() => "");
    const name = route.replace(/\//g, "_").replace(/^_/, "") || "app";
    await writeFile(join(OUT, "html", `${name}.html`), html ?? "");
    captured.push({ url: `https://${HOST}${route}`, mime: "text/html", bytes: (html ?? "").length, file: `html/${name}.html` });
  }

  await writeFile(
    join(OUT, "manifest.json"),
    JSON.stringify(
      {
        capturedAt: new Date().toISOString(),
        host: HOST,
        routes: ROUTES,
        responses: captured,
      },
      null,
      2,
    ),
  );

  console.log(`\nDone. ${captured.length} files in ${OUT}`);
  console.log("Review html/app.html first, then net/ for the JSON behind each route.");
  if (!KEEP) {
    await cdp.send("Browser.close").catch(() => {});
  } else {
    console.log("Chrome left open (--keep). Close it when finished.");
    child.unref();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});