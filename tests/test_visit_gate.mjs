import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import vm from "node:vm";

const ROOT = new URL("..", import.meta.url).pathname;
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const GATE = readFileSync(join(ROOT, "js/visit-gate.js"), "utf8");
const INDEX = readFileSync(join(ROOT, "index.html"), "utf8");
const FEATURES = readFileSync(join(ROOT, "features.html"), "utf8");
const FRENCH = readFileSync(join(ROOT, "fonctionnalites.html"), "utf8");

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

function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed).map(([key, value]) => [key, String(value)]));
  return {
    get length() { return map.size; },
    key(index) { return [...map.keys()][index] ?? null; },
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(String(key), String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

function throwingStorage() {
  return {
    get length() { throw new Error("blocked"); },
    key() { throw new Error("blocked"); },
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
    removeItem() { throw new Error("blocked"); },
  };
}

function loadGate() {
  const sandbox = { URLSearchParams, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(GATE, sandbox);
  return sandbox.GatherVisit;
}

function decide(visit, extra = {}) {
  return visit.decide({
    pathname: "/",
    search: "",
    hash: "",
    localStorage: extra.localStorage || memoryStorage(),
    sessionStorage: extra.sessionStorage || memoryStorage(),
    navigator: extra.navigator || { userAgent: "Mozilla/5.0", language: "en-CA", languages: ["en-CA"] },
    matchMedia: extra.matchMedia || (() => ({ matches: false })),
    ...extra,
  });
}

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

async function openPage(cdp, { url, seed, userAgent, standalone, breakStorage, lang, sessionSeed, browserLang }) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const session = {
    send(method, params = {}) {
      return cdp.send(method, params, sessionId);
    },
  };
  cdp.onEvent = () => {};
  await session.send("Page.enable");
  await session.send("Runtime.enable");
  if (userAgent) {
    await session.send("Network.enable");
    await session.send("Network.setUserAgentOverride", { userAgent });
  }
  const setup = [];
  if (seed) {
    for (const [key, value] of Object.entries(seed)) {
      setup.push(`localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(typeof value === "string" ? value : JSON.stringify(value))});`);
    }
  }
  if (sessionSeed) {
    for (const [key, value] of Object.entries(sessionSeed)) {
      setup.push(`sessionStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)});`);
    }
  }
  if (lang) setup.push(`localStorage.setItem("class-record-language", ${JSON.stringify(lang)});`);
  if (browserLang) {
    setup.push(`Object.defineProperty(navigator, "language", { configurable: true, get: () => ${JSON.stringify(browserLang)} });`);
    setup.push(`Object.defineProperty(navigator, "languages", { configurable: true, get: () => [${JSON.stringify(browserLang)}] });`);
  }
  if (standalone) {
    setup.push(`
      navigator.standalone = true;
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query) => query.includes("display-mode") ? { matches: true, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} } : original(query);
    `);
  }
  if (breakStorage) {
    setup.push(`
      const blocked = () => { throw new Error("blocked"); };
      Object.defineProperty(window, "localStorage", { configurable: true, get() { return { getItem: blocked, setItem: blocked, removeItem: blocked, key: blocked, get length() { return blocked(); } }; } });
    `);
  }
  const origin = new URL(url).origin;
  await session.send("Page.navigate", { url: `${origin}/robots.txt` });
  await waitFor(async () => {
    try {
      return await evaluate(session, "document.readyState === 'complete'");
    } catch {
      return false;
    }
  }, "origin bootstrap");
  await evaluate(session, "localStorage.clear(); sessionStorage.clear();");
  if (setup.length) {
    await session.send("Page.addScriptToEvaluateOnNewDocument", { source: setup.join("\n") });
  }
  await session.send("Page.navigate", { url });
  await waitFor(async () => {
    try {
      return await evaluate(session, "document.readyState === 'complete'");
    } catch {
      return false;
    }
  }, `load ${url}`);
  return { session, targetId };
}

async function pageInfo(session) {
  return evaluate(session, `({
    path: location.pathname,
    search: location.search,
    title: document.title,
    hasShell: Boolean(document.querySelector(".shell")),
    hasFeatures: Boolean(document.querySelector(".hero")),
    flag: (() => { try { return localStorage.getItem("gather-visited-v1"); } catch { return "blocked"; } })(),
  })`);
}

function runUnitTests() {
  const visit = loadGate();
  assert.equal(INDEX.includes('content="index, follow"'), true);
  assert.equal(INDEX.includes("noindex"), false);
  assert.match(FEATURES, /href="\/\?app=1"/);
  assert.match(FRENCH, /href="\/\?app=1"/);
  assert.match(FEATURES, /visit-mark\.js/);
  assert.match(FRENCH, /visit-mark\.js/);

  const fresh = decide(visit);
  assert.equal(fresh.redirect, true, "new visitor should be redirected");
  assert.equal(fresh.target, "/features");

  const french = decide(visit, { navigator: { userAgent: "Mozilla/5.0", language: "fr-CA", languages: ["fr-CA", "en-CA"] } });
  assert.equal(french.redirect, true);
  assert.equal(french.target, "/fonctionnalites");

  const withClass = decide(visit, { localStorage: memoryStorage({ "participation-record-v1": JSON.stringify(STATE) }) });
  assert.equal(withClass.redirect, false);
  assert.equal(withClass.reason, "data");

  const emptyClasses = decide(visit, { localStorage: memoryStorage({ "participation-record-v1": JSON.stringify({ courses: [] }) }) });
  assert.equal(emptyClasses.redirect, true, "empty class record with no other keys can still be a new visitor");

  const otherKey = decide(visit, { localStorage: memoryStorage({ "class-record-guide-hidden": "1" }) });
  assert.equal(otherKey.redirect, false);

  const licence = decide(visit, { localStorage: memoryStorage({ "gather-licence-v1": JSON.stringify({ key: "GTHR1.demo.sig" }) }) });
  assert.equal(licence.redirect, false);
  assert.equal(licence.reason, "licence");

  const flagged = decide(visit, { localStorage: memoryStorage({ "gather-visited-v1": "1" }) });
  assert.equal(flagged.redirect, false);
  assert.equal(flagged.reason, "flag");

  const standalone = decide(visit, { matchMedia: (query) => ({ matches: String(query).includes("standalone") }) });
  assert.equal(standalone.redirect, false);
  assert.equal(standalone.reason, "standalone");

  const bot = decide(visit, { navigator: { userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", language: "en-CA" } });
  assert.equal(bot.redirect, false);
  assert.equal(bot.reason, "bot");

  const opt = memoryStorage();
  const appParam = decide(visit, { search: "?app=1", localStorage: opt });
  assert.equal(appParam.redirect, false);
  assert.equal(opt.getItem("gather-visited-v1"), "1");

  for (const search of ["?checkout=success&session_id=cs_test", "?checkout=cancel", "?portal=1", "?licence=GTHR1.demo.sig"]) {
    const store = memoryStorage();
    const result = decide(visit, { search, localStorage: store });
    assert.equal(result.redirect, false, search);
    assert.equal(store.getItem("gather-visited-v1"), "1", search);
  }

  const oauth = memoryStorage();
  const oauthResult = decide(visit, {
    localStorage: oauth,
    sessionStorage: memoryStorage({ "class-record-google-pending": "signin" }),
  });
  assert.equal(oauthResult.redirect, false);
  assert.equal(oauth.getItem("gather-visited-v1"), "1");

  const broken = decide(visit, { localStorage: throwingStorage() });
  assert.equal(broken.redirect, false);
  assert.equal(broken.reason, "storage-unavailable");
}

async function runBrowserTests() {
  const appPort = await freePort();
  const debugPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "gather-visit-gate-"));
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
        const response = await fetch(`http://127.0.0.1:${appPort}/js/visit-gate.js?v=1`);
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
    const origin = `http://127.0.0.1:${appPort}`;

    const fresh = await openPage(cdp, { url: `${origin}/` });
    const freshInfo = await pageInfo(fresh.session);
    assert.equal(freshInfo.path, "/features", "new visitor should land on the features page");
    assert.equal(freshInfo.flag, null);

    const french = await openPage(cdp, { url: `${origin}/index.html`, browserLang: "fr-CA" });
    const frenchInfo = await pageInfo(french.session);
    assert.equal(frenchInfo.path, "/fonctionnalites", "French browser language should land on the French features page");

    const withClass = await openPage(cdp, {
      url: `${origin}/`,
      seed: { "participation-record-v1": STATE, "class-record-guide-hidden": "1" },
    });
    await waitFor(async () => (await pageInfo(withClass.session)).hasShell, "existing class app shell");
    const classInfo = await pageInfo(withClass.session);
    assert.equal(classInfo.path, "/");
    assert.equal(classInfo.hasShell, true);

    const licensed = await openPage(cdp, {
      url: `${origin}/`,
      seed: { "gather-licence-v1": { key: "GTHR1.demo.sig" } },
    });
    const licenceInfo = await pageInfo(licensed.session);
    assert.equal(licenceInfo.path, "/");
    assert.equal(licenceInfo.hasFeatures, false);

    const flagged = await openPage(cdp, {
      url: `${origin}/`,
      seed: { "gather-visited-v1": "1" },
    });
    await waitFor(async () => (await pageInfo(flagged.session)).hasShell, "flagged visitor app shell");
    assert.equal((await pageInfo(flagged.session)).path, "/");

    const standalone = await openPage(cdp, { url: `${origin}/`, standalone: true });
    await waitFor(async () => (await pageInfo(standalone.session)).hasShell, "standalone app shell");
    assert.equal((await pageInfo(standalone.session)).path, "/");

    const bot = await openPage(cdp, {
      url: `${origin}/`,
      userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    });
    const botInfo = await pageInfo(bot.session);
    assert.equal(botInfo.path, "/");
    assert.match(botInfo.title, /Gather/);

    const opted = await openPage(cdp, { url: `${origin}/?app=1` });
    await waitFor(async () => (await pageInfo(opted.session)).hasShell, "app=1 shell");
    const optedInfo = await pageInfo(opted.session);
    assert.equal(optedInfo.path, "/");
    assert.equal(optedInfo.flag, "1");

    const checkout = await openPage(cdp, { url: `${origin}/?checkout=cancel` });
    await waitFor(async () => (await pageInfo(checkout.session)).hasShell, "checkout return shell");
    assert.equal((await pageInfo(checkout.session)).flag, "1");

    const oauth = await openPage(cdp, {
      url: `${origin}/`,
      sessionSeed: { "class-record-google-pending": "signin" },
    });
    await waitFor(async () => (await pageInfo(oauth.session)).hasShell, "oauth return shell");
    assert.equal((await pageInfo(oauth.session)).flag, "1");

    const broken = await openPage(cdp, { url: `${origin}/`, breakStorage: true });
    const brokenInfo = await pageInfo(broken.session);
    assert.equal(brokenInfo.path, "/");
    assert.equal(brokenInfo.hasFeatures, false);

    const start = await openPage(cdp, { url: `${origin}/features` });
    await evaluate(start.session, `document.querySelector('a.btn-primary[href="/?app=1"]').click()`);
    await waitFor(async () => {
      const info = await pageInfo(start.session);
      return info.path === "/" && info.hasShell;
    }, "Start free opens the app");
    const startInfo = await pageInfo(start.session);
    assert.equal(startInfo.flag, "1");
    await start.session.send("Page.navigate", { url: `${origin}/` });
    await waitFor(async () => (await pageInfo(start.session)).hasShell, "reload stays in the app");
    assert.equal((await pageInfo(start.session)).path, "/");

    cdp.close();
  } finally {
    cleanup();
  }
}

runUnitTests();
await runBrowserTests();
console.log("visit gate paths ok");
