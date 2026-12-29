import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

const ROOT = new URL("..", import.meta.url).pathname;
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";

function course(id, name, code, period) {
  return {
    id,
    name,
    code,
    grade: 10,
    period,
    students: [{ id: `${id}-s1`, firstName: "Ava", lastName: "Chen", seat: 0 }],
    expectations: [{ id: `${id}-e1`, label: "A1.1", detail: "A1.1" }],
    entries: [],
  };
}

const STATE = {
  version: 3,
  ready: true,
  lastCourseId: "c1",
  backupEmail: "",
  courses: [
    course("c1", "Canadian History since World War I", "CHC2D", "1"),
    course("c2", "Principles of Mathematics", "MPM2D", "2"),
    course("c3", "Exploring Technologies", "TIJ1O", "3"),
  ],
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

async function waitFor(check, label, timeoutMs = 8000) {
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
      }
    });
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  close() {
    this.ws.close();
  }
}

async function evaluate(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "Evaluation failed");
  }
  return result.result?.value;
}

async function main() {
  const appPort = await freePort();
  const debugPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "gather-class-switch-"));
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
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const session = {
      send(method, params = {}) {
        const id = ++cdp.nextId;
        cdp.ws.send(JSON.stringify({ id, method, params, sessionId }));
        return new Promise((resolve, reject) => cdp.pending.set(id, { resolve, reject }));
      },
    };
    const pageEval = (expression) => evaluate(session, expression);

    await session.send("Page.enable");
    await session.send("Runtime.enable");
    await session.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        localStorage.setItem("participation-record-v1", ${JSON.stringify(JSON.stringify(STATE))});
        localStorage.setItem("class-record-guide-hidden", "1");
      `,
    });
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await session.send("Page.navigate", { url: `http://127.0.0.1:${appPort}/` });
    await waitFor(() => pageEval(`Boolean(document.getElementById("class-switch"))`), "class switcher");

    const opened = await pageEval(`
      document.getElementById("class-switch").click();
      document.getElementById("class-switch").getAttribute("aria-expanded");
    `);
    assert.equal(opened, "true", "class menu should open");

    // Safari and iOS blur the focused option with relatedTarget === null when the
    // next control is tapped, because those browsers do not focus buttons on tap.
    const afterBlur = await pageEval(`
      const focused = document.activeElement;
      focused.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: null }));
      ({
        expanded: document.getElementById("class-switch").getAttribute("aria-expanded"),
        hidden: document.getElementById("class-menu").hidden,
      });
    `);
    assert.equal(afterBlur.expanded, "true", "menu must stay open when focus leaves with no relatedTarget");
    assert.equal(afterBlur.hidden, false, "menu must stay visible so the tap can land on an option");

    await pageEval(`document.querySelector('#class-menu [data-course="c2"]').click()`);
    const switched = await waitFor(() => pageEval(`
      location.hash.includes("/c/c2/") ? {
        hash: location.hash,
        label: document.querySelector(".class-switch-label").textContent,
        locked: document.getElementById("class-switch").classList.contains("is-locked"),
        readOnly: document.querySelector(".class-switch-label").textContent.includes("(Read-only)"),
      } : null;
    `), "switch to locked class");
    assert.match(switched.hash, /\/c\/c2\//, "choosing a locked class should still switch to it");
    assert.match(switched.label, /MPM2D/);
    assert.equal(switched.locked, true);
    assert.equal(switched.readOnly, true);

    await pageEval(`
      document.getElementById("class-switch").click();
      document.querySelector('#class-menu [data-course="c1"]').click();
    `);
    const unlocked = await waitFor(() => pageEval(`
      location.hash.includes("/c/c1/") ? {
        hash: location.hash,
        label: document.querySelector(".class-switch-label").textContent,
        locked: document.getElementById("class-switch").classList.contains("is-locked"),
      } : null;
    `), "switch back to the editable class");
    assert.match(unlocked.hash, /\/c\/c1\//);
    assert.match(unlocked.label, /CHC2D/);
    assert.equal(unlocked.locked, false);

    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await pageEval(`document.getElementById("class-switch").click()`);
    const openedAgain = await pageEval(`document.getElementById("class-switch").getAttribute("aria-expanded")`);
    assert.equal(openedAgain, "true");
    await pageEval(`document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
    const closedOutside = await pageEval(`document.getElementById("class-switch").getAttribute("aria-expanded")`);
    assert.equal(closedOutside, "false", "clicking outside the switcher should close the menu");

    cdp.close();
    console.log("class switcher selection ok");
  } finally {
    cleanup();
  }
}

await main();
