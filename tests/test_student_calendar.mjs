import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

const ROOT = new URL("..", import.meta.url).pathname;
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";

function monthDay(day) {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function stamp(date, hour, minute) {
  return new Date(`${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`).toISOString();
}

function entry(id, date, extra = {}) {
  return {
    id,
    studentId: "c1-s1",
    kind: extra.kind || "observation",
    record: extra.record || "assessment",
    expectationId: extra.expectationId || "c1-e1",
    expectationLabel: extra.expectationLabel || "A1.1",
    level: extra.level || "3",
    percent: extra.percent ?? 75,
    note: extra.note || "",
    photo: "",
    audio: "",
    createdAt: `${date}T15:00:00.000Z`,
    date,
    sessionId: "",
  };
}

function pass(id, date, hour, minutes) {
  const outAt = stamp(date, hour, 0);
  const inAt = new Date(Date.parse(outAt) + minutes * 60000).toISOString();
  return { id, studentId: "c1-s1", reason: "bathroom", date, outAt, inAt, estimate: "" };
}

const DAY_OVERLAP = monthDay(5);
const DAY_BEHAVIOUR = monthDay(6);
const DAY_SPLIT = monthDay(7);
const DAY_HALL = monthDay(8);
const DAY_SHORT = monthDay(9);
const DAY_LONG = monthDay(12);
const DAY_VERY_LONG = monthDay(13);
const DAY_SPLIT_HALL = monthDay(14);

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
    learningSkills: [{ id: "skl-1", label: "Responsibility", detail: "Responsibility" }],
    behaviourExpectations: [{ id: "beh-1", label: "Works independently", detail: "Works independently" }],
    entries: [
      entry("e-overlap-a", DAY_OVERLAP, { level: "3", percent: 75, note: "Clear explanation" }),
      entry("e-overlap-b", DAY_OVERLAP, { kind: "conversation", level: "4", percent: 90 }),
      entry("e-behaviour", DAY_BEHAVIOUR, { record: "behaviour", expectationId: "beh-1", expectationLabel: "Works independently", level: "2", percent: 65 }),
      entry("e-split-level", DAY_SPLIT, { level: "3", percent: 75 }),
      entry("e-split-behaviour", DAY_SPLIT, { record: "behaviour", expectationId: "beh-1", expectationLabel: "Works independently", level: "3", percent: 75 }),
      entry("e-skill", monthDay(15), { expectationId: "skl-1", expectationLabel: "Responsibility", level: "3", percent: 75 }),
      entry("e-split-hall", DAY_SPLIT_HALL, { level: "2", percent: 65 }),
      entry("e-split-hall-b", DAY_SPLIT_HALL, { record: "behaviour", expectationId: "beh-1", expectationLabel: "Works independently", level: "2", percent: 65 }),
    ],
    passes: [
      pass("p-overlap-a", DAY_OVERLAP, 9, 5),
      pass("p-overlap-b", DAY_OVERLAP, 11, 7),
      pass("p-hall-a", DAY_HALL, 10, 6),
      pass("p-hall-b", DAY_HALL, 13, 6),
      pass("p-short", DAY_SHORT, 10, 3),
      pass("p-long", DAY_LONG, 10, 20),
      pass("p-very-long", DAY_VERY_LONG, 10, 35),
      pass("p-split-hall", DAY_SPLIT_HALL, 14, 8),
    ],
    marks: {
      "c1-s1": {
        comment: "Keep using evidence.",
        checkpoints: [{ id: "cp-1", name: "Progress Report", date: monthDay(2), createdAt: `${monthDay(2)}T16:00:00.000Z`, average: 3, count: 1 }],
      },
    },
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

async function waitFor(check, label, timeoutMs = 10000) {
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

async function main() {
  const appPort = await freePort();
  const debugPort = await freePort();
  const profile = mkdtempSync(join(tmpdir(), "gather-student-calendar-"));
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
        localStorage.setItem("gather-visited-v1", "1");
      `,
    });
    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await session.send("Page.navigate", { url: `http://127.0.0.1:${appPort}/?app=1#/c/c1/s/c1-s1` });
    await waitFor(() => pageEval(`Boolean(document.querySelector(".student-page .day-calendar"))`), "student calendar");

    const layout = await pageEval(`(() => {
      const page = document.querySelector(".student-page");
      const blocks = [...page.children].map((node) => node.className + ":" + (node.querySelector("h2")?.textContent || node.className));
      const average = [...page.querySelectorAll("h2")].find((node) => node.textContent === "Current Average Level");
      const calendar = page.querySelector(".day-calendar-card");
      const headings = [...page.children].map((node) => node.querySelector("h2")?.textContent || "").filter(Boolean);
      const curriculum = [...page.querySelectorAll("h2")].find((node) => node.textContent === "Curriculum Expectations");
      const checkpoints = page.querySelector(".checkpoint-panel");
      return {
        firstAfterHead: page.children[1]?.querySelector("h2")?.textContent || "",
        averageBeforeCalendar: Boolean(average && calendar && (average.compareDocumentPosition(calendar) & Node.DOCUMENT_POSITION_FOLLOWING)),
        calendars: page.querySelectorAll(".day-calendar").length,
        monthControls: page.querySelectorAll(".cal-head").length,
        pair: Boolean(page.querySelector(".calendar-pair")),
        ids: ["since-snapshot", "level-readout", "percent-slider", "mark-comment", "checkpoint-name"].every((id) => document.getElementById(id)),
        headings,
        checkpointsAfterCalendar: Boolean(calendar && checkpoints && (calendar.compareDocumentPosition(checkpoints) & Node.DOCUMENT_POSITION_FOLLOWING)),
        checkpointsBeforeCurriculum: Boolean(checkpoints && curriculum && (checkpoints.compareDocumentPosition(curriculum) & Node.DOCUMENT_POSITION_FOLLOWING)),
        blocks,
      };
    })()`);
    assert.equal(layout.firstAfterHead, "Current Average Level", "average panel should sit directly under the student head");
    assert.equal(layout.averageBeforeCalendar, true, "average panel should be above the calendar");
    assert.equal(layout.calendars, 1, "student page should show one calendar");
    assert.equal(layout.monthControls, 1, "combined calendar should have one month control");
    assert.equal(layout.pair, false, "calendar-pair layout should be gone");
    assert.equal(layout.ids, true, "average and checkpoint ids should stay in place");
    assert.equal(layout.checkpointsAfterCalendar, true, "checkpoints should sit directly below the calendar");
    assert.equal(layout.checkpointsBeforeCurriculum, true, "checkpoints should sit above Curriculum Expectations");
    assert.deepEqual(
      layout.headings.filter((text) => ["Current Average Level", "Checkpoints", "Curriculum Expectations", "Learning Skill Expectations", "Behaviour", "Out of Class"].includes(text)),
      ["Current Average Level", "Checkpoints", "Curriculum Expectations", "Learning Skill Expectations", "Behaviour", "Out of Class"],
    );

    await pageEval(`(() => {
      const select = document.getElementById("checkpoint-name");
      select.value = "custom";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    await waitFor(() => pageEval(`Boolean(document.getElementById("checkpoint-custom"))`), "custom checkpoint name");
    await pageEval(`(() => {
      const input = document.getElementById("checkpoint-custom");
      input.focus();
      input.value = "Lab snapshot";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('[data-action="save-checkpoint"]').click();
    })()`);
    const savedCheckpoint = await waitFor(() => pageEval(`(() => {
      const item = [...document.querySelectorAll(".checkpoint-list strong")].find((node) => node.textContent === "Lab snapshot");
      return item ? { name: item.textContent, customGone: !document.getElementById("checkpoint-custom") } : null;
    })()`), "saved custom checkpoint");
    assert.equal(savedCheckpoint.name, "Lab snapshot");
    await pageEval(`document.querySelector('[data-action="delete-checkpoint"]').click()`);
    await waitFor(() => pageEval(`document.getElementById("modal")?.open && document.querySelector('#modal button[value="ok"]')`), "delete checkpoint confirm");
    await pageEval(`document.querySelector('#modal button[value="ok"]').click()`);
    await waitFor(() => pageEval(`![...document.querySelectorAll(".checkpoint-list strong")].some((node) => node.textContent === "Lab snapshot")`), "deleted custom checkpoint");

    const days = await pageEval(`
      const byDate = (date) => document.querySelector('.cal-day[data-date="' + date + '"]');
      const overlap = byDate(${JSON.stringify(DAY_OVERLAP)});
      const behaviour = byDate(${JSON.stringify(DAY_BEHAVIOUR)});
      const split = byDate(${JSON.stringify(DAY_SPLIT)});
      const hall = byDate(${JSON.stringify(DAY_HALL)});
      const shortOut = byDate(${JSON.stringify(DAY_SHORT)});
      const longOut = byDate(${JSON.stringify(DAY_LONG)});
      const veryLong = byDate(${JSON.stringify(DAY_VERY_LONG)});
      const splitHall = byDate(${JSON.stringify(DAY_SPLIT_HALL)});
      const tag = (node) => node?.querySelector(".cal-out-tag");
      ({
        overlapTag: tag(overlap)?.textContent || "",
        overlapBg: overlap?.getAttribute("style") || "",
        overlapLabel: overlap?.getAttribute("aria-label") || "",
        behaviourClass: behaviour?.className || "",
        splitClass: split?.className || "",
        hallTag: hall?.tagName + ":" + (tag(hall)?.textContent || ""),
        hallStyle: hall?.getAttribute("style") || "",
        hallLabel: hall?.getAttribute("aria-label") || "",
        shortColour: tag(shortOut)?.getAttribute("style") || "",
        overlapColour: tag(overlap)?.getAttribute("style") || "",
        longColour: tag(longOut)?.getAttribute("style") || "",
        veryLongColour: tag(veryLong)?.getAttribute("style") || "",
        splitHallClass: splitHall?.className || "",
        splitHallTag: tag(splitHall)?.textContent || "",
      });
    `);
    assert.equal(days.overlapTag, "2");
    assert.match(days.overlapBg, /background:/);
    assert.match(days.overlapLabel, /average level 3\.5 from 2 entries/);
    assert.match(days.overlapLabel, /out of class 2 times/);
    assert.match(days.behaviourClass, /is-behaviour/);
    assert.match(days.splitClass, /is-split/);
    assert.equal(days.hallTag, "BUTTON:2");
    assert.equal(days.hallStyle, "", "hall-only days keep the default cell colour");
    assert.match(days.hallLabel, /out of class 2 times/);
    assert.match(days.shortColour, /#bbf7d0/);
    assert.match(days.overlapColour, /#facc15/);
    assert.match(days.longColour, /#fb923c/);
    assert.match(days.veryLongColour, /#b91c1c/);
    assert.match(days.splitHallClass, /is-split/);
    assert.equal(days.splitHallTag, "1");

    await pageEval(`document.querySelector('.cal-day[data-date="${DAY_OVERLAP}"]').click()`);
    const combined = await waitFor(() => pageEval(`(() => {
      const modal = document.getElementById("modal");
      if (!modal?.open) return null;
      return {
        entries: modal.querySelectorAll(".day-entry:not(.hall-day-pass)").length,
        passes: modal.querySelectorAll(".hall-day-pass").length,
        headings: [...modal.querySelectorAll("h3")].map((node) => node.textContent),
      };
    })()`), "combined day view");
    assert.equal(combined.entries, 2);
    assert.equal(combined.passes, 2);
    assert.deepEqual(combined.headings, ["Evidence for this day", "Out of Class"]);

    await pageEval(`document.querySelector('#modal button[value="close"]').click()`);
    await waitFor(() => pageEval(`!document.getElementById("modal")?.open`), "close combined view");

    await pageEval(`document.querySelector('.cal-day[data-date="${DAY_HALL}"]').click()`);
    const hallOnly = await waitFor(() => pageEval(`(() => {
      const modal = document.getElementById("modal");
      if (!modal?.open) return null;
      return {
        entries: modal.querySelectorAll(".day-entry:not(.hall-day-pass)").length,
        passes: modal.querySelectorAll(".hall-day-pass").length,
        headings: modal.querySelectorAll("h3").length,
      };
    })()`), "hall-only day view");
    assert.equal(hallOnly.entries, 0);
    assert.equal(hallOnly.passes, 2);
    assert.equal(hallOnly.headings, 0);

    await pageEval(`document.querySelector('#modal button[value="close"]').click()`);
    await waitFor(() => pageEval(`!document.getElementById("modal")?.open`), "close hall-only view");

    await pageEval(`document.querySelector('.cal-day[data-date="${DAY_BEHAVIOUR}"]').click()`);
    const behaviourOnly = await waitFor(() => pageEval(`(() => {
      const modal = document.getElementById("modal");
      if (!modal?.open) return null;
      return {
        entries: modal.querySelectorAll(".day-entry:not(.hall-day-pass)").length,
        passes: modal.querySelectorAll(".hall-day-pass").length,
      };
    })()`), "behaviour day view");
    assert.equal(behaviourOnly.entries, 1);
    assert.equal(behaviourOnly.passes, 0);
    await pageEval(`document.querySelector('#modal button[value="close"]').click()`);
    await waitFor(() => pageEval(`!document.getElementById("modal")?.open`), "close behaviour view");

    const panel = await pageEval(`
      document.querySelector('[data-action="set-mark"][data-level="3"]').click();
      ({
        pressed: document.querySelector('[data-action="set-mark"][data-level="3"]')?.getAttribute("aria-pressed"),
        slider: document.getElementById("percent-slider")?.disabled === false,
        notes: document.getElementById("mark-comment")?.value || "",
      });
    `);
    const afterMark = await waitFor(() => pageEval(`
      document.querySelector('[data-action="set-mark"][data-level="3"]')?.getAttribute("aria-pressed") === "true"
        ? {
            pressed: "true",
            slider: document.getElementById("percent-slider")?.disabled === false,
            notes: document.getElementById("mark-comment")?.value || "",
            useAverage: Boolean(document.querySelector('[data-action="use-average"]')),
          }
        : null;
    `), "level button after panel move");
    assert.equal(afterMark.pressed, "true");
    assert.equal(afterMark.slider, true);
    assert.equal(afterMark.notes, "Keep using evidence.");
    assert.equal(afterMark.useAverage, true);
    void panel;

    await pageEval(`(() => {
      const slider = document.getElementById("percent-slider");
      slider.focus();
      slider.value = "78";
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const afterSlider = await waitFor(() => pageEval(`(() => {
      if (document.getElementById("percent-readout")?.textContent !== "78%") return null;
      return { value: document.getElementById("percent-slider")?.value || "", active: document.activeElement?.id || "" };
    })()`), "percent slider");
    assert.equal(afterSlider.value, "78");
    assert.equal(afterSlider.active, "percent-slider");

    await pageEval(`(() => {
      const notes = document.getElementById("mark-comment");
      notes.focus();
      notes.value = "Updated note";
      notes.dispatchEvent(new Event("change", { bubbles: true }));
    })()`);
    const savedNotes = await waitFor(() => pageEval(`(() => {
      const raw = JSON.parse(localStorage.getItem("participation-record-v1") || "{}");
      return raw.courses?.[0]?.marks?.["c1-s1"]?.comment === "Updated note" ? raw : null;
    })()`), "notes autosave");
    assert.equal(savedNotes.version, 3);
    assert.equal(savedNotes.courses[0].entries.length, STATE.courses[0].entries.length);
    assert.equal(savedNotes.courses[0].passes.length, STATE.courses[0].passes.length);
    assert.equal(savedNotes.courses[0].entries[0].level, "3");
    assert.equal(typeof savedNotes.courses[0].passes[0].outAt, "string");

    await pageEval(`
      window.print = () => {};
      document.querySelector('[data-action="export-student-pdf"]').click();
    `);
    const report = await waitFor(() => pageEval(`(() => {
      const frame = document.getElementById("print-frame");
      const text = frame?.contentDocument?.body?.innerText || "";
      return text.includes("Ava Chen") ? text : null;
    })()`), "student PDF report");
    assert.match(report, /Ava Chen/);
    assert.match(report, /Average level|No curriculum/);

    await session.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    const phone = await pageEval(`(() => {
      const calendar = document.querySelector(".day-calendar");
      const tag = document.querySelector('.cal-day[data-date="${DAY_OVERLAP}"] .cal-out-tag');
      const box = tag.getBoundingClientRect();
      const cell = tag.parentElement.getBoundingClientRect();
      return {
        calendarWidth: calendar.getBoundingClientRect().width,
        tagFits: box.width > 0 && box.height > 0 && box.right <= cell.right + 1 && box.top >= cell.top - 1,
        pageWidth: document.documentElement.scrollWidth,
      };
    })()`);
    assert.ok(phone.calendarWidth <= 390, "calendar should fit a 390 px phone");
    assert.equal(phone.tagFits, true, "corner tag should stay inside the day cell on a phone");
    assert.ok(phone.pageWidth <= 390, "student page should not overflow a 390 px phone");

    await pageEval(`localStorage.setItem("class-record-language", "fr")`);
    await session.send("Page.reload", { ignoreCache: true });
    const french = await waitFor(() => pageEval(`(() => {
      const heading = [...document.querySelectorAll("h2")].find((node) => node.textContent === "Niveau moyen actuel");
      const note = document.querySelector(".day-calendar-card .sub")?.textContent || "";
      return heading && note.includes("pastille") ? { heading: heading.textContent, note } : null;
    })()`), "French student page");
    assert.equal(french.heading, "Niveau moyen actuel");
    assert.match(french.note, /pastille/);

    cdp.close();
    console.log("student calendar and panel order ok");
  } finally {
    cleanup();
  }
}

await main();
