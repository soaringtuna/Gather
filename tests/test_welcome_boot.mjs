import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

const ROOT = new URL("..", import.meta.url).pathname;
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const INDEX = readFileSync(join(ROOT, "index.html"), "utf8");
const STALE_CSV = `export function classCsvName() { return ""; }
export function classFolderName() { return ""; }
export function classDriveZipName() { return ""; }
export function courseToCsv() { return ""; }
export function stateToCsv() { return ""; }
export function parseCsv() { return []; }
export function stateFromCsv() { return { courses: [] }; }
export function coursesOnlyInFolder() { return []; }
export function mergeCourses(localCourses) { return localCourses || []; }
`;

const STATE = {
  version: 3,
  ready: true,
  lastCourseId: "c1",
  backupEmail: "",
  courses: [{
    id: "c1",
    name: "Canadian History since World War I",
    code: "CHC2D",
    grade: 10,
    period: "1",
    students: [{ id: "c1-s1", firstName: "Ava", lastName: "Chen", seat: 0 }],
    expectations: [{ id: "c1-e1", label: "A1.1", detail: "A1.1" }],
    entries: [],
  }],
};

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on("error", reject);
  });
}

async function waitFor(check, label, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

class Cdp {
  constructor(url) {
    this.url = url;
    this.nextId = 0;
    this.pending = new Map();
    this.onEvent = null;
  }

  async connect() {
    this.ws = new WebSocket(this.url);
    this.ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else if (this.onEvent) {
        this.onEvent(message);
      }
    });
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    this.ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  close() {
    this.ws.close();
  }
}

async function evaluate(session, expression) {
  const result = await session.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "Evaluation failed");
  }
  return result.result?.value;
}

function importVersions() {
  const files = readdirSync(join(ROOT, "js")).filter((name) => name.endsWith(".js"));
  const versions = new Map();
  const missing = [];
  for (const file of files) {
    const source = readFileSync(join(ROOT, "js", file), "utf8");
    for (const match of source.matchAll(/from\s+["'](\.\/[^"']+)["']|import\(\s*["'](\.\/[^"']+)["']\s*\)/g)) {
      const spec = match[1] || match[2];
      const url = new URL(spec, "https://gather.local/js/");
      if (!url.searchParams.get("v")) missing.push(`${file} -> ${spec}`);
      const key = url.pathname.split("/").pop();
      const version = url.searchParams.get("v");
      if (!versions.has(key)) versions.set(key, new Set());
      versions.get(key).add(version);
    }
  }
  return { missing, versions };
}

async function openPage(cdp, { url, width, height, mobile, seed, lang, hideGuide, staleCsv }) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const session = {
    send(method, params = {}) {
      return cdp.send(method, params, sessionId);
    },
  };
  const exceptions = [];
  const requested = [];
  cdp.onEvent = async (message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === "Runtime.exceptionThrown") {
      exceptions.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
    }
    if (message.method === "Fetch.requestPaused") {
      const requestUrl = message.params.request.url;
      requested.push(requestUrl);
      const parsed = new URL(requestUrl);
      if (staleCsv && parsed.pathname === "/js/csv.js" && !parsed.search) {
        await session.send("Fetch.fulfillRequest", {
          requestId: message.params.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: "Content-Type", value: "text/javascript; charset=utf-8" },
            { name: "Cache-Control", value: "public, max-age=86400" },
          ],
          body: Buffer.from(STALE_CSV).toString("base64"),
        });
        return;
      }
      await session.send("Fetch.continueRequest", { requestId: message.params.requestId });
    }
  };
  await session.send("Page.enable");
  await session.send("Runtime.enable");
  if (staleCsv) await session.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] });
  await session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      ${seed ? `localStorage.setItem("participation-record-v1", ${JSON.stringify(JSON.stringify(STATE))});` : ""}
      ${hideGuide ? `localStorage.setItem("class-record-guide-hidden", "1");` : ""}
      ${lang ? `localStorage.setItem("class-record-language", ${JSON.stringify(lang)});` : ""}
    `,
  });
  await session.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile: Boolean(mobile),
  });
  await session.send("Page.navigate", { url });
  await waitFor(async () => {
    try {
      return await evaluate(session, "document.readyState === 'complete'");
    } catch {
      return false;
    }
  }, `load ${url}`);
  return { session, exceptions, requested };
}

async function appState(session) {
  return evaluate(session, `({
    hash: location.hash,
    hasSeo: Boolean(document.querySelector(".seo-landing")),
    hasShell: Boolean(document.querySelector(".shell")),
    hasClassSwitch: Boolean(document.getElementById("class-switch")),
    modalOpen: Boolean(document.getElementById("modal")?.open),
    closeLabel: document.querySelector("[data-action='guide-close']")?.textContent || "",
    body: document.body.innerText.slice(0, 240),
  })`);
}

async function enterApp(session) {
  await waitFor(() => evaluate(session, `Boolean(document.querySelector(".shell") && document.getElementById("class-switch"))`), "app shell");
  const before = await appState(session);
  if (before.modalOpen) {
    await evaluate(session, `document.querySelector("[data-action='guide-close']")?.click()`);
    await waitFor(() => evaluate(session, `!document.getElementById("modal")?.open`), "tutorial close");
  }
  return appState(session);
}

async function main() {
  assert.match(INDEX, /seo-landing/, "crawler landing copy should stay in the HTML");
  assert.match(INDEX, /Classroom observation and assessment for Ontario secondary teachers/);
  assert.match(INDEX, /Open Gather/);
  assert.match(INDEX, /Ouvrir Gather/);
  assert.match(INDEX, /visit-gate\.js/);
  assert.match(INDEX, /name="robots" content="index, follow"/);
  assert.match(INDEX, /One class is free with all features unlocked/);
  assert.doesNotMatch(INDEX, /with every feature/);

  const { missing, versions } = importVersions();
  assert.deepEqual(missing, [], `browser modules must cache-bust every import: ${missing.join(", ")}`);
  for (const [file, set] of versions) {
    assert.equal(set.size, 1, `${file} is imported with mixed versions: ${[...set].join(", ")}`);
  }

  const appPort = await freePort();
  const debugPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "gather-welcome-boot-"));
  const server = spawn("python3", ["serve.py"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(appPort) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const chrome = spawn(CHROME, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  const cleanup = () => {
    chrome.kill("SIGKILL");
    server.kill("SIGKILL");
    rmSync(profile, { recursive: true, force: true });
  };

  try {
    await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${appPort}/js/version.js`);
        return response.ok;
      } catch {
        return false;
      }
    }, "Gather server");

    const version = await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
        return response.ok ? response.json() : null;
      } catch {
        return null;
      }
    }, "Chrome debugger");

    const cdp = new Cdp(version.webSocketDebuggerUrl);
    await cdp.connect();
    const origin = `http://127.0.0.1:${appPort}/`;

    const fresh = await openPage(cdp, { url: `${origin}?app=1`, width: 1280, height: 800, mobile: false });
    const freshReady = await enterApp(fresh.session);
    assert.equal(freshReady.hasSeo, false, "fresh visitor should leave the landing once the app boots");
    assert.equal(freshReady.hasShell, true);
    assert.match(freshReady.hash, /setup/);
    assert.equal(fresh.exceptions.length, 0, fresh.exceptions.join("\n"));

    const returning = await openPage(cdp, { url: origin, width: 390, height: 844, mobile: true, seed: true });
    const returningReady = await enterApp(returning.session);
    assert.equal(returningReady.hasSeo, false, "returning teacher should enter the app");
    assert.match(returningReady.hash, /\/c\/c1\//);
    assert.equal(returning.exceptions.length, 0, returning.exceptions.join("\n"));

    const french = await openPage(cdp, { url: origin, width: 1280, height: 800, mobile: false, seed: true, lang: "fr", hideGuide: true });
    const frenchReady = await enterApp(french.session);
    assert.equal(frenchReady.hasShell, true);
    assert.match(frenchReady.hash, /\/c\/c1\//);
    const frenchLabel = await evaluate(french.session, `document.querySelector("[data-route='setup'], a[href='#/setup'], .tab, nav") ? document.body.innerText : document.body.innerText`);
    assert.match(frenchLabel, /CONFIG|COLLECTE|Classe|Period|Période|CHC2D/);

    const stale = await openPage(cdp, { url: origin, width: 1280, height: 800, mobile: false, seed: true, hideGuide: true, staleCsv: true });
    const staleReady = await enterApp(stale.session);
    assert.equal(staleReady.hasSeo, false, "stale unversioned csv.js must not trap the teacher on the landing page");
    assert.equal(staleReady.hasShell, true);
    assert.match(staleReady.hash, /\/c\/c1\//);
    assert.equal(stale.requested.some((url) => /\/js\/csv\.js$/.test(url)), false, "app should not load unversioned csv.js");
    assert.equal(stale.exceptions.length, 0, stale.exceptions.join("\n"));

    cdp.close();
    console.log("welcome boot paths ok");
  } finally {
    cleanup();
  }
}

await main();
