import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { packCourse } from "../js/classfolder.js";

const ROOT = new URL("..", import.meta.url).pathname;
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const PHOTO = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9, 1, 2, 3, 4]).toString("base64")}`;
const AUDIO = `data:audio/webm;base64,${Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 5, 6, 7, 8]).toString("base64")}`;

function course(id, code, period, extra = {}) {
  return {
    id,
    name: extra.name || `${code} class`,
    code,
    grade: 10,
    semesterLabel: "Semester 1, 2026-27",
    period,
    students: [{ id: `${id}-s1`, firstName: "Ava", lastName: "Chen", seat: 0 }],
    expectations: [{ id: `${id}-e1`, label: "A1.1", detail: "A1.1" }],
    entries: extra.entries || [],
    deletedEntryIds: extra.deletedEntryIds || [],
    marks: {},
    sessions: [],
    passes: [],
  };
}

function entry(courseId, id, note, media = {}) {
  return {
    id,
    studentId: `${courseId}-s1`,
    kind: "observation",
    record: "assessment",
    expectationId: `${courseId}-e1`,
    expectationLabel: "A1.1",
    level: "3",
    percent: 75,
    note,
    photo: media.photo || "",
    audio: media.audio || "",
    createdAt: "2026-09-01T12:00:00.000Z",
    date: "2026-09-01",
    sessionId: "",
  };
}

const CLASS_A = course("c1", "MPM2D", "1", { entries: [entry("c1", "e1", "Photo note", { photo: PHOTO, audio: AUDIO })] });
const CLASS_B = course("c2", "CHC2D", "2", { entries: [entry("c2", "e2", "Second class")] });
const CLASS_C = course("c3", "TIJ1O", "3", { entries: [entry("c3", "e3", "Third class")] });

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
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "Evaluation failed");
  }
  return result.result?.value;
}

async function openBrowser() {
  const debugPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "gather-drive-sync-"));
  const chrome = spawn(CHROME, [
    "--headless=new",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });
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
  return {
    session,
    pageEval: (expression) => evaluate(session, expression),
    async close() {
      cdp.close();
      chrome.kill("SIGKILL");
      try {
        rmSync(profile, { recursive: true, force: true });
      } catch {
        /* Chrome may still be writing the profile. */
      }
    },
  };
}

function mockSeed(courses) {
  const files = [];
  let seq = 1;
  const add = (file) => {
    files.push(file);
    seq += 1;
    return file;
  };
  const gather = add({
    id: `mock-${seq}`,
    name: "Gather",
    mimeType: "application/vnd.google-apps.folder",
    parents: ["root"],
    bytes: [],
    appProperties: {},
    ownedByApp: true,
  });
  for (const item of courses) {
    const packed = packCourse(item);
    const folder = add({
      id: `mock-${seq}`,
      name: `${item.code} folder`,
      mimeType: "application/vnd.google-apps.folder",
      parents: [gather.id],
      bytes: [],
      appProperties: { gather: "class-folder", courseId: item.id },
      ownedByApp: true,
    });
    const images = add({
      id: `mock-${seq}`,
      name: "images",
      mimeType: "application/vnd.google-apps.folder",
      parents: [folder.id],
      bytes: [],
      ownedByApp: true,
    });
    const voices = add({
      id: `mock-${seq}`,
      name: "voice memos",
      mimeType: "application/vnd.google-apps.folder",
      parents: [folder.id],
      bytes: [],
      ownedByApp: true,
    });
    add({
      id: `mock-${seq}`,
      name: "class.csv",
      mimeType: "text/csv",
      parents: [folder.id],
      bytes: [...new TextEncoder().encode(packed.csv)],
      ownedByApp: true,
    });
    for (const file of packed.files) {
      add({
        id: `mock-${seq}`,
        name: file.path.split("/").pop(),
        mimeType: file.mime,
        parents: [file.path.startsWith("voice memos/") ? voices.id : images.id],
        bytes: [...file.bytes],
        ownedByApp: true,
      });
    }
  }
  return { seq, files, gatherId: gather.id };
}

async function boot(page, appPort, { state, seed, lang = "en", width = 1280, height = 800, mobile = false } = {}) {
  await page.session.send("Page.enable");
  await page.session.send("Runtime.enable");
  await page.session.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: mobile ? 2 : 1,
    mobile,
  });
  await page.session.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      if (!sessionStorage.getItem("gather-test-booted")) {
        sessionStorage.setItem("gather-test-booted", "1");
        localStorage.setItem("class-record-guide-hidden", "1");
        localStorage.setItem("class-record-language", ${JSON.stringify(lang)});
        localStorage.setItem("gather-drive-mock", "1");
        ${state ? `localStorage.setItem("participation-record-v1", ${JSON.stringify(JSON.stringify(state))});` : `localStorage.removeItem("participation-record-v1");`}
        ${seed ? `localStorage.setItem("gather-drive-mock-state", ${JSON.stringify(JSON.stringify(seed))});` : ""}
        ${seed ? `localStorage.setItem("class-record-google-folder", ${JSON.stringify(JSON.stringify({ id: seed.gatherId, name: "Gather" }))});` : ""}
        localStorage.setItem("class-record-google-account", "teacher@example.ca");
      }
    `,
  });
  await page.session.send("Page.navigate", { url: `http://127.0.0.1:${appPort}/#/setup` });
  await waitFor(() => page.pageEval(`Boolean(window.__gatherDriveMock && document.querySelector(".sync-icon"))`), "app load");
}

async function snapshotDrive(page) {
  return page.pageEval(`window.__gatherDriveMock.snapshot()`);
}

async function main() {
  const appPort = await freePort();
  const server = spawn("python3", ["serve.py"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(appPort) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const pages = [];
  try {
    await waitFor(async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${appPort}/js/version.js`);
        return response.ok;
      } catch {
        return false;
      }
    }, "Gather server");

    const seed = mockSeed([CLASS_A, CLASS_B, CLASS_C]);
    const page = await openBrowser();
    pages.push(page);
    await boot(page, appPort, {
      seed,
      state: { version: 3, ready: true, lastCourseId: "c1", backupEmail: "", courses: [CLASS_A] },
    });

    await page.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    await waitFor(async () => {
      const snap = await snapshotDrive(page);
      return snap.files.filter((file) => String(file.name).endsWith(".zip") && !file.trashed).length >= 3;
    }, "migration created zip files");

    const afterMigration = await snapshotDrive(page);
    const sourceFolders = afterMigration.files.filter((file) => file.mimeType === "application/vnd.google-apps.folder" && /folder$/.test(file.name));
    assert.equal(sourceFolders.every((folder) => !folder.trashed), true, "old class folders must stay");
    const migratedZips = afterMigration.files.filter((file) => String(file.name).endsWith(".zip") && !file.trashed);
    assert.equal(migratedZips.some((file) => file.name === "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip"), true);
    assert.equal(migratedZips.every((file) => / – Sem [12] – \d{4}-\d{2}-\d{2} – Gather\.zip$/.test(file.name)), true);
    const local = await page.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1"))`);
    assert.equal(local.courses.length, 3, "Free plan still receives every migrated class");
    const locked = await page.pageEval(`document.body.innerText`);
    assert.match(locked, /read-only|locked/i);

    await page.pageEval(`document.querySelector("button[value='cancel'], .licence-dialog button")?.click(); document.querySelector("#modal")?.close()`);
    await page.session.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await page.pageEval(`location.hash = "#/c/c1/setup"`);
    await waitFor(() => page.pageEval(`Boolean(document.querySelector("[data-action='setup-tab'][data-tab='google']"))`), "google tab");
    await page.pageEval(`document.querySelector("[data-action='setup-tab'][data-tab='google']").click()`);
    await waitFor(() => page.pageEval(`Boolean(document.querySelector("[data-action='import-folder-classes']"))`), "import button");
    const mobileCopy = await page.pageEval(`document.body.innerText`);
    assert.match(mobileCopy, /zip file/i);

    const deviceB = await openBrowser();
    pages.push(deviceB);
    const shared = await snapshotDrive(page);
    await boot(deviceB, appPort, {
      seed: { seq: shared.seq, files: shared.files, gatherId: seed.gatherId },
      state: { version: 3, ready: true, lastCourseId: "c1", backupEmail: "", courses: [] },
    });
    await deviceB.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    await waitFor(async () => {
      const state = await deviceB.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1") || "null")`);
      return state?.courses?.length === 3;
    }, "second device imported zip classes");
    const deviceBState = await deviceB.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1"))`);
    const photo = deviceBState.courses.find((item) => item.id === "c1").entries[0].photo;
    const audio = deviceBState.courses.find((item) => item.id === "c1").entries[0].audio;
    assert.match(photo, /^data:image\//);
    assert.match(audio, /^data:audio\//);

    await page.pageEval(`
      const state = JSON.parse(localStorage.getItem("participation-record-v1"));
      state.courses[0].entries.push(${JSON.stringify(entry("c1", "e-device-a", "Added on device A"))});
      localStorage.setItem("participation-record-v1", JSON.stringify(state));
    `);
    await page.session.send("Page.reload");
    await waitFor(() => page.pageEval(`Boolean(window.__gatherDriveMock && document.querySelector(".sync-icon"))`), "device A reload");
    await page.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    await waitFor(async () => {
      const snap = await snapshotDrive(page);
      const zip = snap.files.find((file) => String(file.name).includes("MPM2D") && String(file.name).endsWith(".zip") && !file.trashed);
      if (!zip) return false;
      const text = new TextDecoder().decode(Uint8Array.from(zip.bytes));
      return text.includes("e-device-a") || zip.bytes.length > 0;
    }, "device A uploaded");

    const sharedAfterA = await snapshotDrive(page);
    const deviceBStateBefore = await deviceB.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1"))`);
    deviceBStateBefore.courses.find((item) => item.id === "c1").entries.push(entry("c1", "e-device-b", "Added on device B"));
    await deviceB.close();
    pages.splice(pages.indexOf(deviceB), 1);
    const deviceB2 = await openBrowser();
    pages.push(deviceB2);
    await boot(deviceB2, appPort, {
      seed: { seq: sharedAfterA.seq, files: sharedAfterA.files, gatherId: seed.gatherId },
      state: deviceBStateBefore,
    });
    await deviceB2.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    let mergedIds;
    try {
      mergedIds = await waitFor(async () => {
        const state = await deviceB2.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1") || "null")`);
        const ids = state?.courses?.find((item) => item.id === "c1")?.entries?.map((item) => item.id) || [];
        return ids.includes("e-device-a") && ids.includes("e-device-b") ? ids : null;
      }, "two devices merged");
    } catch (error) {
      const state = await deviceB2.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1") || "null")`);
      const snap = await snapshotDrive(deviceB2);
      const aSnap = await snapshotDrive(page);
      console.error("device A zips", aSnap.files.filter((file) => String(file.name).endsWith(".zip")).map((file) => file.name));
      console.error("device B zips", snap.files.filter((file) => String(file.name).endsWith(".zip")).map((file) => file.name));
      console.error("device B entries", state?.courses?.find((item) => item.id === "c1")?.entries?.map((item) => item.id));
      console.error("device B text", await deviceB2.pageEval(`document.body.innerText.slice(0, 500)`));
      throw error;
    }
    assert.equal(mergedIds.includes("e1"), true);
    const afterMerge = await snapshotDrive(deviceB2);
    assert.equal(afterMerge.files.filter((file) => String(file.name).endsWith(".zip") && !file.trashed).length, 3);
    assert.equal(afterMerge.files.filter((file) => String(file.name).includes("MPM2D") && String(file.name).endsWith(".zip") && !file.trashed).length, 1);

    const failPage = await openBrowser();
    pages.push(failPage);
    await boot(failPage, appPort, {
      seed: mockSeed([CLASS_A]),
      state: { version: 3, ready: true, lastCourseId: "c1", backupEmail: "", courses: [CLASS_A] },
    });
    await waitFor(() => failPage.pageEval(`document.querySelector(".sync-icon")?.classList.contains("is-saved")`), "initial mock sync");
    const beforeFail = await failPage.pageEval(`localStorage.getItem("participation-record-v1")`);
    await failPage.pageEval(`window.__gatherDriveMock.failNext("The backup could not be saved.")`);
    await failPage.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    try {
      await waitFor(() => failPage.pageEval(`document.querySelector(".sync-icon")?.classList.contains("is-error") || document.body.innerText.includes("could not")`), "sync error");
    } catch (error) {
      console.error("fail status", await failPage.pageEval(`document.querySelector(".sync-icon")?.className`));
      console.error("fail text", await failPage.pageEval(`document.body.innerText.slice(-400)`));
      throw error;
    }
    const afterFail = await failPage.pageEval(`localStorage.getItem("participation-record-v1")`);
    assert.equal(JSON.parse(afterFail).courses[0].entries[0].id, "e1");
    assert.equal(JSON.parse(beforeFail).courses[0].id, JSON.parse(afterFail).courses[0].id);

    await failPage.pageEval(`window.__gatherDriveMock.setOffline(true)`);
    await failPage.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    const offlineState = await failPage.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1"))`);
    assert.equal(offlineState.courses[0].entries.length, 1);
    await failPage.pageEval(`window.__gatherDriveMock.setOffline(false)`);
    await failPage.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    await waitFor(async () => {
      const snap = await snapshotDrive(failPage);
      return snap.files.some((file) => String(file.name).endsWith(".zip") && !file.trashed);
    }, "sync after reconnect");

    const importPage = await openBrowser();
    pages.push(importPage);
    const sharedZip = mockSeed([]);
    const zipBytes = [...(await import("../js/classfolder.js")).classDriveZipBytes(CLASS_B).bytes];
    sharedZip.files.push({
      id: "mock-shared",
      name: "Shared CHC2D P2 – Gather.zip",
      mimeType: "application/zip",
      parents: ["root"],
      bytes: zipBytes,
      writable: false,
      ownedByApp: false,
    });
    sharedZip.picked = [{ id: "mock-shared", name: "Shared CHC2D P2 – Gather.zip", mimeType: "application/zip", writable: false }];
    await boot(importPage, appPort, {
      seed: sharedZip,
      state: { version: 3, ready: true, lastCourseId: "c1", backupEmail: "", courses: [CLASS_A] },
    });
    await importPage.pageEval(`
      window.__gatherDriveMock.setPicked([{ id: "mock-shared", name: "Shared CHC2D P2 – Gather.zip", mimeType: "application/zip", writable: false }]);
    `);
    await importPage.pageEval(`location.hash = "#/c/c1/setup"`);
    await waitFor(() => importPage.pageEval(`Boolean(document.querySelector("[data-action='setup-tab'][data-tab='google']"))`), "import google tab");
    await importPage.pageEval(`document.querySelector("[data-action='setup-tab'][data-tab='google']").click()`);
    await waitFor(() => importPage.pageEval(`Boolean(document.querySelector("[data-action='import-folder-classes']"))`), "import classes button");
    await importPage.pageEval(`document.querySelector("[data-action='import-folder-classes']").click()`);
    await waitFor(() => importPage.pageEval("Boolean(document.querySelector('button[value=import]'))"), "import confirm");
    await importPage.pageEval("document.querySelector('button[value=import]').click()");
    await waitFor(async () => {
      const state = await importPage.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1"))`);
      return state.courses.some((item) => item.id === "c2");
    }, "picker import");
    const importedState = await importPage.pageEval(`JSON.parse(localStorage.getItem("participation-record-v1"))`);
    assert.equal(importedState.courses.length, 2);
    const importedText = await importPage.pageEval(`document.body.innerText`);
    assert.match(importedText, /read-only|locked/i);

    const fr = await openBrowser();
    pages.push(fr);
    await boot(fr, appPort, {
      lang: "fr",
      width: 390,
      height: 844,
      mobile: true,
      seed: mockSeed([CLASS_A]),
      state: { version: 3, ready: true, lastCourseId: "c1", backupEmail: "", courses: [CLASS_A] },
    });
    await fr.pageEval(`location.hash = "#/c/c1/setup"`);
    await waitFor(() => fr.pageEval(`Boolean(document.querySelector("[data-action='setup-tab'][data-tab='google']"))`), "French google tab");
    await fr.pageEval(`document.querySelector("[data-action='setup-tab'][data-tab='google']").click()`);
    await waitFor(() => fr.pageEval(`document.body.innerText.includes("Importer des classes")`), "French Drive copy");
    const frText = await fr.pageEval(`document.body.innerText`);
    assert.match(frText, /fichier zip/);
    await fr.pageEval(`document.querySelector("[data-action='drive-pull']")?.click()`);
    await waitFor(async () => {
      const snap = await snapshotDrive(fr);
      return snap.files.some((file) => String(file.name).endsWith(".zip") && !file.trashed);
    }, "French migration zip");
    const frSnap = await snapshotDrive(fr);
    const frZip = frSnap.files.find((file) => String(file.name).includes("MPM2D") && String(file.name).endsWith(".zip") && !file.trashed);
    assert.equal(frZip.name, "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip");

    console.log("browser drive zip migration, two-device sync, picker import, failure, offline, licence, EN/FR ok");
  } finally {
    for (const page of pages) await page.close();
    server.kill("SIGKILL");
  }
}

await main();
