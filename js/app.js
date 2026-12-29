import { classCsvName, classFolderName, coursesOnlyInFolder, mergeCourses, stateFromCsv } from "./csv.js?v=25";
import { courseMediaPaths, courseZipBytes, coursesFromZip, inflateCourseMedia, packCourse } from "./classfolder.js?v=1";
import { workbookFile } from "./excel.js?v=2";
import { beginDriveFolder, beginGoogleSignIn, canListDrive, confirmGoogleAccess, createGatherFolder, downloadDriveBytes, downloadDriveFile, ensureChildFolder, findGatherFolder, googleAccountEmail, hasKnownClassFiles, keepClassFile, listChildFiles, listChildFolders, listCsvFiles, listFolderChoices, pickClassCsvFiles, rememberGoogleAccount, renameDriveFile, restoreGoogleSession, signOutGoogle, storedGoogleToken, takeGoogleResult, takePickedFolder, trashClassCsv, trashDriveFile, uploadDriveBytes } from "./drive.js?v=39";
import { expectationsForCode, findOntarioCourse, searchOntarioCourses } from "./ontario.js?v=19";
import { emptyState, loadState, normalizeCourse, normalizeState, saveState } from "./store.js?v=22";
import {
  KINDS,
  LEVELS,
  buttonLabel,
  formatDate,
  initials,
  isBehaviourEntry,
  kindById,
  levelById,
  levelFromPercent,
  parsePercent,
  normalizeStudentPaste,
  parseStudentLine,
  studentName,
  studentSortKey,
  summarizeStudent,
  todayISO,
  uid,
} from "./model.js?v=63";
import { getLang, setLang, sourceText, t } from "./i18n.js?v=75";
import { APP_VERSION } from "./version.js?v=26";
import {
  activateLicence,
  canCreateClass,
  completeCheckout,
  courseIsReadOnly,
  clearLicence,
  deactivateLicenceDevice,
  ensureDevice,
  entitlementState,
  extraClassSlots,
  fetchLicenceConfig,
  formatLicenceDate,
  listLicenceDevices,
  lockedClassCount,
  openBillingPortal,
  plusActive,
  recoverLicence,
  refreshStoredLicence,
  startCheckout,
  storedLicence,
} from "./licence.js?v=6";

const appEl = document.querySelector("#app");
const toastEl = document.querySelector("#toast");
const modalEl = document.querySelector("#modal");
const importEl = document.querySelector("#import-file");

let db = emptyState();
let ui = {
  date: todayISO(),
  focus: {},
  behaviourFocus: {},
  skillFocus: {},
  expectKind: {},
  evidenceKind: {},
  classDraft: {},
  quickEntry: null,
  stick: { kind: "observation", expectationId: null, record: "assessment" },
  capture: null,
  search: "",
  calendarMonth: "",
  codeQuery: "",
  draftCode: "",
  studentLineIds: {},
  studentDraft: {},
  studentView: "tiles",
  sortFewest: false,
  setupOpen: {},
  setupTab: "course",
  entryMode: "single",
  hallReason: "bathroom",
  hallLogOpen: {},
  entriesOpen: {},
  checkpointDraft: {},
  multi: null,
};
const tools = {
  open: "",
  pickedIds: [],
  lastStudent: "",
  groupCount: 2,
  groupMode: "groups",
  groupSize: 2,
  groupSameSize: false,
  groupLeftovers: [],
  groups: [],
  pickedGroup: -1,
  timerSet: 60,
  timerLeft: 60,
  timerRunning: false,
  timerEndsAt: 0,
  timerDone: false,
  numberMin: 1,
  numberMax: 20,
  number: "",
  timerDraft: null,
  wordTopic: "",
  word: "",
  studentMode: "pick",
  orderIds: [],
};
let toastTimer = 0;
let drag = null;
let nameHold = null;
let suppressTileClick = false;
let ignoreClick = false;
let loadCourseCode = "";
let loadingExpectations = false;
let scrollTilesToTop = false;
let scrollChooser = false;
let scrollLevelsToTop = false;
let paintedHash = "";
let scrollEntryDetails = false;
let scrollStudentEntries = "";
let scrollSetupFold = "";
let backupScrollY = null;

function keepBackupScroll() {
  if (backupScrollY == null) return;
  const y = backupScrollY;
  backupScrollY = null;
  const pin = () => window.scrollTo(0, y);
  pin();
  requestAnimationFrame(() => {
    pin();
    requestAnimationFrame(pin);
  });
}
let focusStudentList = false;
let focusEntryId = "";

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function catalogueCode(value) {
  const text = String(value || "").trim().toUpperCase();
  if (!text || text === "CHOOSE A COURSE") return "";
  const compact = text.replace(/\s+/g, "");
  if (findOntarioCourse(compact)) return compact;
  if (findOntarioCourse(text)) return text;
  const lead = text.split(/\s|—|–|-/)[0];
  return lead && findOntarioCourse(lead) ? lead : "";
}

function codeFromCourseSelect() {
  const field = document.getElementById("course-code");
  if (!field) return "";
  return catalogueCode(field.value) || catalogueCode(document.getElementById("code-search")?.value);
}

function showToast(message, vars, holdMs = 2200) {
  toastEl.style.pointerEvents = "none";
  toastEl.textContent = t(message, vars);
  toastEl.dataset.show = "true";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.dataset.show = "false";
  }, holdMs);
}

let pendingDelete = null;
let restoredEntries = [];

function showUndoToast(message = "Entry deleted.") {
  toastEl.style.pointerEvents = "auto";
  toastEl.innerHTML = `<span>${esc(t(message))}</span><button type="button" class="toast-undo" data-action="undo-delete-entry">${esc(t("Undo"))}</button>`;
  toastEl.dataset.show = "true";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.dataset.show = "false";
    toastEl.style.pointerEvents = "none";
    pendingDelete = null;
    scheduleDriveSync();
  }, 8000);
}

function rememberRestoredEntry(courseId, entry) {
  restoredEntries = restoredEntries.filter((item) => item.entry.id !== entry.id);
  restoredEntries.push({ courseId, entry });
}

function offerUndo(course, entries, message) {
  if (pendingDelete) {
    pendingDelete = null;
    scheduleDriveSync();
  }
  pendingDelete = {
    courseId: course.id,
    entries: entries.map((entry) => JSON.parse(JSON.stringify(entry))),
  };
  forgetEntries(course, entries);
  saveLocal();
  syncGeneration += 1;
  setSyncStatus("pending");
  showUndoToast(message);
  render();
}

function reapplyRestoredEntries() {
  if (!restoredEntries.length) return;
  for (const item of restoredEntries) {
    const course = courseById(item.courseId);
    if (!course) continue;
    course.deletedEntryIds = (course.deletedEntryIds || []).filter((id) => id !== item.entry.id);
    if (!course.entries.some((entry) => entry.id === item.entry.id)) course.entries.push(item.entry);
  }
}

function undoDeletedEntry() {
  if (!pendingDelete) return;
  const course = courseById(pendingDelete.courseId);
  const entries = pendingDelete.entries || [];
  pendingDelete = null;
  clearTimeout(toastTimer);
  toastEl.dataset.show = "false";
  toastEl.style.pointerEvents = "none";
  if (!course || !entries.length) return;
  const restored = new Set(entries.map((entry) => entry.id));
  course.deletedEntryIds = (course.deletedEntryIds || []).filter((id) => !restored.has(id));
  for (const entry of entries) {
    if (!course.entries.some((item) => item.id === entry.id)) course.entries.push(entry);
    rememberRestoredEntry(course.id, entry);
  }
  persist();
  showToast(entries.length === 1 ? "Entry restored." : "Entries restored.");
  render();
}

const GUIDE_KEY = "class-record-guide-hidden";
const GUIDE_WELCOME = "Welcome to Gather, a data collection system built by a 20 year veteran educator who was tired of wasting time using inefficient tools for collecting evidence in the classroom. If you are an educator in a classroom that needs to collect evidence of achievement, behaviour, learning skills or anything else efficiently, Gather was built for you!";
const GUIDE_STEPS = [
  { title: "Welcome to Gather", body: GUIDE_WELCOME, page: "class" },
  { title: "Google Drive", body: "Gather works best with Google Drive. In Setup, open the Google Drive tab and press Sign In. Gather looks for a folder named Gather.", page: "setup", fold: "google", target: "[data-action='google-sign-in']" },
  { title: "Add a class", body: "Open Setup from the menu at the top. Press Create a New Class, search the course code, and save the class.", page: "setup", fold: "course", target: ".setup-add" },
  { title: "Add the class list", body: "In Setup, open Students. Type one student on each line, then press Save Students.", page: "setup", fold: "students", target: "[data-fold='students']" },
  { title: "Connect the curriculum", body: "In Setup, open Curriculum and press Load Expectations From Curriculum. Choose overall expectations, specific expectations, or both.", page: "setup", fold: "expectations", target: "[data-action='reload-expectations']" },
  { title: "Add expectations", body: "In Curriculum, type any extra expectation on its own line, then press Save Expectation List. Learning skills have their own list.", page: "setup", fold: "expectations", target: "#expectation-list" },
  { title: "Make the first entry", body: "Open Collect. Press Choose Entry Criteria and choose the expectation. On Single, tap a student tile, choose a level, and save. On Multiple, select the students and press Submit Entries.", page: "class", target: ".floor" },
  { title: "Set a collection goal", body: "On the Collect page, Single and Multiple both include Data Collection Goals. Set a daily goal, a weekly goal, or both. A yellow tile is a student who is behind. The week starts on Monday, and you can change that date.", page: "class", target: ".week-plan" },
  { title: "Sync the class", body: "Press Sync Data in the header when you want the latest files from Drive. After you are signed in, changes also upload on their own.", page: "class", target: ".sync-icon" },
  { title: "Back up the class zip files", body: "In Setup, open Settings, then App Settings. Turn on Remind me to email a zip backup, and set how many days between reminders.", page: "setup", fold: "app-settings", target: "#backup-remind" },
];

function guideHidden() {
  return localStorage.getItem(GUIDE_KEY) === "1";
}

function revealGuideStep(step) {
  const course = courseById(parseRoute().courseId) || courseById(db.lastCourseId) || db.courses[0];
  if (!course || !step) return;
  if (step.page === "setup") {
    ui.setupOpen = step.fold ? { [step.fold]: true } : {};
    if (step.fold === "settings" || SETTINGS_FOLDS.includes(step.fold)) ui.setupTab = "settings";
    else if (SETUP_TABS.some(([id]) => id === step.fold)) ui.setupTab = step.fold;
  }
  if ((step.page || "class") === "class" && (step.target === ".floor" || step.target === ".week-plan")) ui.entryMode = "single";
  const hash = hrefFor(course.id, step.page || "class");
  if (location.hash.split("?")[0] !== hash) place(hash);
  render();
  const target = step.target;
  requestAnimationFrame(() => {
    if (!target) {
      modalEl.classList.remove("is-top", "is-bottom");
      modalEl.classList.add("is-center");
      window.scrollTo(0, 0);
      return;
    }
    modalEl.classList.remove("is-center");
    const el = document.querySelector(target);
    const dialogHeight = modalEl.getBoundingClientRect().height || 280;
    const rect = el?.getBoundingClientRect();
    const below = rect ? window.innerHeight - rect.bottom : window.innerHeight;
    const above = rect ? rect.top : 0;
    const pinTop = Boolean(rect) && below < dialogHeight + 24 && above > below;
    modalEl.classList.toggle("is-top", pinTop);
    modalEl.classList.toggle("is-bottom", !pinTop);
    requestAnimationFrame(() => {
      const node = document.querySelector(target);
      if (!node) {
        window.scrollTo(0, 0);
        return;
      }
      const bar = document.querySelector(".appbar");
      const barBottom = (bar ? bar.getBoundingClientRect().bottom : 0) + 8;
      let pin = pinTop;
      let dialog = modalEl.getBoundingClientRect();
      let now = node.getBoundingClientRect();
      const overlaps = now.bottom > dialog.top + 8 && now.top < dialog.bottom - 8;
      if (overlaps) {
        pin = !pin;
        modalEl.classList.toggle("is-top", pin);
        modalEl.classList.toggle("is-bottom", !pin);
        dialog = modalEl.getBoundingClientRect();
      }
      const visibleTop = pin ? dialog.bottom + 8 : barBottom;
      now = node.getBoundingClientRect();
      window.scrollTo(0, Math.max(0, window.scrollY + now.top - visibleTop));
    });
  });
}

function showGuide(step = 0) {
  const index = Math.min(GUIDE_STEPS.length - 1, Math.max(0, step));
  const { title, body } = GUIDE_STEPS[index];
  const last = index === GUIDE_STEPS.length - 1;
  modalEl.classList.add("guide-dialog");
  modalEl.innerHTML = `<div class="guide">
    <p class="guide-step">${esc(t("Step {n} of {total}", { n: index + 1, total: GUIDE_STEPS.length }))}</p>
    <h2>${esc(t(title))}</h2>
    <p class="guide-body">${esc(t(body))}</p>
    <menu class="guide-actions">
      <button type="button" class="ghost" data-action="guide-close">${esc(t("Close"))}</button>
      <button type="button" class="ghost" data-action="guide-prev" ${index === 0 ? "disabled" : ""}>${esc(t("Previous"))}</button>
      <button type="button" class="primary" data-action="guide-next">${esc(t(last ? "Done" : "Next"))}</button>
    </menu>
    <label class="check guide-hide"><input id="guide-hide" type="checkbox" ${guideHidden() ? "checked" : ""} /> ${esc(t("Don't Show This Again"))}</label>
  </div>`;
  modalEl.dataset.guideStep = String(index);
  if (!modalEl.open) modalEl.showModal();
  revealGuideStep(GUIDE_STEPS[index]);
}

function onGuideClick(event) {
  const action = event.target.closest?.("[data-action]")?.dataset.action;
  if (!action || !action.startsWith("guide-")) return;
  event.preventDefault();
  const step = Number(modalEl.dataset.guideStep || 0);
  if (action === "guide-close" || (action === "guide-next" && step >= GUIDE_STEPS.length - 1)) {
    modalEl.close();
    modalEl.classList.remove("guide-dialog");
    guideSettled = true;
    tickHallWatch();
    maybeRemindBackup();
    return;
  }
  if (action === "guide-prev") showGuide(step - 1);
  if (action === "guide-next") showGuide(step + 1);
}

function onGuideChange(event) {
  if (event.target?.id !== "guide-hide") return;
  if (event.target.checked) localStorage.setItem(GUIDE_KEY, "1");
  else localStorage.removeItem(GUIDE_KEY);
}

function confirmAction(message, confirmLabel = "Delete") {
  return confirmDetails({ body: `<p>${esc(message)}</p>`, confirmLabel });
}

function confirmDetails({ title = "", body = "", confirmLabel = "Delete" }) {
  modalEl.classList.remove("note-picker", "guide-dialog");
  modalEl.innerHTML = `<form method="dialog">${title ? `<h2>${esc(t(title))}</h2>` : ""}${body}<menu>
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
    <button class="${/delete|erase|remove|clear/i.test(confirmLabel) ? "danger" : "primary"}" value="ok" type="submit">${esc(t(confirmLabel))}</button>
  </menu></form>`;
  if (!modalEl.open) modalEl.showModal();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => resolve(modalEl.returnValue === "ok"), { once: true });
  });
}

function chooseNoteMode() {
  modalEl.classList.add("note-picker");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Add Note"))}</h2><p>${esc(t("Write your own note, or choose a suggested comment for this course."))}</p><menu class="stack-menu">
    <button class="primary" value="custom" type="submit">${esc(t("Custom"))}</button>
    <button class="primary" value="suggested" type="submit">${esc(t("Suggested"))}</button>
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
  </menu></form>`;
  if (!modalEl.open) modalEl.showModal();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => resolve(modalEl.returnValue || "cancel"), { once: true });
  });
}

function noteWordCount(text) {
  return String(text || "").trim().split(/\s+/).filter(Boolean).length;
}

function fitNote(text) {
  const words = String(text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean).slice(0, 9);
  if (!words.length) return "";
  const sentence = words.join(" ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

const NOTE_SKIP = new Set(["a", "an", "the", "to", "for", "of", "in", "on", "with", "and", "or", "their", "own", "during", "before", "after", "about", "from", "into", "that", "this", "when", "what", "class", "task", "work", "one", "next", "part"]);

const NOTE_EVIDENCE = {
  commitment: [
    "Had the materials ready for {topic}",
    "Came back to {topic} after a break",
    "Finished the agreed part of {topic}",
    "Brought the missing item for {topic}",
    "Started {topic} without a reminder",
    "Stayed after class to finish {topic}",
    "Put the supplies away after {topic}",
    "Remembered the next step for {topic}",
    "Told me when {topic} was complete",
    "Checked the list before starting {topic}",
  ],
  timing: [
    "Handed {topic} in before the end",
    "Finished {topic} with time to spare",
    "Asked how much time {topic} had",
    "Started {topic} early enough to finish",
    "Turned {topic} in without rushing",
    "Watched the clock during {topic}",
    "Named when {topic} would be done",
    "Saved a minute to check {topic}",
    "Used the last minutes on {topic}",
    "Did not leave {topic} to the end",
  ],
  conduct: [
    "Kept working when {topic} got loud",
    "Used a quiet voice during {topic}",
    "Returned to {topic} after a distraction",
    "Waited for a turn during {topic}",
    "Stayed in the work area for {topic}",
    "Stopped a side talk during {topic}",
    "Accepted a correction during {topic}",
    "Settled quickly and began {topic}",
    "Left the space ready after {topic}",
    "Kept hands on the task during {topic}",
  ],
  planning: [
    "Laid the steps out before {topic}",
    "Did the first step of {topic} first",
    "Kept the pieces of {topic} in order",
    "Checked the steps halfway through {topic}",
    "Grouped the materials for {topic}",
    "Wrote a short order for {topic}",
    "Moved to the next step in {topic}",
    "Knew which part of {topic} came next",
    "Set the tools out for {topic}",
    "Matched the steps while doing {topic}",
  ],
  resources: [
    "Found the right material for {topic}",
    "Chose a useful source for {topic}",
    "Located what was needed for {topic}",
    "Used the class notes for {topic}",
    "Picked the right tool for {topic}",
    "Replaced a missing item for {topic}",
    "Checked the label before {topic}",
    "Brought an extra resource for {topic}",
    "Pointed to the page needed for {topic}",
    "Shared a material during {topic}",
  ],
  independence: [
    "Worked on {topic} without extra help",
    "Figured out the next step in {topic}",
    "Checked their own progress on {topic}",
    "Continued {topic} while I helped others",
    "Reread the directions for {topic}",
    "Solved a snag in {topic} alone",
    "Needed help only once with {topic}",
    "Kept going on {topic} without checking in",
    "Used the model to continue {topic}",
    "Started {topic} from the written steps",
  ],
  collaboration: [
    "Let a partner speak first about {topic}",
    "Added to a classmate's idea about {topic}",
    "Took a fair part of {topic}",
    "Helped with one step of {topic}",
    "Listened before answering about {topic}",
    "Settled a disagreement about {topic}",
    "Shared the materials during {topic}",
    "Asked a partner a question about {topic}",
    "Built on someone else's idea for {topic}",
    "Waited, then contributed to {topic}",
  ],
  initiative: [
    "Tried a second way to do {topic}",
    "Offered a new idea for {topic}",
    "Started {topic} before being asked",
    "Asked a curious question about {topic}",
    "Volunteered to show {topic}",
    "Suggested an improvement to {topic}",
    "Looked up an extra example of {topic}",
    "Tried {topic} again a different way",
    "Invited a classmate to try {topic}",
    "Took a careful risk with {topic}",
  ],
  regulation: [
    "Set a small goal for {topic}",
    "Noticed a mistake and fixed {topic}",
    "Named what to change in {topic}",
    "Chose a strategy for {topic}",
    "Kept trying when {topic} got hard",
    "Asked for help during {topic}",
    "Checked progress partway through {topic}",
    "Said what went well in {topic}",
    "Paused and tried {topic} again",
    "Changed the approach during {topic}",
  ],
  safety: [
    "Put the guard on before {topic}",
    "Named the hazard before {topic}",
    "Wore the right gear for {topic}",
    "Measured twice before {topic}",
    "Asked before starting the machine for {topic}",
    "Kept fingers clear during {topic}",
    "Swept the area after {topic}",
    "Checked the cord before {topic}",
    "Pointed out a risk during {topic}",
    "Waited for the all-clear before {topic}",
  ],
  literacy: [
    "Pointed to a line about {topic}",
    "Explained {topic} in their own words",
    "Used a precise word for {topic}",
    "Read a short part about {topic}",
    "Wrote one clear sentence about {topic}",
    "Cited a text detail about {topic}",
    "Asked what a word in {topic} meant",
    "Revised one sentence about {topic}",
    "Connected {topic} to the reading",
    "Summarized {topic} for a partner",
  ],
  quantitative: [
    "Showed the steps used in {topic}",
    "Checked the units in {topic}",
    "Explained why the {topic} answer fit",
    "Drew a diagram for {topic}",
    "Estimated before calculating {topic}",
    "Caught an error in {topic}",
    "Labeled the diagram for {topic}",
    "Compared two results for {topic}",
    "Used a formula correctly for {topic}",
    "Talked through the calculation for {topic}",
  ],
  inquiry: [
    "Asked a testable question about {topic}",
    "Recorded one observation about {topic}",
    "Named a source used for {topic}",
    "Compared two findings about {topic}",
    "Wrote down the data for {topic}",
    "Suggested a reason for {topic}",
    "Checked the method used for {topic}",
    "Noted a pattern in {topic}",
    "Explained the evidence for {topic}",
    "Revised the question about {topic}",
  ],
  movement: [
    "Demonstrated the movement for {topic}",
    "Gave a teammate space during {topic}",
    "Recovered and rejoined {topic}",
    "Followed the cue during {topic}",
    "Kept a safe distance during {topic}",
    "Explained the rule during {topic}",
    "Tried the skill again in {topic}",
    "Encouraged a teammate during {topic}",
    "Controlled the landing during {topic}",
    "Used the ready position for {topic}",
  ],
  general: [
    "Explained one detail of {topic}",
    "Pointed out an important part of {topic}",
    "Corrected a mistake in {topic}",
    "Asked a specific question about {topic}",
    "Showed the finished piece of {topic}",
    "Compared two ideas about {topic}",
    "Used an example while discussing {topic}",
    "Stayed with {topic} through that step",
    "Wrote the next step for {topic}",
    "Helped a classmate with part of {topic}",
  ],
};

const NOTE_PARTIAL = [
  "Needed a prompt to begin {topic}",
  "Stopped partway through {topic}",
  "Waited for directions during {topic}",
  "Missed one step in {topic}",
  "Asked what to do next for {topic}",
  "Finished only part of {topic}",
  "Returned to {topic} after drifting",
  "Needed one example before {topic}",
  "Corrected {topic} after a reminder",
  "Checked {topic} again after feedback",
];

function noteTopic(topic) {
  return (String(topic || "").match(/[A-Za-z0-9']+/g) || []).slice(0, 3).join(" ");
}

function noteContentWords(text) {
  return (String(text || "").toLowerCase().match(/[a-z']+/g) || []).filter((word) => word.length > 3 && !NOTE_SKIP.has(word));
}

function noteRepeatsExpectation(note, expectation) {
  const source = new Set(noteContentWords(expectation));
  if (!source.size) return false;
  const hits = noteContentWords(note).filter((word) => source.has(word));
  return hits.length >= 2;
}

function evidenceTheme(text) {
  const value = String(text || "").toLowerCase();
  if (/safe|hazard|tool|equipment|machine|guard/.test(value)) return "safety";
  if (/commit|reliab|responsib/.test(value)) return "commitment";
  if (/deadline|submit|on time|punctual/.test(value)) return "timing";
  if (/behaviour|behavior|conduct/.test(value)) return "conduct";
  if (/plan|organ|priorit|steps/.test(value)) return "planning";
  if (/resource|material|source/.test(value)) return "resources";
  if (/independent|supervision|instruction|little help/.test(value)) return "independence";
  if (/collaborat|group|peer|share|conflict|classmate|partner/.test(value)) return "collaboration";
  if (/initiative|curios|new approach|new idea|risk/.test(value)) return "initiative";
  if (/goal|strateg|persever|reflect|help when|self-reg/.test(value)) return "regulation";
  if (/read|write|text|oral|paragraph|sentence|media/.test(value)) return "literacy";
  if (/calculat|measure|equation|graph|diagram|formula|data/.test(value)) return "quantitative";
  if (/investigat|research|inquiry|experiment|hypothesis/.test(value)) return "inquiry";
  if (/movement|fitness|physic|teammate|game|skill/.test(value)) return "movement";
  if (/design|sketch|model|prototype/.test(value)) return "planning";
  return "";
}

function subjectTheme(code) {
  const prefix = String(code || "").trim().toUpperCase().slice(0, 3);
  return {
    TAS: "safety", TCJ: "safety", TDJ: "safety", TTJ: "safety", TWJ: "safety",
    ENG: "literacy", ESL: "literacy",
    PPL: "movement", PAF: "movement", PAD: "movement",
    MTH: "quantitative", MPM: "quantitative", MFM: "quantitative",
    SNC: "inquiry", SBI: "inquiry", SCH: "inquiry", SPH: "inquiry",
    HSP: "inquiry", HHS: "inquiry", HSE: "inquiry",
  }[prefix] || "general";
}

function realizeNote(line, topic) {
  return fitNote(String(line).replaceAll("{topic}", topic || "the task"));
}

function suggestNoteList({ topic, level, selected, kind, code }) {
  const topicBit = noteTopic(topic);
  const theme = evidenceTheme(selected) || subjectTheme(code);
  const spoken = /^(asked|explained|told|named|said|suggested|talked|summarized|offered|cited)/i;
  const pool = [...(NOTE_EVIDENCE[theme] || NOTE_EVIDENCE.general)];
  if (level === "0" || level === "1" || level === "2") pool.unshift(...NOTE_PARTIAL);
  const ranked = kind === "conversation"
    ? [...pool.filter((line) => spoken.test(line)), ...pool.filter((line) => !spoken.test(line))]
    : pool;
  const notes = [];
  const seen = new Set();
  for (const line of ranked) {
    const note = realizeNote(line, topicBit);
    const key = note.toLowerCase();
    if (!note || noteWordCount(note) >= 10 || seen.has(key) || noteRepeatsExpectation(note, selected)) continue;
    seen.add(key);
    notes.push(note);
    if (notes.length === 10) break;
  }
  return notes;
}

function captureExpectationText(course, capture) {
  if (!capture?.expectationId) return "";
  if (capture.record === "behaviour") {
    const behaviour = knownBehaviour(course, capture.expectationId);
    return expectationDescription(behaviour?.detail) || behaviour?.label || "";
  }
  if (capture.record === "skill") {
    const skill = knownSkill(course, capture.expectationId);
    return expectationDescription(skill?.detail) || skill?.label || "";
  }
  if (capture.expectationId === "custom") return String(capture.customText || "").trim();
  const found = knownExpectation(course, capture.expectationId);
  return expectationDescription(found?.detail) || found?.label || "";
}

function buildSuggestedNotes(course) {
  const capture = ui.capture;
  return suggestNoteList({
    topic: sessionOn(course, capture?.date || ui.date)?.topic || "",
    level: capture?.touched ? capture.level : "",
    selected: captureExpectationText(course, capture),
    kind: capture?.kind || "observation",
    code: course?.code || "",
  });
}

function openNoteField() {
  if (!ui.capture) return;
  ui.capture.showNote = true;
  if (ui.quickEntry) ui.quickEntry.paused = false;
  render();
  document.getElementById("entry-note")?.focus();
}

async function offerSuggestedNotes(course) {
  const notes = buildSuggestedNotes(course);
  if (!ui.capture) return;
  if (!notes.length) {
    showToast("No suggested notes were ready. Write your own.");
    openNoteField();
    return;
  }
  modalEl.classList.add("note-picker");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Suggested Notes"))}</h2><p>${esc(t("Choose a detail about what you saw or heard. Each comment is under ten words."))}</p><menu class="stack-menu note-suggestions">
    ${notes.map((note, index) => `<button class="ghost" value="${index}" type="submit">${esc(note)}</button>`).join("")}
    <button class="ghost" value="custom" type="submit">Custom</button>
    <button class="ghost" value="cancel" type="submit">Cancel</button>
  </menu></form>`;
  if (!modalEl.open) modalEl.showModal();
  const choice = await new Promise((resolve) => {
    modalEl.addEventListener("close", () => resolve(modalEl.returnValue || "cancel"), { once: true });
  });
  if (!ui.capture) return;
  if (choice === "custom") {
    openNoteField();
    return;
  }
  const index = Number(choice);
  if (!Number.isInteger(index) || !notes[index]) return;
  ui.capture.note = notes[index];
  openNoteField();
}

let deviceSaveFailed = false;
let warnedDeviceSave = false;

function saveLocal() {
  if (saveState(db)) {
    if (deviceSaveFailed) {
      deviceSaveFailed = false;
      warnedDeviceSave = false;
      paintDeviceStatus();
    }
    return true;
  }
  deviceSaveFailed = true;
  paintDeviceStatus();
  if (!warnedDeviceSave) {
    warnedDeviceSave = true;
    showToast("This device could not save the latest change. Download a zip backup.", null, 6000);
  }
  return false;
}

function persist() {
  saveLocal();
  syncGeneration += 1;
  setSyncStatus("pending");
  scheduleDriveSync();
}

function forgetEntries(course, entries) {
  const ids = entries.map((entry) => entry?.id).filter(Boolean);
  if (!ids.length) return;
  const removed = new Set([...(course.deletedEntryIds || []), ...ids]);
  course.deletedEntryIds = [...removed];
  course.entries = course.entries.filter((entry) => !removed.has(entry.id));
}

function forgetStudents(course, ids) {
  const list = ids.filter(Boolean);
  if (!list.length) return;
  const removed = new Set([...(course.deletedStudentIds || []), ...list]);
  course.deletedStudentIds = [...removed];
  course.students = course.students.filter((student) => !removed.has(student.id));
  for (const id of list) delete course.marks?.[id];
  if (Array.isArray(course.passes)) course.passes = course.passes.filter((pass) => !removed.has(pass.studentId));
}

let driveSyncTimer = 0;
let driveSyncQueued = false;
let driveBusy = false;
let announceClassFile = false;
let syncGeneration = 0;
let syncStatus = localStorage.getItem("class-record-google-synced-at") ? "saved" : "pending";

function lastSyncText() {
  const stored = localStorage.getItem("class-record-google-synced-at");
  const time = stored ? new Date(stored) : null;
  if (!time || Number.isNaN(time.getTime())) return t("Saved: Not Yet");
  const when = new Intl.DateTimeFormat(getLang() === "fr" ? "fr-CA" : "en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(time);
  return t("Saved: {when}", { when });
}

function paintSyncStatus() {
  const label = t({
    pending: "Sync Data. Changes are not on Google Drive yet.",
    syncing: "Syncing data",
    saved: "Sync Data. Saved to Google Drive.",
    error: "Sync Data. The last sync did not finish.",
  }[syncStatus] || "Sync Data");
  document.querySelectorAll(".sync-icon").forEach((button) => {
    button.classList.remove("is-pending", "is-syncing", "is-saved", "is-error");
    button.classList.add(`is-${syncStatus}`);
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-busy", syncStatus === "syncing" ? "true" : "false");
  });
}

function setSyncStatus(status) {
  syncStatus = status;
  paintSyncStatus();
  paintDeviceStatus();
}

function noteDriveSync() {
  localStorage.setItem("class-record-google-synced-at", new Date().toISOString());
  const text = lastSyncText();
  document.querySelectorAll(".sync-time").forEach((line) => {
    line.textContent = text;
  });
}

function scrollStudentListToTop() {
  scrollOpenedPanel(document.querySelector(".seat-plan"));
}

function scheduleDriveSync() {
  clearTimeout(driveSyncTimer);
  if (pendingDelete) return;
  driveSyncTimer = setTimeout(() => {
    autoDriveSync();
  }, 700);
}

function syncNow() {
  clearTimeout(driveSyncTimer);
  autoDriveSync();
}

async function autoDriveSync({ prompt = false, loadNew = false } = {}) {
  if (pendingDelete) {
    driveSyncQueued = true;
    return;
  }
  if (driveBusy) {
    driveSyncQueued = true;
    return;
  }
  const announce = announceClassFile;
  announceClassFile = false;
  if (!db.courses.length && !loadNew) return;
  driveBusy = true;
  let generation = syncGeneration;
  try {
    let saved = storedGoogleToken();
    if (!saved?.token) saved = await restoreGoogleSession();
    const folder = storedFolder();
    if (!saved?.token || !canListDrive(saved.scope)) {
      if (announce) remindToSyncNewClass();
      if (prompt) warnIfGoogleMissing();
      return;
    }
    if (!folder) {
      if (announce) remindToSyncNewClass();
      if (prompt) offerGatherFolder();
      return;
    }
    generation = syncGeneration;
    setSyncStatus("syncing");
    const beforeCount = db.courses.length;
    const savedClasses = await saveClassesToFolder(saved.token, folder.id, { includeNew: loadNew });
    if (!db.lastCourseId && db.courses[0]) {
      db.lastCourseId = db.courses[0].id;
      saveLocal();
    }
    if (syncGeneration !== generation) {
      setSyncStatus("pending");
      driveSyncQueued = true;
      return;
    }
    noteDriveSync();
    setSyncStatus("saved");
    if (savedClasses.added || db.courses.length !== beforeCount) render();
    if (upgradePrompt) showUpgradeDialog(upgradePrompt);
    if (announce) showToast(t("Class saved to {name}.", { name: folder.name }));
  } catch (error) {
    if (syncGeneration === generation) setSyncStatus("error");
    else {
      setSyncStatus("pending");
      driveSyncQueued = true;
    }
    showToast(error.message || "The backup could not be saved.");
    if (announce) remindToSyncNewClass();
  } finally {
    driveBusy = false;
    if (driveSyncQueued) {
      driveSyncQueued = false;
      scheduleDriveSync();
    }
  }
}

function googleAccountReady() {
  return Boolean(storedGoogleToken()?.token);
}

function alertAction(message) {
  if (modalEl.open) return;
  modalEl.classList.remove("drive-folder", "photo-view");
  modalEl.innerHTML = `<form method="dialog"><p>${esc(message)}</p><menu><button class="primary" value="ok" type="submit">OK</button></menu></form>`;
  modalEl.showModal();
}

function warnIfGoogleMissing() {
  if (googleAccountReady()) return;
  alertAction("You are not signed into Google Drive. All data is only temporarily saved in the App. Press Sync Data to sign in.");
}

function canSyncDriveNow() {
  const saved = storedGoogleToken();
  return Boolean(storedFolder() && saved?.token && canListDrive(saved.scope));
}

function remindToSyncNewClass() {
  if (!googleAccountReady()) {
    alertAction("This class is only on this device. Press Sync Data to sign in, then Gather can save a file in your Google folder.");
    return;
  }
  if (!storedFolder()) {
    alertAction("This class is only on this device. Press Sync Data so Gather can use your Google folder.");
    return;
  }
  alertAction("This class is only on this device. Press Sync Data so a file is saved in your Google folder.");
}

function expectationDescription(detail) {
  return String(detail || "").replace(/^\s*The Ontario Curriculum\b[^.]*\.\s*/i, "").trim();
}

function audioSrc(value) {
  const text = String(value || "");
  if (text.startsWith("data:audio/")) return text;
  if (text.startsWith("data:video/webm")) return text;
  return "";
}

function photoSrc(value) {
  return String(value || "").startsWith("data:image/") ? String(value) : "";
}

function readPhotoFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("read"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("image"));
      image.onload = () => {
        const max = 960;
        const scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.width * scale));
        canvas.height = Math.max(1, Math.round(image.height * scale));
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.7));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

let voiceNote = null;

function voiceMimeType() {
  if (typeof MediaRecorder === "undefined") return "";
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/aac"];
  return types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function discardVoiceNote() {
  const note = voiceNote;
  if (!note) return;
  note.keep = false;
  voiceNote = null;
  if (ui.capture) ui.capture.recording = false;
  if (note.recorder.state !== "inactive") note.recorder.stop();
  else note.stream.getTracks().forEach((track) => track.stop());
}

function finishVoiceNote(note) {
  note.stream.getTracks().forEach((track) => track.stop());
  if (!note.keep || !ui.capture) return;
  const blob = new Blob(note.chunks, { type: note.recorder.mimeType || "audio/webm" });
  ui.capture.recording = false;
  if (!blob.size) {
    showToast("No voice note was recorded.");
    render();
    return;
  }
  if (blob.size > 1500000) {
    showToast("That voice note is too long. Record a shorter one.");
    render();
    return;
  }
  const reader = new FileReader();
  reader.onerror = () => showToast("The voice note could not be saved.");
  reader.onload = () => {
    if (!ui.capture) return;
    ui.capture.audio = audioSrc(reader.result);
    ui.capture.recording = false;
    render();
  };
  reader.readAsDataURL(blob);
}

let voiceStarting = false;

async function toggleVoiceNote() {
  if (!ui.capture) return;
  if (voiceNote) {
    const note = voiceNote;
    note.keep = true;
    voiceNote = null;
    if (note.recorder.state !== "inactive") note.recorder.stop();
    else finishVoiceNote(note);
    return;
  }
  if (voiceStarting || ui.capture.recording) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    showToast("This browser cannot record a voice note.");
    return;
  }
  voiceStarting = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    voiceStarting = false;
    showToast("Allow the microphone to record a voice note.");
    return;
  }
  voiceStarting = false;
  const mime = voiceMimeType();
  let recorder;
  try {
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  } catch {
    stream.getTracks().forEach((track) => track.stop());
    showToast("This browser cannot record a voice note.");
    return;
  }
  const note = { recorder, stream, chunks: [], keep: true };
  recorder.ondataavailable = (event) => { if (event.data?.size) note.chunks.push(event.data); };
  recorder.onstop = () => finishVoiceNote(note);
  voiceNote = note;
  ui.capture.recording = true;
  try {
    recorder.start();
  } catch {
    voiceNote = null;
    ui.capture.recording = false;
    stream.getTracks().forEach((track) => track.stop());
    showToast("This browser cannot record a voice note.");
    return;
  }
  render();
}

function courseById(id) {
  return db.courses.find((course) => course.id === id) || null;
}

function studentById(course, id) {
  return course?.students.find((student) => student.id === id) || null;
}

function sortedStudents(course) {
  return [...course.students].sort((a, b) => studentSortKey(a).localeCompare(studentSortKey(b)));
}

function seatedStudents(course) {
  return [...course.students].sort((a, b) => a.seat - b.seat || studentSortKey(a).localeCompare(studentSortKey(b)));
}

function studentEntryCount(course, studentId) {
  return course.entries.filter((entry) => entry.studentId === studentId && !isBehaviourEntry(entry)).length;
}

function listViewStudents(course) {
  const students = seatedStudents(course);
  if (!ui.sortFewest) return students;
  return [...students].sort((a, b) => studentEntryCount(course, a.id) - studentEntryCount(course, b.id) || a.seat - b.seat || studentSortKey(a).localeCompare(studentSortKey(b)));
}

function curriculumFor(course) {
  return expectationsForCode(course?.code);
}

function loadedExpectations(course) {
  if (!course) return [];
  if (course.expectationsManaged) return course.expectations;
  const items = curriculumFor(course).items;
  const officialIds = new Set(items.map((item) => item.id));
  const officialLabels = new Set(items.map((item) => item.label.toLowerCase()));
  const custom = course.expectations.filter((item) => !officialIds.has(item.id) && !officialLabels.has(item.label.toLowerCase()));
  return [...items, ...custom];
}

function knownExpectation(course, id) {
  if (!id || !course) return null;
  return loadedExpectations(course).find((item) => item.id === id) || null;
}

function knownSkill(course, id) {
  if (!id || !course) return null;
  return (course.learningSkills || []).find((item) => item.id === id) || null;
}

function skillChoices(course, selectedId) {
  return (course.learningSkills || [])
    .map((item) => `<option value="${esc(item.id)}" ${item.id === selectedId ? "selected" : ""}>${esc(t(item.label || item.detail))}</option>`)
    .join("");
}

function knownBehaviour(course, id) {
  if (!id || !course) return null;
  return (course.behaviourExpectations || []).find((item) => item.id === id) || null;
}

function behaviourChoices(course, selectedId) {
  return (course.behaviourExpectations || [])
    .map((item) => `<option value="${esc(item.id)}" ${item.id === selectedId ? "selected" : ""}>${esc(t(item.label))}</option>`)
    .join("");
}

function keepStick(course) {
  const id = ui.stick.expectationId;
  if (!id) return;
  const ok = ui.stick.record === "behaviour"
    ? knownBehaviour(course, id)
    : ui.stick.record === "skill"
      ? knownSkill(course, id)
      : knownExpectation(course, id);
  if (!ok) ui.stick.expectationId = null;
}

function exclusiveFocus(course) {
  if (ui.behaviourFocus[course.id] && !knownBehaviour(course, ui.behaviourFocus[course.id])) ui.behaviourFocus[course.id] = "";
  if (ui.skillFocus[course.id] && !knownSkill(course, ui.skillFocus[course.id])) ui.skillFocus[course.id] = "";
  const focusId = ui.focus[course.id] || "";
  if (focusId && focusId !== "custom" && !knownExpectation(course, focusId)) ui.focus[course.id] = "";
  if (ui.behaviourFocus[course.id] && ui.focus[course.id]) ui.focus[course.id] = "";
  if (ui.behaviourFocus[course.id] && ui.skillFocus[course.id]) ui.skillFocus[course.id] = "";
  if (ui.skillFocus[course.id] && ui.focus[course.id]) ui.focus[course.id] = "";
  keepStick(course);
}

function expectationMenu(course, selectedId) {
  return loadedExpectations(course)
    .map((item) => `<option value="${esc(item.id)}" ${item.id === selectedId ? "selected" : ""}>${esc(t(item.label || item.detail))}</option>`)
    .join("");
}

function chooseListMode(heading, detail, labels = {}) {
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t(heading))}</h2><p>${esc(t(detail))}</p><menu class="stack-menu">
    <button class="primary" value="replace" type="submit">${esc(t(labels.replace || "Replace Current Expectations"))}</button>
    <button class="primary" value="add" type="submit">${esc(t(labels.add || "Add To Existing List"))}</button>
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
  </menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    let choice = "";
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        if (button.value === "replace" || button.value === "add" || button.value === "cancel") choice = button.value;
      });
    });
    modalEl.addEventListener("close", () => {
      const value = choice || modalEl.returnValue;
      resolve(value === "replace" || value === "add" ? value : null);
    }, { once: true });
  });
}

function tellUser(title, message, vars) {
  modalEl.classList.remove("note-picker", "guide-dialog");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t(title))}</h2><p>${esc(t(message, vars))}</p><menu><button class="primary" value="ok" type="submit">${esc(t("Close"))}</button></menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => resolve(), { once: true });
  });
}

function chooseExpectationDepth(hasSpecific) {
  const note = hasSpecific ? "" : `<p>${esc(t("Specific expectations are not available for this course code yet."))}</p>`;
  const off = hasSpecific ? "" : "disabled";
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Load Expectations"))}</h2><p>${esc(t("Load overall expectations, specific expectations, or both?"))}</p>${note}<menu class="stack-menu">
    <button class="primary" value="overall" type="submit">${esc(t("Overall Expectations"))}</button>
    <button class="primary" value="specific" type="submit" ${off}>${esc(t("Specific Expectations"))}</button>
    <button class="primary" value="both" type="submit" ${off}>${esc(t("Both"))}</button>
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
  </menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    let choice = "";
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        if (button.value === "overall" || button.value === "specific" || button.value === "both" || button.value === "cancel") choice = button.value;
      });
    });
    modalEl.addEventListener("close", () => {
      const value = choice || modalEl.returnValue;
      resolve(value === "overall" || value === "specific" || value === "both" ? value : null);
    }, { once: true });
  });
}

const LEARNING_SKILLS = [
  ["responsibility", "Responsibility", [
    ["commitments", "Meets commitments in class"],
    ["timelines", "Submits work on time"],
    ["behaviour", "Manages own behaviour"],
  ]],
  ["organization", "Organization", [
    ["plan", "Follows a plan to finish tasks"],
    ["time", "Sets priorities and manages time"],
    ["resources", "Finds and uses resources for a task"],
  ]],
  ["independent-work", "Independent Work", [
    ["monitor", "Checks and revises a plan to meet a goal"],
    ["class-time", "Uses class time for the task"],
    ["instructions", "Follows instructions with little supervision"],
  ]],
  ["collaboration", "Collaboration", [
    ["share-work", "Takes a fair share of the group work"],
    ["ideas", "Responds positively to other people's ideas"],
    ["relationships", "Builds respectful relationships with peers"],
    ["conflict", "Works through conflict toward a group goal"],
    ["expertise", "Shares resources and expertise to solve a problem"],
  ]],
  ["initiative", "Initiative", [
    ["ideas", "Acts on new ideas for learning"],
    ["risks", "Tries a new approach"],
    ["curiosity", "Shows interest in learning"],
    ["attitude", "Starts a new task with a positive attitude"],
    ["advocacy", "Speaks up appropriately for self and others"],
  ]],
  ["self-regulation", "Self-Regulation", [
    ["goals", "Sets a goal and checks progress"],
    ["help", "Asks for help when needed"],
    ["reflection", "Reflects on strengths and needs"],
    ["strategies", "Chooses a strategy to meet a goal"],
    ["perseverance", "Keeps trying when the work is hard"],
  ]],
];

function learningSkillExpectations() {
  return LEARNING_SKILLS.flatMap(([skillId, skill, behaviours]) => behaviours.map(([key, behaviour]) => ({
    id: `ls-${skillId}-${key}`,
    label: `${skill}: ${behaviour}`,
    detail: behaviour,
    group: skill,
  })));
}

function chooseLearningSkillMode() {
  return chooseListMode("Load Learning Skills", "Replace the current learning skills, or add these skills to the existing list?", {
    replace: "Replace Current Learning Skills",
    add: "Add To Existing List",
  });
}

const SUGGESTED_BEHAVIOURS = [
  "Arrives ready to learn",
  "Follows the classroom routines",
  "Listens while others are speaking",
  "Uses respectful language",
  "Stays on the task",
  "Works safely",
  "Treats materials and the space with care",
  "Participates in the class activity",
  "Asks for help when needed",
  "Accepts feedback and tries again",
  "Stays in class for the period",
  "Uses bathroom breaks responsibly",
  "Stores phone unless asked to use it.",
  "Uses class time effectively",
  "Avoids creating distractions",
  "Avoids inappropriate physical contact with others",
  "Treats others with respect",
  "Avoids disruptive behaviour",
  "Respect for the personal property of others",
];

function suggestedBehaviourRecords() {
  return SUGGESTED_BEHAVIOURS.map((label, index) => ({
    id: `beh-suggested-${index + 1}`,
    label,
    detail: label,
    group: "Suggested",
  }));
}

function applySuggestedBehaviours(course, mode) {
  const incoming = suggestedBehaviourRecords();
  const current = course.behaviourExpectations || [];
  course.behaviourExpectations = mode === "add" ? appendExpectations(current, incoming) : incoming.map(expectationRecord);
}

function expectationRecord(item) {
  return { id: item.id, label: item.label, detail: item.detail || item.label, group: item.group || "" };
}

function expectationsFromLines(course, text) {
  const lines = String(text || "").split("\n").map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const pool = loadedExpectations(course).map(expectationRecord);
  const used = new Set();
  return lines.map((label) => {
    const source = sourceText(label);
    const found = pool.find((item) => !used.has(item.id) && item.label.toLowerCase() === source.toLowerCase());
    if (!found) return { id: uid("exp"), label: source, detail: source, group: "" };
    used.add(found.id);
    return found;
  });
}

function visibleExpectations(course) {
  const field = document.getElementById("expectation-list");
  if (field) return expectationsFromLines(course, field.value);
  return loadedExpectations(course).map(expectationRecord);
}

function recordsFromLines(pool, text, newId) {
  const lines = String(text || "").split("\n").map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const records = (pool || []).map(expectationRecord);
  const used = new Set();
  return lines.map((label) => {
    const source = sourceText(label);
    const found = records.find((item) => !used.has(item.id) && item.label.toLowerCase() === source.toLowerCase());
    if (!found) return { id: newId(), label: source, detail: source, group: "" };
    used.add(found.id);
    return found;
  });
}

function visibleLearningSkills(course) {
  const field = document.getElementById("skill-list");
  if (field) return recordsFromLines(course.learningSkills || [], field.value, () => uid("skl"));
  return (course.learningSkills || []).map(expectationRecord);
}

function appendExpectations(current, incoming) {
  const next = current.map((item) => ({ ...item }));
  const ids = new Set(next.map((item) => item.id));
  const labels = new Set(next.map((item) => item.label.toLowerCase()));
  for (const item of incoming) {
    const record = expectationRecord(item);
    if (ids.has(record.id) || labels.has(record.label.toLowerCase())) continue;
    ids.add(record.id);
    labels.add(record.label.toLowerCase());
    next.push(record);
  }
  return next;
}

function finishExpectationEdit(course) {
  course.expectationsManaged = true;
  exclusiveFocus(course);
}

function applyLearningSkills(course, mode, existing) {
  const skills = learningSkillExpectations();
  const current = Array.isArray(existing) ? existing : visibleLearningSkills(course);
  course.learningSkills = mode === "add" ? appendExpectations(current, skills) : skills.map(expectationRecord);
  exclusiveFocus(course);
}

function applyCatalogueExpectations(course, options = {}) {
  const curriculum = options.curriculum || expectationsForCode(course.code, options);
  if (!curriculum.items.length) return false;
  const incoming = curriculum.items.map(expectationRecord);
  const current = Array.isArray(options.existing) ? options.existing : visibleExpectations(course);
  course.expectations = options.mode === "add" ? appendExpectations(current, incoming) : incoming;
  if (curriculum.citation) {
    const citation = curriculum.citation.replace(/\s+/g, " ").trim();
    if (options.mode === "add" && course.curriculumCitation && !course.curriculumCitation.includes(citation)) course.curriculumCitation = `${course.curriculumCitation}. ${citation}`;
    else if (options.mode !== "add" || !course.curriculumCitation) course.curriculumCitation = citation;
  }
  finishExpectationEdit(course);
  return true;
}

function curriculumLines(payload, depth) {
  const includeSpecific = depth === "specific" || depth === "both";
  return (payload.items || []).filter((item) => {
    if (depth === "specific") return Boolean(item.specific);
    if (depth === "both") return true;
    return !item.specific;
  }).map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail || item.label,
    group: includeSpecific ? (item.group || item.strand || "") : (item.strand || ""),
  }));
}

function showCurriculumProgress() {
  let closedByApp = false;
  let cancelled = false;
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Load Expectations"))}</h2><p id="curriculum-progress-label">${esc(t("Finding the curriculum document"))}</p><progress id="curriculum-progress" class="curriculum-progress" max="100" value="8"></progress><menu class="stack-menu"><button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button></menu></form>`;
  const label = document.getElementById("curriculum-progress-label");
  const bar = document.getElementById("curriculum-progress");
  let value = 8;
  const timer = setInterval(() => {
    if (value < 90) value += value < 36 ? 5 : 1;
    if (bar) bar.value = value;
    if (label && value > 30) label.textContent = t("Reading the curriculum document");
  }, 250);
  modalEl.showModal();
  const cancelButton = modalEl.querySelector("button[value='cancel']");
  cancelButton?.addEventListener("click", () => { cancelled = true; });
  return {
    get cancelled() { return cancelled; },
    finish() {
      closedByApp = true;
      clearInterval(timer);
      if (bar) bar.value = 100;
      if (modalEl.open) modalEl.close();
    },
    whenClosed: new Promise((resolve) => {
      modalEl.addEventListener("close", () => {
        clearInterval(timer);
        if (!closedByApp) cancelled = true;
        resolve(cancelled);
      }, { once: true });
    }),
  };
}

async function fetchCurriculumDocument(code, signal) {
  let response;
  try {
    response = await fetch(`/api/curriculum?code=${encodeURIComponent(code)}`, { signal });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    const failure = new Error("The curriculum document could not be reached.");
    failure.offline = true;
    throw failure;
  }
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok || !payload?.items?.length) {
    const failure = new Error(payload?.error || `No expectations were found in the curriculum document for ${code}.`);
    failure.offline = !response.ok && response.status >= 500;
    throw failure;
  }
  return payload;
}

function parseRoute() {
  const hash = (location.hash || "#/").replace(/^#/, "");
  const queryAt = hash.indexOf("?");
  const path = queryAt === -1 ? hash : hash.slice(0, queryAt);
  const params = new URLSearchParams(queryAt === -1 ? "" : hash.slice(queryAt + 1));
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  if (parts[0] === "signin") return { name: "signin" };
  if (parts[0] === "new") return { name: "new" };
  if (["class", "roster", "setup", "tools", "hall"].includes(parts[0]) && parts.length === 1) return { name: parts[0] };
  if (parts[0] === "c" && parts[1]) {
    const courseId = parts[1];
    const page = parts[2] || "class";
    if (page === "capture" && parts[3]) return { name: "capture", courseId, studentId: parts[3], entryId: parts[4] || null, returnTo: params.get("return") || "" };
    if (page === "s" && parts[3]) return { name: "student", courseId, studentId: parts[3] };
    if (["class", "roster", "setup", "tools", "hall"].includes(page)) return { name: page, courseId };
    return { name: "class", courseId };
  }
  return { name: "home" };
}

function hrefFor(courseId, page = "class") {
  return `#/c/${encodeURIComponent(courseId)}/${page}`;
}

function place(hash) {
  const nextHash = hash.startsWith("#") ? hash : `#${hash}`;
  if (location.hash === nextHash) return;
  history.replaceState(null, "", `${location.pathname}${location.search}${nextHash}`);
}

let openOnSetup = false;

function settleRoute() {
  let route = parseRoute();
  if (route.name === "signin") {
    const next = courseById(db.lastCourseId) || db.courses[0];
    place(next ? hrefFor(next.id, keptTab || "class") : "#/setup");
    route = parseRoute();
  }
  const hash = location.hash || "";
  const bare = !hash || hash === "#" || hash === "#/";
  const course = courseById(db.lastCourseId) || db.courses[0];
  if (course && (bare || route.name === "home" || (openOnSetup && (hash === "#/new" || hash === "#/new/")))) {
    place(hrefFor(course.id, openOnSetup ? "setup" : (keptTab || "class")));
    openOnSetup = false;
    route = parseRoute();
  }
  if (course && route.courseId && !courseById(route.courseId)) {
    place(hrefFor(course.id, tabName(route) || keptTab || "class"));
    route = parseRoute();
  }
  if (!db.courses.length && route.courseId) place(`#/${tabName(route) || "setup"}`);
  else if (!db.courses.length && route.name === "home") place("#/setup");
}

let keptTab = "class";

function tabName(route = parseRoute()) {
  if (route.name === "student") return "roster";
  if (route.name === "capture") return "class";
  if (["class", "roster", "setup", "tools", "hall"].includes(route.name)) return route.name;
  return "";
}

function studentHref(courseId, studentId) {
  return `#/c/${encodeURIComponent(courseId)}/s/${encodeURIComponent(studentId)}`;
}

function captureHref(courseId, studentId, entryId, returnTo) {
  const base = `#/c/${encodeURIComponent(courseId)}/capture/${encodeURIComponent(studentId)}`;
  const path = entryId ? `${base}/${encodeURIComponent(entryId)}` : base;
  return returnTo ? `${path}?return=${encodeURIComponent(returnTo)}` : path;
}

function sessionOn(course, date) {
  return course.sessions.find((session) => session.date === date) || null;
}

function ensureSession(course, date) {
  let session = sessionOn(course, date);
  if (session) return session;
  session = { id: uid("ses"), date, topic: "" };
  course.sessions.push(session);
  course.sessions.sort((a, b) => a.date.localeCompare(b.date));
  return session;
}

function isUserExpectation(item) {
  return Boolean(item && String(item.id).startsWith("exp-"));
}

function expectationReady(course, capture) {
  if (!capture) return false;
  if (capture.record === "behaviour") return Boolean(knownBehaviour(course, capture.expectationId));
  if (capture.record === "skill") return Boolean(knownSkill(course, capture.expectationId));
  if (capture.expectationId === "custom") return capture.customText.trim().length > 0;
  const found = knownExpectation(course, capture.expectationId);
  if (!found) return false;
  if (isUserExpectation(found)) return capture.customText.trim().length > 0;
  return true;
}

function classDraft(courseId) {
  if (!ui.classDraft[courseId]) ui.classDraft[courseId] = { text: "", saveCustom: true };
  return ui.classDraft[courseId];
}

function customExpectationOption(selected) {
  return `<option value="custom" ${selected ? "selected" : ""}>${esc(t("Create Custom Expectation"))}</option>`;
}

function customExpectationFields({ text, saveCustom, textId, checkId }) {
  return `<label class="field" style="margin-top:10px">${esc(t("Custom Expectation"))}<textarea id="${textId}" maxlength="400" placeholder="${esc(t("Describe Your Expectation Here."))}">${esc(text)}</textarea></label>
    <label class="field check"><span><input id="${checkId}" type="checkbox" ${saveCustom ? "checked" : ""}/> ${esc(t("Add This Custom Expectation To The List."))}</span></label>`;
}

function isNewEntryHash(hash) {
  const path = String(hash || "").replace(/^#/, "").split("?")[0];
  const parts = path.split("/").filter(Boolean);
  return parts[0] === "c" && parts[2] === "capture" && Boolean(parts[3]) && !parts[4];
}

let licenceConfig = null;
let upgradePrompt = "";
let licenceDevices = [];
let licenceDeviceEmail = "";
let pendingPlusUnlock = null;

function licenceRecord() {
  return storedLicence();
}

function classLimitReached() {
  return !canCreateClass(db.courses.length, licenceRecord());
}

function courseReadOnly(course) {
  return Boolean(course) && courseIsReadOnly(course.id, db.courses, licenceRecord());
}

function plusIsActive() {
  return plusActive(licenceRecord());
}

function lockedClasses() {
  return lockedClassCount(db.courses, licenceRecord());
}

function showFreePlanChangeToast(reason = "") {
  const locked = lockedClasses();
  const hold = 8000;
  if (reason === "removed") {
    if (locked === 1) showToast("Subscription key removed. You're on the Free plan. 1 class is read-only until you add a subscription key or subscribe to Gather Plus.", null, hold);
    else if (locked > 1) showToast("Subscription key removed. You're on the Free plan. {count} classes are read-only until you add a subscription key or subscribe to Gather Plus.", { count: locked }, hold);
    else showToast("Subscription key removed. You're on the Free plan.", null, hold);
    return;
  }
  if (reason === "deactivated") {
    if (locked === 1) showToast("This device was deactivated. You're on the Free plan. 1 class is read-only until you add a subscription key or subscribe to Gather Plus.", null, hold);
    else if (locked > 1) showToast("This device was deactivated. You're on the Free plan. {count} classes are read-only until you add a subscription key or subscribe to Gather Plus.", { count: locked }, hold);
    else showToast("This device was deactivated. You're on the Free plan.", null, hold);
    return;
  }
  if (locked === 1) showToast("You're on the Free plan. 1 class is read-only until you add a subscription key or subscribe to Gather Plus.", null, hold);
  else if (locked > 1) showToast("You're on the Free plan. {count} classes are read-only until you add a subscription key or subscribe to Gather Plus.", { count: locked }, hold);
  else showToast("You're on the Free plan.", null, hold);
}

function lockIcon() {
  return `<svg class="class-lock" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 8h-1V6a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zm-7-2a2 2 0 0 1 4 0v2h-4V6z"/></svg>`;
}

function freePlanChrome() {
  if (plusIsActive()) return "";
  const locked = lockedClasses();
  if (locked > 0) {
    const text = locked === 1
      ? t("You're on the Free plan. 1 class is locked (read-only).")
      : t("You're on the Free plan. {count} classes are locked (read-only).", { count: locked });
    return `<aside class="device-status noprint is-plan" id="free-plan-status" role="status" aria-label="${esc(t("Free plan status"))}"><span>${esc(text)}</span><button type="button" class="ghost" data-action="unlock-plus">${esc(t("Subscribe or Enter a Key"))}</button></aside>`;
  }
  return `<p class="free-plan-badge noprint" id="free-plan-status" role="status" aria-label="${esc(t("Free plan status"))}"><span>${esc(t("Free plan"))}</span><button type="button" class="free-plan-link" data-action="unlock-plus">${esc(t("Gather Plus"))}</button></p>`;
}

function openPlusUnlock(detail = "") {
  pendingPlusUnlock = detail || t("Subscribe to Gather Plus or enter a subscription key.");
  const route = parseRoute();
  const course = courseById(route.courseId) || courseById(db.lastCourseId) || db.courses[0] || null;
  ui.setupTab = "settings";
  ui.setupOpen = { subscription: true };
  const next = course ? hrefFor(course.id, "setup") : "#/setup";
  if ((location.hash || "#/") !== next) location.hash = next;
  else render();
}

function finishPlusUnlock() {
  if (pendingPlusUnlock == null) return;
  if (parseRoute().name !== "setup") return;
  const detail = pendingPlusUnlock;
  pendingPlusUnlock = null;
  requestAnimationFrame(() => {
    const fold = document.getElementById("subscription-panel");
    if (fold) {
      fold.open = true;
      ui.setupOpen = { subscription: true };
    }
    showUpgradeDialog(detail);
  });
}

const READONLY_OK_ACTIONS = new Set([
  "pick-course", "email-backup", "drive-pull", "show-out", "hall-reason",
  "google-sign-in", "import-folder-classes", "choose-drive-folder", "google-sign-out",
  "import", "subscribe-plus", "renew-plus", "unlock-plus", "copy-licence", "activate-licence", "manage-plus", "recover-licence", "deactivate-device", "subscription-key", "remove-licence",
  "export-student-pdf", "calendar-shift", "calendar-day", "hall-day",
  "export-class-pdf", "export-class-excel",
  "pick-student", "student-mode", "shuffle-order", "group-mode-set", "reset-student-picks",
  "make-groups", "pick-group", "set-timer", "toggle-timer", "reset-timer", "pick-number", "pick-word",
  "grip", "toggle-student-view", "tool-tab", "setup-tab", "view-photo",
  "set-focus", "pick-kind", "expect-kind", "entry-mode", "capture-expect-kind",
  "cancel-quick-entry", "delete-course",
]);

function refuseReadOnly(course) {
  if (!courseReadOnly(course)) return false;
  showToast("This extra class is read-only on the Free plan. Add a subscription key or subscribe to Gather Plus to edit it.");
  showUpgradeDialog(t("This extra class is read-only on the Free plan until you add a subscription key or subscribe to Gather Plus."));
  return true;
}

function readOnlyNotice(course) {
  if (!courseReadOnly(course)) return "";
  return `<aside class="banner readonly-banner noprint"><p>${esc(t("This extra class is read-only on the Free plan. You can view it, export reports, and delete it. Add a subscription key or subscribe to Gather Plus to edit it."))}</p><button type="button" class="primary" data-action="unlock-plus">${esc(t("Subscribe or Enter a Key"))}</button></aside>`;
}

function licenceStatusCopy() {
  const record = licenceRecord();
  if (!record) return t("Free plan");
  const state = entitlementState(record.payload);
  const date = formatLicenceDate(record.payload.exp);
  if (state === "plus") return t("Gather Plus is active until {date}.", { date });
  if (state === "grace") return t("Gather Plus ended on {date}. A 30-day offline grace period is keeping unlimited classes open.", { date });
  return t("Gather Plus ended on {date}. The first class stays editable. Extra classes stay readable and exportable, and are read-only.", { date });
}

function deviceWhen(stamp) {
  const date = new Date(Number(stamp) * 1000);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(getLang() === "fr" ? "fr-CA" : "en-CA", { year: "numeric", month: "long", day: "numeric" });
}

function deviceListHtml(devices = licenceDevices, email = "") {
  const current = ensureDevice();
  const rows = (devices || []).map((device) => {
    const mine = device.id === current.id;
    const when = deviceWhen(device.at);
    return `<li class="licence-device">
        <div>
          <strong>${esc(device.label || t("Device"))}</strong>
          ${mine ? ` <span class="licence-this-device">${esc(t("(This device)"))}</span>` : ""}
          ${when ? `<p class="sub">${esc(t("Last used {date}", { date: when }))}</p>` : ""}
        </div>
        <button type="button" class="ghost" data-action="deactivate-device" data-device="${esc(device.id)}" data-email="${esc(email)}">${esc(t("Deactivate"))}</button>
      </li>`;
  }).join("");
  const count = (devices || []).length;
  const countCopy = count === 1
    ? t("1 of {limit} devices active", { limit: 5 })
    : t("{count} of {limit} devices active", { count, limit: 5 });
  return `<div class="licence-devices">
      <p class="licence-device-count">${esc(countCopy)}</p>
      ${rows ? `<ul>${rows}</ul>` : `<p class="sub">${esc(t("No active devices are listed yet."))}</p>`}
    </div>`;
}

async function loadLicenceDevices(email = "") {
  licenceDeviceEmail = email || licenceDeviceEmail;
  try {
    const payload = await listLicenceDevices(licenceDeviceEmail);
    licenceDevices = payload.devices || [];
  } catch {
    licenceDevices = [];
  }
  if (!licenceDevices.length) {
    const record = licenceRecord();
    const current = ensureDevice();
    if (record?.payload?.device === current.id) {
      licenceDevices = [{ id: current.id, label: current.label, at: Math.floor((record.savedAt || Date.now()) / 1000) }];
    }
  }
  return licenceDevices;
}

async function showDeviceLimitDialog(error, retry) {
  licenceDevices = error.devices || [];
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries", "entry-details");
  modalEl.classList.add("licence-dialog");
  modalEl.innerHTML = `<form method="dialog">
      <h2>${esc(t("5 devices already active"))}</h2>
      <p>${esc(t("This Gather Plus licence is already active on 5 devices. Deactivate one device to add this one."))}</p>
      ${deviceListHtml(licenceDevices, licenceDeviceEmail)}
      <menu class="stack-menu">
        <button class="primary" value="retry" type="submit">${esc(t("Try Again"))}</button>
        <button class="ghost" value="cancel" type="submit">${esc(t("Not Now"))}</button>
      </menu>
    </form>`;
  if (!modalEl.open) modalEl.showModal();
  modalEl.querySelectorAll("[data-action='deactivate-device']").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      try {
        const payload = await deactivateLicenceDevice(button.dataset.device, button.dataset.email || licenceDeviceEmail);
        licenceDevices = payload.devices || [];
        showDeviceLimitDialog({ devices: licenceDevices }, retry);
      } catch (deactivateError) {
        showToast(deactivateError.message || "That device could not be deactivated.", null, 5000);
      }
    });
  });
  modalEl.querySelector("form")?.addEventListener("submit", async (event) => {
    if ((event.submitter?.value || "") !== "retry") return;
    event.preventDefault();
    modalEl.close();
    if (retry) await retry();
  });
}

async function handleLicenceError(error, retry) {
  if (error?.code === "device_limit") {
    licenceDeviceEmail = document.getElementById("licence-email")?.value || licenceDeviceEmail;
    await showDeviceLimitDialog(error, retry);
    return;
  }
  showToast(error.message || "That licence key is not valid.", null, 5000);
}

function licenceCheckoutReady() {
  return !licenceConfig || Boolean(licenceConfig.checkout);
}

function licencePlanActions(record, state) {
  const plus = state === "plus" || state === "grace";
  const subscribe = `<button type="button" class="primary full-button" data-action="subscribe-plus">${esc(t("Subscribe with Stripe"))}</button>`;
  const manage = record
    ? `<button type="button" class="${plus ? "primary" : "ghost"} full-button" data-action="manage-plus">${esc(t("Manage Subscription"))}</button>`
    : "";
  if (plus) return manage;
  return `${subscribe}${manage}`;
}

function subscriptionKeyActive() {
  const record = licenceRecord();
  return Boolean(record) && plusActive(record);
}

function subscriptionKeyButton() {
  const active = subscriptionKeyActive();
  const label = active ? t("See your Subscription Key") : t("Add Your Subscription Key");
  return `<button type="button" class="full-button licence-key-button${active ? " is-active" : ""}" data-action="subscription-key">${esc(label)}</button>`;
}

function licencePanel() {
  const record = licenceRecord();
  const state = record ? entitlementState(record.payload) : "free";
  const plus = state === "plus" || state === "grace";
  const showDevices = Boolean(record);
  const checkoutNote = !plus && !licenceCheckoutReady()
    ? `<p class="sub licence-config-note">${esc(t("Gather Plus checkout is not configured on this server yet."))}</p>`
    : "";
  const planCopy = plus
    ? `<p class="sub">${esc(t("A Gather Plus licence can be active on up to 5 devices."))}</p>`
    : state === "expired"
      ? `<p class="sub">${esc(t("One class is free with every feature. Gather Plus is CA$20 a year for unlimited classes. Cancel anytime."))}</p>`
      : `<p class="sub">${esc(t("One class is included free including all features unlocked and available to you. If you like Gather, Subscribe to Gather Plus to add unlimited classes and start getting it together today!"))}</p>`;
  const locked = lockedClasses();
  const lockedCopy = !plusIsActive() && locked
    ? `<p class="licence-locked">${esc(locked === 1 ? t("1 class is locked (read-only) until you add a subscription key or subscribe to Gather Plus.") : t("{count} classes are locked (read-only) until you add a subscription key or subscribe to Gather Plus.", { count: locked }))}</p>`
    : "";
  return `<section class="licence-panel">
      <div class="licence-block licence-plan">
        <p class="licence-status">${esc(licenceStatusCopy())}</p>
        ${lockedCopy}
        ${planCopy}
        ${checkoutNote}
        ${licencePlanActions(record, state)}
        ${subscriptionKeyButton()}
      </div>
      ${showDevices ? `<div class="licence-block licence-devices-block">
        <p class="licence-block-title">${esc(t("Active devices"))}</p>
        ${plus ? "" : `<p class="sub">${esc(t("A Gather Plus licence can be active on up to 5 devices."))}</p>`}
        ${deviceListHtml()}
      </div>` : ""}
      <div class="licence-block licence-recover">
        ${record ? "" : `<p class="licence-block-title">${esc(t("Already subscribed?"))}</p>`}
        <label class="field">${esc(t("Recover your licence with the email used at checkout."))}<input id="licence-email" type="email" placeholder="name@school.ca" autocomplete="email" /></label>
        <button type="button" class="ghost full-button" data-action="recover-licence">${esc(t("Find Licence"))}</button>
      </div>
    </section>`;
}

function showSubscriptionKeyDialog() {
  const record = licenceRecord();
  const key = record?.key || "";
  const active = subscriptionKeyActive();
  const title = active ? t("See your Subscription Key") : t("Add Your Subscription Key");
  const intro = active
    ? t("Copy this subscription key and keep it somewhere safe. You can use it on another device.")
    : t("Paste your subscription key from checkout or another device.");
  const currentKey = key
    ? `<label class="field">${esc(t("Subscription Key"))}<pre id="licence-key-copy" class="licence-key-display">${esc(key)}</pre></label>
      <button type="button" class="ghost full-button" data-action="copy-licence">${esc(t("Copy Subscription Key"))}</button>`
    : "";
  const pasteLabel = key
    ? t("Paste a new subscription key to replace this one.")
    : t("Subscription Key");
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries", "entry-details");
  modalEl.classList.add("licence-dialog");
  modalEl.innerHTML = `<form method="dialog" data-licence-form>
      <h2>${esc(title)}</h2>
      <p>${esc(intro)}</p>
      ${currentKey}
      <label class="field">${esc(pasteLabel)}<textarea id="licence-key-entry" rows="3" placeholder="${esc(t("Paste the subscription key from checkout or another device."))}" autofocus></textarea></label>
      <p class="sub" id="subscription-key-note"></p>
      <menu class="stack-menu">
        <button class="primary" value="activate" type="submit">${esc(t("Activate Licence"))}</button>
        ${key ? `<button class="ghost" value="remove" type="submit">${esc(t("Remove Subscription Key"))}</button>` : ""}
        <button class="ghost" value="cancel" type="submit">${esc(t("Close"))}</button>
      </menu>
    </form>`;
  if (!modalEl.open) modalEl.showModal();
  const form = modalEl.querySelector("form");
  form?.addEventListener("submit", async (event) => {
    const choice = event.submitter?.value || modalEl.returnValue;
    if (choice === "copy") {
      event.preventDefault();
      return;
    }
    if (choice === "activate") {
      event.preventDefault();
      const nextKey = document.getElementById("licence-key-entry")?.value || "";
      const note = document.getElementById("subscription-key-note");
      const finish = async () => {
        const result = await activateLicence(nextKey);
        await loadLicenceDevices();
        modalEl.close();
        showToast(result.plus ? "Gather Plus is active." : "This licence has ended. The first class stays editable. Extra classes are read-only.");
        render();
      };
      try {
        await finish();
      } catch (error) {
        if (error.code === "device_limit") {
          await showDeviceLimitDialog(error, async () => {
            await finish();
          });
          return;
        }
        if (note) note.textContent = t(error.message || "That licence key is not valid.");
      }
      return;
    }
    if (choice === "remove") {
      event.preventDefault();
      const note = document.getElementById("subscription-key-note");
      try {
        await removeStoredSubscriptionKey();
        modalEl.close();
        showFreePlanChangeToast("removed");
        render();
      } catch (error) {
        if (note) note.textContent = t(error.message || "That subscription key could not be removed.");
      }
    }
  });
  modalEl.querySelector("[data-action='copy-licence']")?.addEventListener("click", async (event) => {
    event.preventDefault();
    const copyKey = storedLicence()?.key || document.getElementById("licence-key-copy")?.textContent || "";
    try {
      await navigator.clipboard.writeText(copyKey);
      showToast("Licence key copied.");
    } catch {
      showToast("Copy the licence key from the box.");
    }
  });
  modalEl.addEventListener("close", () => modalEl.classList.remove("licence-dialog"), { once: true });
}

async function removeStoredSubscriptionKey() {
  const current = ensureDevice();
  try {
    await deactivateLicenceDevice(current.id);
  } catch {
    clearLicence();
  }
  if (storedLicence()) clearLicence();
  licenceDevices = [];
}

function allowedIncomingCourses(incoming) {
  const extra = coursesOnlyInFolder(db.courses, incoming);
  const slots = extraClassSlots(db.courses.length, licenceRecord());
  if (extra.length <= slots) return { allowed: incoming, held: [] };
  const keep = new Set(extra.slice(0, Number.isFinite(slots) ? slots : extra.length));
  return {
    allowed: incoming.filter((course) => !extra.includes(course) || keep.has(course)),
    held: extra.filter((course) => !keep.has(course)),
  };
}

async function showUpgradeDialog(detail = "") {
  upgradePrompt = detail || upgradePrompt;
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries", "entry-details");
  modalEl.classList.add("licence-dialog");
  const extra = upgradePrompt ? `<p>${esc(upgradePrompt)}</p>` : "";
  modalEl.innerHTML = `<form method="dialog" data-licence-form>
      <h2>${esc(t("Gather Plus"))}</h2>
      <p>${esc(t("One class is free with every feature. Gather Plus is CA$20 a year for unlimited classes. Cancel anytime."))}</p>
      ${extra}
      <p class="sub">${esc(t("If a licence ends, the first class stays editable. Extra classes stay readable and exportable, and are read-only until Gather Plus is renewed."))}</p>
      <label class="field">${esc(t("Enter a licence key"))}<textarea id="upgrade-licence-key" rows="3" placeholder="${esc(t("Paste the licence key from checkout or another device."))}"></textarea></label>
      <p class="sub" id="upgrade-licence-note"></p>
      <menu class="stack-menu">
        <button class="primary" value="subscribe" type="submit">${esc(t("Subscribe with Stripe"))}</button>
        <button class="primary" value="activate" type="submit">${esc(t("Activate Licence"))}</button>
        <button class="ghost" value="cancel" type="submit">${esc(t("Not Now"))}</button>
      </menu>
    </form>`;
  if (!modalEl.open) modalEl.showModal();
  const form = modalEl.querySelector("form");
  form?.addEventListener("submit", async (event) => {
    const choice = event.submitter?.value || modalEl.returnValue;
    if (choice === "subscribe") {
      event.preventDefault();
      await beginPlusCheckout();
      return;
    }
    if (choice === "activate") {
      event.preventDefault();
      const key = document.getElementById("upgrade-licence-key")?.value || "";
      const note = document.getElementById("upgrade-licence-note");
      try {
        await activateLicence(key);
        await loadLicenceDevices();
        modalEl.close();
        showToast("Gather Plus is active.");
        render();
      } catch (error) {
        if (error.code === "device_limit") {
          await showDeviceLimitDialog(error, async () => {
            await activateLicence(key);
            await loadLicenceDevices();
            showToast("Gather Plus is active.");
            render();
          });
          return;
        }
        if (note) note.textContent = t(error.message || "That licence key is not valid.");
      }
    }
  });
  modalEl.addEventListener("close", () => {
    modalEl.classList.remove("licence-dialog");
    upgradePrompt = "";
  }, { once: true });
}

async function beginPlusCheckout() {
  try {
    const session = await startCheckout();
    location.href = session.url;
  } catch (error) {
    showToast(error.message || "Gather Plus checkout is not available yet.", null, 5000);
  }
}

async function showLicenceReady(result) {
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries", "entry-details");
  modalEl.classList.add("licence-dialog");
  modalEl.innerHTML = `<form method="dialog">
      <h2>${esc(t("Gather Plus is active."))}</h2>
      <p>${esc(t("Copy this licence key and keep it somewhere safe. You can use it on another device."))}</p>
      <label class="field">${esc(t("Licence Key"))}<textarea readonly rows="4">${esc(result.key || "")}</textarea></label>
      <menu class="stack-menu">
        <button class="primary" value="copy" type="submit">${esc(t("Copy Licence Key"))}</button>
        <button class="ghost" value="ok" type="submit">${esc(t("Close"))}</button>
      </menu>
    </form>`;
  if (!modalEl.open) modalEl.showModal();
  modalEl.querySelector("form")?.addEventListener("submit", async (event) => {
    if ((event.submitter?.value || "") !== "copy") return;
    event.preventDefault();
    try {
      await navigator.clipboard.writeText(result.key || "");
      showToast("Licence key copied.");
    } catch {
      showToast("Copy the licence key from the box.");
    }
  });
  modalEl.addEventListener("close", () => modalEl.classList.remove("licence-dialog"), { once: true });
}

async function finishCheckoutReturn() {
  const params = new URLSearchParams(location.search);
  const checkout = params.get("checkout") || "";
  const sessionId = params.get("session_id") || "";
  if (!checkout) return;
  history.replaceState(null, "", `${location.pathname}${location.hash || ""}`);
  if (checkout === "cancel") {
    showToast("Checkout was cancelled.");
    return;
  }
  if (checkout !== "success" || !sessionId) return;
  try {
    const result = await completeCheckout(sessionId);
    await loadLicenceDevices();
    render();
    await showLicenceReady(result);
  } catch (error) {
    if (error.code === "device_limit") {
      await showDeviceLimitDialog(error, async () => {
        const result = await completeCheckout(sessionId);
        await loadLicenceDevices();
        render();
        await showLicenceReady(result);
      });
      return;
    }
    showToast(error.message || "Gather Plus could not be activated from checkout.", null, 5000);
  }
}

function render() {
  aligningWheels = true;
  settleRoute();
  let route = parseRoute();
  if (route.name === "new" && classLimitReached()) {
    const course = courseById(db.lastCourseId) || db.courses[0];
    place(course ? hrefFor(course.id, "setup") : "#/setup");
    route = parseRoute();
    upgradePrompt = t("Another class needs Gather Plus.");
    requestAnimationFrame(() => showUpgradeDialog(upgradePrompt));
  }
  const hash = location.hash;
  const previousHash = paintedHash;
  if (hash !== previousHash && route.name === "capture" && !route.entryId) scrollLevelsToTop = true;
  if (hash !== previousHash && route.name === "class" && isNewEntryHash(previousHash)) scrollTilesToTop = true;
  paintedHash = hash;
  const holdingCapture = Boolean(ui.quickEntry) && route.name !== "capture";
  if (route.name !== "capture" && !holdingCapture) discardVoiceNote();
  const tab = tabName(route);
  if (tab) keptTab = tab;
  if (route.courseId && db.lastCourseId !== route.courseId) {
    db.lastCourseId = route.courseId;
    persist();
  }
  const course = courseById(route.courseId);
  if (course) exclusiveFocus(course);
  if (route.name === "capture" && course) ensureCapture(course, route);
  else if (!holdingCapture) ui.capture = null;

  const active = document.activeElement;
  const activeId = active?.id || "";
  const selectionStart = active?.selectionStart;
  const selectionEnd = active?.selectionEnd;
  try {
    paint(route, course);
  } catch (error) {
    console.error(error);
    appEl.innerHTML = `${brandBanner()}<main class="main"><h1>${esc(t("Something Went Wrong"))}</h1><p>${esc(error.message)}</p>${versionMark()}</main>`;
  }
  if (activeId && active?.tagName !== "SELECT" && activeId !== "class-switch" && !active?.closest?.(".class-menu")) {
    const next = document.getElementById(activeId);
    if (next) {
      next.focus({ preventScroll: true });
      if (typeof selectionStart === "number" && next.setSelectionRange) {
        try {
          next.setSelectionRange(selectionStart, selectionEnd);
        } catch {
          /* range and number inputs */
        }
      }
    }
  }
  if (holdingCapture && !ui.quickEntry?.paused) paintQuickEntry();
  applyPageMeta(course);
  finishPlusUnlock();
}

const PAGE_META = {
  en: {
    title: "Gather | Ontario Classroom Observation and Assessment App",
    description: "Gather is a classroom observation and assessment app for Ontario secondary teachers. Record conversations, observations, learning skills, and behaviour against Ontario curriculum expectations. Bilingual English and French, works offline, and stores class records in the browser. One class is free.",
  },
  fr: {
    title: "Gather | Application d'observation et d'évaluation pour le secondaire de l'Ontario",
    description: "Gather est une application d'observation et d'évaluation en classe pour les enseignantes et enseignants du secondaire de l'Ontario. Consignez les conversations, les observations, les habiletés d'apprentissage et le comportement. En français et en anglais, y compris hors ligne. Une classe est gratuite.",
  },
};

function applyPageMeta(course) {
  const copy = PAGE_META[getLang() === "fr" ? "fr" : "en"];
  document.title = course ? `${course.code || course.name} · Gather` : copy.title;
  const description = document.querySelector('meta[name="description"]');
  if (description) description.setAttribute("content", copy.description);
  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) ogTitle.setAttribute("content", copy.title);
  const ogDescription = document.querySelector('meta[property="og:description"]');
  if (ogDescription) ogDescription.setAttribute("content", copy.description);
  const twitterTitle = document.querySelector('meta[name="twitter:title"]');
  if (twitterTitle) twitterTitle.setAttribute("content", copy.title);
  const twitterDescription = document.querySelector('meta[name="twitter:description"]');
  if (twitterDescription) twitterDescription.setAttribute("content", copy.description);
  const ogLocale = document.querySelector('meta[property="og:locale"]');
  if (ogLocale) ogLocale.setAttribute("content", getLang() === "fr" ? "fr_CA" : "en_CA");
}

function syncFlashClock() {
  document.documentElement.style.setProperty("--flash-delay", `${-(Date.now() % 500)}ms`);
}

function mountShell(html) {
  const nextRoot = document.createElement("div");
  nextRoot.innerHTML = html;
  const nextShell = nextRoot.firstElementChild;
  const currentShell = appEl.firstElementChild;
  if (!nextShell || !currentShell || !currentShell.classList.contains("shell") || !nextShell.classList.contains("shell")) {
    appEl.innerHTML = html;
    return;
  }
  currentShell.className = nextShell.className;
  const currentBanner = currentShell.querySelector(":scope > .brand-banner");
  const nextBanner = nextShell.querySelector(":scope > .brand-banner");
  if (currentBanner && nextBanner && currentBanner.outerHTML !== nextBanner.outerHTML) currentBanner.replaceWith(nextBanner);
  const currentBar = currentShell.querySelector(":scope > .appbar");
  const nextBar = nextShell.querySelector(":scope > .appbar");
  const currentMain = currentShell.querySelector(":scope > .main");
  const nextMain = nextShell.querySelector(":scope > .main");
  if (currentBar && nextBar) patchClassPanel(currentBar, nextBar);
  else if (currentBar && !nextBar) currentBar.remove();
  else if (!currentBar && nextBar) currentShell.insertBefore(nextBar, currentMain);
  if (currentMain && nextMain) currentMain.replaceWith(nextMain);
  else appEl.innerHTML = html;
}

function patchClassPanel(currentBar, nextBar) {
  const currentPanel = currentBar.querySelector(".class-panel");
  const nextPanel = nextBar.querySelector(".class-panel");
  if (!currentPanel || !nextPanel) {
    currentBar.replaceWith(nextBar);
    return;
  }
  [
    [".class-pick", ".class-pick"],
    [".sync-stack", ".sync-stack"],
    ["#device-status", "#device-status"],
    ["#free-plan-status", "#free-plan-status"],
  ].forEach(([currentSel, nextSel]) => {
    const currentNode = currentPanel.querySelector(currentSel);
    const nextNode = nextPanel.querySelector(nextSel);
    if (currentNode && nextNode && currentNode.outerHTML !== nextNode.outerHTML) currentNode.replaceWith(nextNode);
    else if (currentNode && !nextNode) currentNode.remove();
    else if (!currentNode && nextNode) currentPanel.appendChild(nextNode);
  });
}

function paint(route, course) {
  syncFlashClock();
  if (route.courseId && !course) {
    mountShell(shell(route, null, `<section class="card"><h1>${esc(t("That Course Is Not On This Device"))}</h1><p><a href="#/">${esc(t("Back to courses"))}</a></p></section>`));
    paintSyncStatus();
    return;
  }
  let body = "";
  if (!course && (route.name === "class" || route.name === "roster" || route.name === "hall")) body = renderNoClass(route.name);
  else if (route.name === "setup") body = renderSetup(course);
  else if (route.name === "home") body = renderHome();
  else if (route.name === "new") body = renderNewCourse();
  else if (route.name === "class") body = renderClass(course);
  else if (route.name === "hall") body = renderHall(course);
  else if (route.name === "roster") body = renderRoster(course);
  else if (route.name === "tools") body = renderTools(course);
  else if (route.name === "capture") {
    const student = studentById(course, route.studentId);
    body = student && ui.capture
      ? renderCapture(course, student)
      : `<section class="card"><h1>${esc(t("That Entry Is Not Available"))}</h1><p><a href="${hrefFor(course.id)}">${esc(t("Back to class"))}</a></p></section>`;
  } else if (route.name === "student") {
    const student = studentById(course, route.studentId);
    body = student
      ? renderStudent(course, student)
      : `<section class="card"><h1>${esc(t("That Student Is Not In This Course"))}</h1><p><a href="${hrefFor(course.id, "roster")}">${esc(t("Back to the roster"))}</a></p></section>`;
  }
  const alignTiles = scrollTilesToTop && route.name === "class";
  const alignChooser = scrollChooser && route.name === "class";
  const alignEntry = scrollEntryDetails && route.name === "class";
  const alignFold = scrollSetupFold;
  const alignStudentEntries = scrollStudentEntries && route.name === "student" && route.studentId === scrollStudentEntries ? scrollStudentEntries : "";
  const alignLevels = scrollLevelsToTop && route.name === "capture";
  const intentionalScroll = alignTiles || alignChooser || alignEntry || alignLevels || Boolean(alignFold) || Boolean(alignStudentEntries);
  const multiList = document.querySelector(".multi-list");
  const keepMultiScroll = multiList ? multiList.scrollTop : null;
  const pageScroll = window.scrollY;
  mountShell(shell(route, course, body));
  paintSyncStatus();
  if (!intentionalScroll) window.scrollTo(0, pageScroll);
  requestAnimationFrame(() => {
    fitSeatTiles();
    if (keepMultiScroll != null) {
      const nextList = document.querySelector(".multi-list");
      if (nextList) nextList.scrollTop = keepMultiScroll;
    }
    if (!intentionalScroll) window.scrollTo(0, pageScroll);
    if (alignTiles) {
      scrollTilesToTop = false;
      scrollStudentListToTop();
    }
    if (alignChooser) {
      scrollChooser = false;
      scrollStudentChooser();
    }
    if (alignEntry) {
      scrollEntryDetails = false;
      scrollEntryPanelToTop();
    }
    if (alignLevels) {
      scrollLevelsToTop = false;
      scrollOpenedPanel(document.querySelector(".capture h1"));
    }
    if (alignFold) {
      scrollSetupFold = "";
      scrollFoldBelowBar(alignFold);
      if (focusStudentList && alignFold === "students") {
        focusStudentList = false;
        const field = document.getElementById("student-list");
        if (field) {
          field.focus();
          const end = field.value.length;
          try { field.setSelectionRange(end, end); } catch { /* not a text field */ }
        }
      }
    }
    if (alignStudentEntries) {
      scrollStudentEntries = "";
      scrollStudentEntriesBelowBar(alignStudentEntries);
      const entryId = focusEntryId;
      focusEntryId = "";
      if (entryId) {
        const card = document.querySelector(`[data-entry-card="${CSS.escape(entryId)}"]`);
        if (card) {
          card.classList.add("is-focus");
          scrollOpenedPanel(card);
        }
      }
    }
    ensureTimerLoop();
    alignWheels();
    ensureHallWatch();
  });
}

function scrollPanelBelowBar(panel) {
  if (!panel) return;
  const bar = document.querySelector(".appbar");
  const offset = bar ? bar.getBoundingClientRect().height : 0;
  const top = window.scrollY + panel.getBoundingClientRect().top - offset;
  window.scrollTo(0, Math.max(0, top));
}

function scrollStudentChooser() {
  const list = document.getElementById("student-list-pick");
  const target = list ? list.closest(".field") : document.querySelector(".floor-slot") || document.querySelector(".seat-plan");
  scrollOpenedPanel(target);
}

function scrollOpenedPanel(panel) {
  if (!panel) return;
  const bar = document.querySelector(".appbar");
  const offset = bar ? bar.getBoundingClientRect().height : 0;
  const page = document.querySelector(".shell");
  if (page) page.style.paddingBottom = "";
  const target = window.scrollY + panel.getBoundingClientRect().top - offset;
  const max = document.documentElement.scrollHeight - window.innerHeight;
  if (page && target > max + 1) {
    page.style.paddingBottom = `${Math.ceil(target - max)}px`;
    page.getBoundingClientRect();
  }
  window.scrollTo(0, Math.max(0, target));
}

const SETUP_TABS = [
  ["google", "Google Drive"],
  ["course", "Course Details"],
  ["students", "Students"],
  ["expectations", "Curriculum"],
  ["skills", "Learning Skills"],
  ["behaviour", "Behaviour"],
  ["settings", "Settings"],
];

const SETTINGS_FOLDS = ["subscription", "backup", "app-settings"];

function settingsFoldOpen() {
  return SETTINGS_FOLDS.some((id) => ui.setupOpen[id]);
}

function setupTabIcon(id) {
  if (id === "google") return `<span class="setup-tab-icon">${driveIcon()}</span>`;
  const paths = {
    course: "M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z",
    students: "M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3zM8 11c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z",
    expectations: "M21 5c-1.11-.35-2.33-.5-3.5-.5-1.95 0-4.05.4-5.5 1.5-1.45-1.1-3.55-1.5-5.5-1.5S2.45 4.9 1 6v14.65c0 .25.25.5.5.5.1 0 .15-.05.25-.05C3.1 20.45 5.05 20 6.5 20c1.95 0 4.05.4 5.5 1.5 1.35-.85 3.8-1.5 5.5-1.5 1.65 0 3.35.3 4.75 1.05.1.05.15.05.25.05.25 0 .5-.25.5-.5V6c-.6-.45-1.25-.75-2-1zm0 13.5c-1.1-.35-2.3-.5-3.5-.5-1.7 0-4.15.65-5.5 1.5V8c1.35-.85 3.8-1.5 5.5-1.5 1.2 0 2.4.15 3.5.5v11.5z",
    skills: "M9 21c0 .55.45 1 1 1h4c.55 0 1-.45 1-1v-1H9v1zm3-19C8.14 2 5 5.14 5 9c0 2.38 1.19 4.47 3 5.74V17c0 .55.45 1 1 1h6c.55 0 1-.45 1-1v-2.26c1.81-1.27 3-3.36 3-5.74 0-3.86-3.14-7-7-7z",
    settings: "M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.61l-1.92-3.32a.5.5 0 0 0-.59-.22l-2.39.96a7.2 7.2 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.48-.41h-3.84a.5.5 0 0 0-.48.41l-.36 2.54c-.58.23-1.12.54-1.63.94l-2.39-.96a.5.5 0 0 0-.59.22L2.71 8.87a.5.5 0 0 0 .12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.61l1.92 3.32c.13.22.39.31.59.22l2.39-.96c.51.4 1.05.71 1.63.94l.36 2.54c.05.24.25.41.48.41h3.84c.24 0 .44-.17.48-.41l.36-2.54c.58-.23 1.12-.54 1.63-.94l2.39.96c.22.09.47 0 .59-.22l1.92-3.32a.5.5 0 0 0-.12-.61l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z",
  };
  const mark = id === "behaviour"
    ? `<path fill="currentColor" d="M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"/><circle cx="12" cy="7" r="1.7" fill="#121417" opacity=".55"/><circle cx="12" cy="12" r="1.7" fill="#121417" opacity=".55"/><circle cx="12" cy="17" r="1.7" fill="#121417" opacity=".55"/>`
    : `<path fill="currentColor" d="${paths[id] || ""}"/>`;
  return `<span class="setup-tab-icon" aria-hidden="true"><svg viewBox="0 0 24 24">${mark}</svg></span>`;
}

function activeSetupTab() {
  const opened = SETUP_TABS.find(([id]) => ui.setupOpen[id]);
  if (opened) return opened[0];
  if (settingsFoldOpen()) return "settings";
  return SETUP_TABS.some(([id]) => id === ui.setupTab) ? ui.setupTab : "course";
}

function showSetupTab(id) {
  if (!SETUP_TABS.some(([tab]) => tab === id)) return;
  ui.setupTab = id;
  for (const [tab] of SETUP_TABS) delete ui.setupOpen[tab];
  for (const fold of SETTINGS_FOLDS) delete ui.setupOpen[fold];
  document.querySelectorAll(".setup-tab").forEach((button) => {
    const on = button.dataset.tab === id;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll(".setup-panel").forEach((panel) => {
    panel.hidden = panel.dataset.fold !== id;
  });
}

function scrollFoldBelowBar(foldId) {
  if (SETUP_TABS.some(([id]) => id === foldId)) showSetupTab(foldId);
  const fold = document.querySelector(`[data-fold="${CSS.escape(foldId)}"]`);
  scrollOpenedPanel(fold);
}

function scrollStudentEntriesBelowBar(studentId) {
  scrollOpenedPanel(document.querySelector(`.entry-fold[data-entries="${CSS.escape(studentId)}"]`));
}

function scrollEntryPanelToTop() {
  const panel = document.querySelector(".entry-panel");
  if (!panel) return;
  const bar = document.querySelector(".appbar");
  const offset = bar ? bar.getBoundingClientRect().height : 0;
  const target = window.scrollY + panel.getBoundingClientRect().top - offset;
  const max = document.documentElement.scrollHeight - window.innerHeight;
  const page = document.querySelector(".class-page");
  if (page && target > max + 1) page.style.paddingBottom = `${Math.ceil(target - max)}px`;
  window.scrollTo(0, Math.max(0, target));
}

function fitSeatTiles() {
  document.querySelectorAll(".floor .tile").forEach((tile) => {
    const link = tile.querySelector("a");
    const initials = tile.querySelector("strong");
    if (!link || !initials) return;
    const width = tile.clientWidth;
    if (!width) return;
    const max = 16;
    let low = 6;
    let high = max;
    let best = low;
    for (let step = 0; step < 12; step += 1) {
      const size = (low + high) / 2;
      initials.style.fontSize = size + "pt";
      const fits = link.scrollHeight <= link.clientHeight + 1 && link.scrollWidth <= link.clientWidth + 1;
      if (fits) {
        best = size;
        low = size;
      } else high = size;
    }
    initials.style.fontSize = Math.min(best, max) + "pt";
  });
}

function brandBanner() {
  return `<div class="brand-banner"><img src="img/gathered-logo.jpg?v=5" alt="GATHERED. Getting it together." /></div>`;
}

function courseSwitchText(item) {
  const code = item.code || t("Class");
  const period = item.period ? t(`Period ${item.period}`) : t("No Period");
  const sample = item.sample ? ` ${t("(Sample)")}` : "";
  const locked = courseReadOnly(item) ? ` ${t("(Read-only)")}` : "";
  return `${period} · ${code} — ${item.name}${sample}${locked}`;
}

function classMenuNodes() {
  return {
    pick: document.querySelector(".class-pick"),
    button: document.getElementById("class-switch"),
    menu: document.getElementById("class-menu"),
  };
}

function classMenuOpen() {
  return document.getElementById("class-switch")?.getAttribute("aria-expanded") === "true";
}

function closeClassMenu({ focusButton = false } = {}) {
  const { pick, button, menu } = classMenuNodes();
  if (!button || !menu) return;
  pick?.classList.remove("is-open");
  button.setAttribute("aria-expanded", "false");
  menu.hidden = true;
  menu.querySelectorAll("[data-course]").forEach((option) => option.classList.remove("is-active"));
  if (focusButton) button.focus({ preventScroll: true });
}

function highlightClassOption(option) {
  const menu = document.getElementById("class-menu");
  if (!menu || !option) return;
  menu.querySelectorAll("[data-course]").forEach((node) => node.classList.toggle("is-active", node === option));
  option.focus({ preventScroll: true });
  option.scrollIntoView({ block: "nearest" });
}

function openClassMenu() {
  const { pick, button, menu } = classMenuNodes();
  if (!pick || !button || !menu || button.disabled) return;
  pick.classList.add("is-open");
  button.setAttribute("aria-expanded", "true");
  menu.hidden = false;
  const selected = menu.querySelector("[aria-selected='true']") || menu.querySelector("[data-course]");
  highlightClassOption(selected);
}

function toggleClassMenu() {
  if (classMenuOpen()) closeClassMenu({ focusButton: true });
  else openClassMenu();
}

function chooseClass(courseId) {
  closeClassMenu();
  const route = parseRoute();
  if (!courseId || courseId === route.courseId) return;
  location.hash = hrefFor(courseId, tabName(route) || keptTab);
}

function classSwitchCourses() {
  return db.courses
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const rank = (course) => {
        const period = periodValue(course.period);
        return period ? Number(period) : 6;
      };
      return rank(a.item) - rank(b.item) || a.index - b.index;
    })
    .map((entry) => entry.item);
}

function classSwitcher(course) {
  const activeId = course?.id || db.lastCourseId || db.courses[0]?.id;
  const courses = classSwitchCourses();
  const active = courses.find((item) => item.id === activeId) || null;
  const label = active ? courseSwitchText(active) : t("No classes");
  const switchLabel = active && courseReadOnly(active) ? `${t("Class")}: ${label}` : t("Class");
  const options = courses
    .map((item) => {
      const selected = item.id === activeId;
      const locked = courseReadOnly(item);
      return `<li role="none"><button type="button" class="class-option${selected ? " is-selected" : ""}${locked ? " is-locked" : ""}" role="option" id="class-option-${esc(item.id)}" data-course="${esc(item.id)}" aria-selected="${selected ? "true" : "false"}"${locked ? ` aria-label="${esc(courseSwitchText(item))}"` : ""}>${locked ? lockIcon() : ""}<span>${esc(courseSwitchText(item))}</span></button></li>`;
    })
    .join("");
  return `<div class="class-pick"><button type="button" id="class-switch" class="class-switch${active && courseReadOnly(active) ? " is-locked" : ""}" aria-label="${esc(switchLabel)}" aria-haspopup="listbox" aria-expanded="false" aria-controls="class-menu" ${courses.length ? "" : "disabled"}>${active && courseReadOnly(active) ? lockIcon() : ""}<span class="class-switch-label">${esc(label)}</span></button><ul id="class-menu" class="class-menu" role="listbox" aria-label="${esc(t("Class"))}" hidden>${options}</ul></div>`;
}

function shell(route, course, body) {
  const capturing = route.name === "capture";
  const tabCourse = course || courseById(db.lastCourseId) || db.courses[0] || null;
  const tabs = capturing ? "" : pageSwitch(tabCourse, route);
  const heading = course ? "" : route.name === "new" ? t("New Class") : route.name === "home" ? t("Classes") : "";
  const lede = course
    ? ""
    : route.name === "new"
      ? t("Search the course code (or a single keyword), then choose the course from the drop down. Expectations will come from that chosen curriculum.")
      : db.courses.length
        ? t("Choose the active class above. Several classes can stay on this device.")
        : "";
  const title = heading ? `<div class="course-heading"><h1>${esc(heading)}</h1>${lede ? `<p class="lede">${esc(lede)}</p>` : ""}</div>` : "";
  const switcher = classSwitcher(course);
  const header = `<header class="appbar"><div class="class-panel"><div class="class-toolbar">${switcher}${syncControl()}</div>${deviceStatusHtml()}${freePlanChrome()}</div></header>`;
  const screen = {
    tools: "is-tools",
    new: "is-new",
    roster: "is-roster",
    student: "is-roster",
    hall: "is-hall",
    setup: "is-setup",
    home: "is-setup",
    capture: "is-capture",
  }[route.name] || "";
  return `<div class="shell ${capturing ? "is-capture" : ""} ${screen}">
    ${brandBanner()}
    ${header}
    <div class="main">
      ${capturing ? "" : `<div class="topbar">${title}${tabs}</div>`}
      <div id="main" tabindex="-1">${readOnlyNotice(course)}${outBar(route)}${body}</div>
      ${legalLinks()}
      ${versionMark()}
    </div>
  </div>`;
}

function tabIcon(page) {
  const paths = {
    class: "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z",
    roster: "M19 3h-4.18A3 3 0 0 0 12 1a3 3 0 0 0-2.82 2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm-7 0a1 1 0 0 1 1 1h-2a1 1 0 0 1 1-1zM8 9h8v2H8V9zm0 4h8v2H8v-2z",
    tools: "M22.7 19.3 13.4 10a5.5 5.5 0 0 0-7.3-7.1L9.4 6.2 7.6 8 4.3 4.7A5.5 5.5 0 0 0 10 12.1l9.3 9.3a1 1 0 0 0 1.4 0l2-2a1 1 0 0 0 0-1.4z",
    setup: "M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.61l-1.92-3.32a.5.5 0 0 0-.59-.22l-2.39.96a7.2 7.2 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.48-.41h-3.84a.5.5 0 0 0-.48.41l-.36 2.54c-.58.23-1.12.54-1.63.94l-2.39-.96a.5.5 0 0 0-.59.22L2.71 8.87a.5.5 0 0 0 .12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.61l1.92 3.32c.13.22.39.31.59.22l2.39-.96c.51.4 1.05.71 1.63.94l.36 2.54c.05.24.25.41.48.41h3.84c.24 0 .44-.17.48-.41l.36-2.54c.58-.23 1.12-.54 1.63-.94l2.39.96c.22.09.47 0 .59-.22l1.92-3.32a.5.5 0 0 0-.12-.61l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z",
    hall: "M4 7h9.2l-2.6-2.6L12 3l6 6-6 6-1.4-1.4L13.2 11H4V7zm16 10H10.8l2.6 2.6L12 21l-6-6 6-6 1.4 1.4L10.8 13H20v4z",
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${paths[page] || ""}"/></svg>`;
}

function pageSwitch(course, route) {
  const current = route.name === "student" ? "roster" : route.name;
  const pages = [
    ["setup", "SETUP", "page-setup"],
    ["class", "COLLECT", "page-entry"],
    ["hall", "IN/OUT", "page-hall"],
    ["roster", "EVIDENCE", "page-evidence"],
    ["tools", "TOOLS", "page-tools"],
  ];
  const active = pages.find(([page]) => page === current) || pages[0];
  const items = pages
    .map(([page, label, tone]) => {
      const on = page === active[0];
      const name = t(label);
      return `<a class="${tone}${on ? " is-active" : ""}" href="${course ? hrefFor(course.id, page) : `#/${page}`}" role="tab" aria-label="${esc(name)}" aria-selected="${on ? "true" : "false"}"${on ? ` aria-current="page"` : ""}><span class="tab-icon">${tabIcon(page)}</span><span class="tab-label">${esc(name)}</span></a>`;
    })
    .join("");
  const hint = active[0] === "class" && course && ui.entryMode === "multi"
    ? `<p class="page-hint">${esc(t("Choose an expectation, then the students for this entry."))}</p>`
    : "";
  return `<nav class="tabs" aria-label="${esc(t("Course"))}"><div class="page-tabs" role="tablist">${items}</div>${hint}</nav>`;
}

function renderNoClass(page) {
  const title = page === "roster" ? t("Evidence") : page === "hall" ? t("In / Out") : t("Collect");
  return `<section class="card stack"><h1>${esc(title)}</h1><p>${esc(t("Go to Setup and create a class."))}</p><a class="primary setup-add" href="#/setup">${esc(t("Setup"))}</a></section>`;
}

const WORD_LISTS = {
  animal: ["otter", "fox", "whale", "eagle", "frog", "panda", "shark", "rabbit", "owl", "tiger", "turtle", "penguin", "horse", "wolf", "bee", "dolphin", "bear", "moose", "heron", "lynx"],
  science: ["atom", "energy", "magnet", "cell", "orbit", "gravity", "mineral", "habitat", "force", "mixture", "planet", "circuit", "fossil", "density", "ecosystem", "molecule", "voltage", "erosion", "prism", "nucleus"],
  math: ["angle", "fraction", "factor", "graph", "radius", "percent", "prime", "vertex", "ratio", "equation", "area", "volume", "pattern", "integer", "axis", "median", "product", "symmetry", "coordinate", "estimate"],
  food: ["apple", "bread", "rice", "soup", "carrot", "yogurt", "pasta", "cheese", "bean", "mango", "oat", "pepper", "egg", "corn", "berry", "noodle", "potato", "melon", "cereal", "fish"],
  color: ["red", "blue", "yellow", "green", "orange", "purple", "pink", "brown", "black", "white", "teal", "gold", "silver", "navy", "maroon", "violet", "indigo", "gray", "cream", "lime"],
  weather: ["rain", "snow", "wind", "cloud", "storm", "sun", "fog", "hail", "breeze", "thunder", "drizzle", "frost", "humidity", "lightning", "rainbow", "sleet", "cyclone", "overcast", "sunshine", "mist"],
  space: ["moon", "star", "comet", "orbit", "galaxy", "rocket", "meteor", "nebula", "saturn", "eclipse", "asteroid", "cosmos", "gravity", "telescope", "solar", "crater", "astronaut", "constellation", "jupiter", "vacuum"],
  sport: ["soccer", "hockey", "swim", "track", "tennis", "basketball", "ski", "volley", "baseball", "cycling", "rowing", "skate", "golf", "badminton", "curl", "relay", "sprint", "goal", "pass", "serve"],
  music: ["rhythm", "melody", "chorus", "beat", "tempo", "note", "chord", "drum", "violin", "piano", "harmony", "lyric", "bridge", "scale", "rest", "ensemble", "refrain", "acoustic", "pitch", "composer"],
  geography: ["river", "island", "mountain", "coast", "desert", "valley", "lake", "border", "capital", "ocean", "plateau", "harbor", "glacier", "peninsula", "equator", "delta", "canyon", "prairie", "reef", "summit"],
};

function shuffle(list) {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy;
}

function clockText(total) {
  const seconds = Math.max(0, Math.round(Number(total) || 0));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function timerRemaining() {
  if (!tools.timerRunning) return tools.timerLeft;
  return Math.max(0, Math.ceil((tools.timerEndsAt - Date.now()) / 1000));
}

let timerHandle = 0;

function paintTimer() {
  const readout = document.getElementById("tool-timer");
  if (!readout) return;
  const left = timerRemaining();
  readout.textContent = clockText(left);
  readout.closest(".tool-stage")?.classList.toggle("is-done", Boolean(tools.timerDone));
  if (tools.timerRunning && left <= 0) {
    tools.timerRunning = false;
    tools.timerLeft = 0;
    tools.timerDone = true;
    clearInterval(timerHandle);
    timerHandle = 0;
    readout.textContent = "0:00";
    readout.closest(".tool-stage")?.classList.add("is-done");
    const label = document.getElementById("timer-toggle");
    if (label) label.textContent = t("Start");
  }
}

function ensureTimerLoop() {
  if (!tools.timerRunning) {
    paintTimer();
    return;
  }
  if (timerHandle) return;
  timerHandle = setInterval(paintTimer, 200);
  paintTimer();
}

function stopTimer() {
  if (tools.timerRunning) tools.timerLeft = timerRemaining();
  tools.timerRunning = false;
  clearInterval(timerHandle);
  timerHandle = 0;
}

function showTimerToggle() {
  const toggle = document.getElementById("timer-toggle");
  if (toggle) toggle.textContent = t(tools.timerRunning ? "Pause" : "Start");
}

function toggleTimer() {
  if (tools.timerRunning) {
    stopTimer();
    tools.timerDone = false;
    if (!document.getElementById("timer-toggle")) {
      render();
      return;
    }
    paintTimer();
    showTimerToggle();
    return;
  }
  const left = tools.timerLeft;
  if (left <= 0) {
    showToast("Set a time above zero.");
    return;
  }
  tools.timerDone = false;
  tools.timerEndsAt = Date.now() + left * 1000;
  tools.timerRunning = true;
  if (!document.getElementById("timer-toggle")) {
    render();
    return;
  }
  const stage = document.getElementById("tool-timer")?.closest(".tool-stage");
  stage?.classList.remove("is-done");
  const kicker = stage?.querySelector(".tool-kicker");
  if (kicker) kicker.textContent = t("Timer");
  showTimerToggle();
  ensureTimerLoop();
}

function setTimerDuration(seconds) {
  const next = Math.max(0, Math.round(seconds));
  applyTimerDuration(next);
  if (!document.querySelector("[data-wheel='timer-minutes']")) {
    render();
    return;
  }
  aligningWheels = true;
  showTimerWheel("timer-minutes", Math.floor(next / 60));
  showTimerWheel("timer-seconds", next % 60);
  const kicker = document.getElementById("tool-timer")?.closest(".tool-stage")?.querySelector(".tool-kicker");
  if (kicker) kicker.textContent = t("Timer");
  const toggle = document.getElementById("timer-toggle");
  if (toggle) toggle.textContent = t("Start");
  alignWheels();
}

function numberWheel({ id, label, min, max, value, axis = "y" }) {
  const low = Math.round(Number(min) || 0);
  const high = Math.max(low, Math.round(Number(max) || low));
  const current = Math.min(high, Math.max(low, Math.round(Number(value) || low)));
  const items = [];
  for (let number = low; number <= high; number += 1) {
    items.push(`<button type="button" class="wheel-item${number === current ? " is-selected" : ""}" data-value="${number}" tabindex="-1">${number}</button>`);
  }
  const horizontal = axis === "x" ? " is-horizontal" : "";
  return `<div class="wheel-field${horizontal}"><span class="wheel-label" id="${id}-label">${esc(t(label))}</span><div class="wheel${horizontal}" data-wheel="${id}" role="spinbutton" tabindex="0" aria-labelledby="${id}-label" aria-valuemin="${low}" aria-valuemax="${high}" aria-valuenow="${current}"><div class="wheel-list">${items.join("")}</div></div></div>`;
}

let aligningWheels = false;

function wheelNumber(id, fallback) {
  const wheel = document.querySelector(`[data-wheel="${id}"]`);
  const value = Number(wheel?.getAttribute("aria-valuenow"));
  return Number.isFinite(value) ? value : fallback;
}

function rememberWheel(wheel) {
  const id = wheel?.dataset.wheel;
  const value = Number(wheel?.getAttribute("aria-valuenow"));
  if (!id || !Number.isFinite(value)) return;
  if (id === "group-count") {
    if (tools.groupMode === "size") tools.groupSize = value;
    else tools.groupCount = value;
  } else if (id === "number-min") tools.numberMin = value;
  else if (id === "number-max") tools.numberMax = value;
  else if (id === "timer-minutes" || id === "timer-seconds") {
    const base = tools.timerSet;
    const minutes = id === "timer-minutes" ? value : wheelNumber("timer-minutes", Math.floor(base / 60));
    const seconds = id === "timer-seconds" ? value : wheelNumber("timer-seconds", base % 60);
    applyTimerDuration(Math.min(180, minutes) * 60 + Math.min(59, seconds));
  }
}

function showTimerWheel(id, value) {
  const wheel = document.querySelector(`[data-wheel="${id}"]`);
  const list = wheel?.querySelector(".wheel-list");
  const item = list?.querySelector(`.wheel-item[data-value="${CSS.escape(String(value))}"]`);
  if (!wheel || !list || !item) return;
  list.querySelectorAll(".wheel-item").forEach((node) => node.classList.toggle("is-selected", node === item));
  wheel.setAttribute("aria-valuenow", String(value));
}

function applyTimerDuration(seconds) {
  const next = Math.max(0, Math.round(seconds));
  stopTimer();
  tools.timerDone = false;
  tools.timerDraft = null;
  tools.timerSet = next;
  tools.timerLeft = next;
  const readout = document.getElementById("tool-timer");
  if (readout) {
    readout.textContent = clockText(next);
    readout.closest(".tool-stage")?.classList.remove("is-done");
  }
  document.querySelectorAll("[data-action='set-timer']").forEach((button) => {
    button.classList.toggle("is-selected", Number(button.dataset.seconds) === next);
  });
}

function centerInList(list, item) {
  const horizontal = Boolean(list.closest(".wheel")?.classList.contains("is-horizontal"));
  if (horizontal) {
    if (!list.clientWidth) return false;
    const left = item.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft;
    list.scrollLeft = left - (list.clientWidth - item.offsetWidth) / 2;
    return true;
  }
  if (!list.clientHeight) return false;
  const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
  list.scrollTop = top - (list.clientHeight - item.offsetHeight) / 2;
  return true;
}

function selectWheelItem(item, { scroll = true } = {}) {
  const wheel = item.closest(".wheel");
  const list = item.closest(".wheel-list");
  if (!wheel || !list) return;
  list.querySelectorAll(".wheel-item").forEach((node) => node.classList.toggle("is-selected", node === item));
  wheel.setAttribute("aria-valuenow", item.dataset.value || "0");
  if (scroll) {
    aligningWheels = true;
    centerInList(list, item);
    requestAnimationFrame(() => {
      aligningWheels = false;
    });
  }
  rememberWheel(wheel);
}

function nudgeWheel(wheel, direction) {
  const items = [...wheel.querySelectorAll(".wheel-item")];
  const index = items.findIndex((item) => item.classList.contains("is-selected"));
  const next = items[Math.min(items.length - 1, Math.max(0, (index < 0 ? 0 : index) + direction))];
  if (next) selectWheelItem(next);
}

function onWheelScroll(event) {
  const list = event.target;
  if (!(list instanceof Element) || !list.classList.contains("wheel-list") || aligningWheels) return;
  const wheel = list.closest(".wheel");
  const items = [...list.querySelectorAll(".wheel-item")];
  if (!wheel || !items.length) return;
  const horizontal = wheel.classList.contains("is-horizontal");
  const mid = horizontal ? list.scrollLeft + list.clientWidth / 2 : list.scrollTop + list.clientHeight / 2;
  let best = items[0];
  let bestDist = Infinity;
  for (const item of items) {
    const center = horizontal ? item.offsetLeft + item.offsetWidth / 2 : item.offsetTop + item.offsetHeight / 2;
    const dist = Math.abs(center - mid);
    if (dist < bestDist) {
      best = item;
      bestDist = dist;
    }
  }
  if (!best.classList.contains("is-selected")) selectWheelItem(best, { scroll: false });
}

let wheelAlignTimer = 0;

function alignWheels(attempt = 0) {
  aligningWheels = true;
  clearTimeout(wheelAlignTimer);
  let waiting = false;
  document.querySelectorAll(".wheel").forEach((wheel) => {
    const list = wheel.querySelector(".wheel-list");
    const selected = list?.querySelector(".is-selected");
    if (!list || !selected) return;
    if (!centerInList(list, selected)) waiting = true;
  });
  if (waiting && attempt < 8) {
    requestAnimationFrame(() => alignWheels(attempt + 1));
    return;
  }
  wheelAlignTimer = setTimeout(() => {
    aligningWheels = false;
  }, 180);
}

let toolSpin = 0;

function stopToolSpin() {
  cancelAnimationFrame(toolSpin);
  toolSpin = 0;
}

function runToolSpin(elementId, labels, finalLabel, done) {
  stopToolSpin();
  const node = document.getElementById(elementId);
  const stage = node?.closest(".tool-stage");
  stage?.classList.add("is-spinning");
  stage?.classList.remove("is-landed", "is-done");
  let last = 0;
  let gap = 45;
  const started = performance.now();
  const step = (now) => {
    const current = document.getElementById(elementId);
    if (!current) return;
    const progress = Math.min(1, (now - started) / 2200);
    if (now - last >= gap) {
      current.textContent = labels[Math.floor(Math.random() * labels.length)];
      last = now;
      gap = 40 + progress * progress * 340;
    }
    if (progress < 1) toolSpin = requestAnimationFrame(step);
    else {
      current.textContent = finalLabel;
      const landed = current.closest(".tool-stage");
      landed?.classList.remove("is-spinning");
      landed?.classList.add("is-landed");
      toolSpin = 0;
      done();
    }
  };
  toolSpin = requestAnimationFrame(step);
}

const TOOL_TABS = [
  ["picker", "Random Student"],
  ["groups", "Group Maker"],
  ["timers", "Timers"],
  ["number", "Random Number"],
  ["word", "Random Word"],
];

function activeTool() {
  return TOOL_TABS.some(([id]) => id === tools.open) ? tools.open : "picker";
}

function toolDisplayName(student, students) {
  const first = studentFirstName(student);
  const same = students.filter((item) => studentFirstName(item).toLowerCase() === first.toLowerCase());
  if (same.length < 2) return first;
  const initial = String(student?.lastName || "").trim().charAt(0);
  return initial ? `${first} ${initial.toUpperCase()}.` : first;
}

function modeToggle(action, modes, current) {
  return `<div class="mode-toggle" role="group">${modes.map(([id, label]) => `<button type="button" data-action="${action}" data-mode="${id}" aria-pressed="${current === id ? "true" : "false"}">${esc(t(label))}</button>`).join("")}</div>`;
}

function renderTools(course) {
  const students = course ? sortedStudents(course) : [];
  const needClass = `<p>${esc(t("Go to Setup and create a class."))}</p><a class="primary setup-add" href="${course ? hrefFor(course.id, "setup") : "#/setup"}">${esc(t("Setup"))}</a>`;
  const pickerBody = !course
    ? needClass
    : !students.length
      ? `<p>${esc(t("Add students in Setup, then pick from the list."))}</p>`
      : `${modeToggle("student-mode", [["pick", "Pick One"], ["order", "Class Order"]], tools.studentMode)}
        ${tools.studentMode === "order"
          ? `<button type="button" class="tool-stage" data-action="shuffle-order" aria-live="polite"><p class="tool-kicker">${esc(t("Class Order"))}</p><p class="tool-name">${esc(t(tools.orderIds.length ? "Shuffle Again" : "Shuffle"))}</p></button>
            ${tools.orderIds.length ? `<ol class="order-list">${tools.orderIds.filter((id) => studentById(course, id)).map((id, index) => `<li data-order="${esc(id)}"><span class="order-index">${index + 1}</span><span>${esc(toolDisplayName(studentById(course, id), students))}</span></li>`).join("")}</ol><p class="sub">${esc(t("Drag a name to change the order."))}</p>` : ""}`
          : `<button type="button" class="tool-stage${tools.lastStudent ? " is-landed" : ""}" data-action="pick-student" aria-live="polite"><p class="tool-kicker">${esc(t("Student"))}</p><p class="tool-name" id="student-spin">${esc(tools.lastStudent || t("Select Student"))}</p></button>
            <div class="picker-names">${students.map((student) => `<span class="${tools.pickedIds.includes(student.id) ? "is-picked" : ""}">${esc(toolDisplayName(student, students))}</span>`).join("")}</div>
            <button type="button" class="ghost full-button" data-action="reset-student-picks">${esc(t("Start Over"))}</button>
            <p class="sub">${esc(t("{picked} of {total} picked this round.", { picked: tools.pickedIds.length, total: students.length }))}</p>`}`;
  const liveGroups = tools.groups
    .map((ids) => ids.map((id) => studentById(course, id)).filter(Boolean))
    .filter((group) => group.length);
  const leftoverStudents = (tools.groupLeftovers || []).map((id) => studentById(course, id)).filter(Boolean);
  const leftoverBlock = leftoverStudents.length
    ? `<div class="group-card group-leftovers"><h3>${esc(t("Not in a group"))}</h3><ul>${leftoverStudents.map((student) => `<li>${esc(toolDisplayName(student, students))}</li>`).join("")}</ul></div>`
    : "";
  const groupBody = !course
    ? needClass
    : !students.length
      ? `<p>${esc(t("Add students in Setup, then make groups."))}</p>`
      : `${modeToggle("group-mode-set", [["groups", "Number of Groups"], ["size", "Students in a Group"]], tools.groupMode === "size" ? "size" : "groups")}
        ${numberWheel({ id: "group-count", label: tools.groupMode === "size" ? "Students in a Group" : "Number of Groups", min: tools.groupMode === "size" ? 1 : 2, max: Math.max(tools.groupMode === "size" ? 1 : 2, students.length), value: tools.groupMode === "size" ? tools.groupSize : tools.groupCount, axis: "x" })}
        ${tools.groupMode === "size" ? `<label class="check group-same-size"><input id="group-same-size" type="checkbox" ${tools.groupSameSize ? "checked" : ""} /> ${esc(t("Keep groups the same size"))}</label>` : ""}
        <button type="button" class="primary full-button" data-action="make-groups">${esc(t("Make Groups"))}</button>
        ${liveGroups.length ? `<div class="group-grid">${liveGroups.map((group, index) => `<article class="group-card${index === tools.pickedGroup ? " is-picked" : ""}"><h3>${esc(t("Group {n}", { n: index + 1 }))}</h3><ul>${group.map((student) => `<li>${esc(toolDisplayName(student, students))}</li>`).join("")}</ul></article>`).join("")}</div>
        <button type="button" class="tool-stage${tools.pickedGroup >= 0 ? " is-landed" : ""}" data-action="pick-group" aria-live="polite"><p class="tool-kicker">${esc(t("Group"))}</p><p class="tool-name" id="group-spin">${esc(tools.pickedGroup >= 0 ? t("Group {n}", { n: tools.pickedGroup + 1 }) : t("Pick a group"))}</p></button>` : `<p class="sub">${esc(t("Make groups, then pick one at random."))}</p>`}
        ${leftoverBlock}`;
  const timerShown = tools.timerDraft ?? tools.timerSet;
  const timerMinutes = Math.floor(timerShown / 60);
  const timerSeconds = timerShown % 60;
  const timerBody = `<div class="timer-layout">
      <div class="wheel-row">
        ${numberWheel({ id: "timer-minutes", label: "Minutes", min: 0, max: 180, value: timerMinutes })}
        ${numberWheel({ id: "timer-seconds", label: "Seconds", min: 0, max: 59, value: timerSeconds })}
      </div>
      <div class="timer-presets">${[[30, "30 sec"], [60, "1 min"], [120, "2 min"], [300, "5 min"], [600, "10 min"], [1800, "30 min"]].map(([seconds, label]) => `<button type="button" class="ghost${tools.timerSet === seconds && tools.timerDraft == null ? " is-selected" : ""}" data-action="set-timer" data-seconds="${seconds}">${esc(t(label))}</button>`).join("")}</div>
    </div>
    <div class="tool-stage${tools.timerDone ? " is-done" : ""}" aria-live="polite"><p class="tool-kicker">${esc(t(tools.timerDone ? "Time is up" : "Timer"))}</p><p class="tool-name" id="tool-timer">${clockText(timerRemaining())}</p></div>
    <button type="button" class="primary full-button" id="timer-toggle" data-action="toggle-timer">${esc(t(tools.timerRunning ? "Pause" : "Start"))}</button>
    <button type="button" class="ghost full-button" data-action="reset-timer">${esc(t("Reset"))}</button>`;
  const numberBody = `<div class="tool-inline">
      <div class="wheel-row">
        ${numberWheel({ id: "number-min", label: "From", min: 0, max: 100, value: tools.numberMin })}
        ${numberWheel({ id: "number-max", label: "To", min: 0, max: 100, value: tools.numberMax })}
      </div>
      <button type="button" class="tool-stage${tools.number !== "" ? " is-landed" : ""}" data-action="pick-number" aria-live="polite"><p class="tool-kicker">${esc(t("Number"))}</p><p class="tool-name" id="number-spin">${esc(tools.number === "" ? t("Pick a number") : String(tools.number))}</p></button>
    </div>`;
  const wordBody = `<label class="field">${esc(t("Topic"))}<input id="word-topic" type="text" value="${esc(tools.wordTopic)}" placeholder="${esc(t("Leave blank, or type any topic"))}" /></label>
    <p class="sub">${esc(t("Leave this blank for any dictionary word, or type a topic such as animal, castle, or science."))}</p>
    <button type="button" class="tool-stage${tools.word ? " is-landed" : ""}" data-action="pick-word" aria-live="polite"><p class="tool-kicker">${esc(t("Word"))}</p><p class="tool-name" id="word-spin">${esc(tools.word || t("Pick a word"))}</p></button>`;
  const active = activeTool();
  const bodies = { picker: pickerBody, groups: groupBody, timers: timerBody, number: numberBody, word: wordBody };
  const tabs = TOOL_TABS.map(([id, label]) => `<button type="button" class="setup-tab tool-tab${id === active ? " is-active" : ""}" role="tab" aria-selected="${id === active ? "true" : "false"}" data-action="tool-tab" data-tab="${id}">${esc(t(label))}</button>`).join("");
  const panels = TOOL_TABS.map(([id]) => `<div class="tool-panel" role="tabpanel" data-tool="${id}"${id === active ? "" : " hidden"}>${bodies[id]}</div>`).join("");
  return `<div class="setup-switch tool-switch"><div class="setup-tabs tool-tabs" role="tablist" aria-label="${esc(t("Tools"))}">${tabs}</div>${panels}</div>`;
}

const GENERAL_WORDS = ["river", "garden", "bridge", "market", "window", "forest", "pencil", "circle", "silver", "journey", "candle", "harbor", "puzzle", "meadow", "lantern", "compass", "orchard", "marble", "thunder", "village", "beacon", "harvest", "mirror", "summit", "canvas", "pebble", "voyage", "library", "shadow", "anchor"];
const TOPIC_ALIASES = { maths: "math", colours: "color", colors: "color", animals: "animal", sports: "sport" };
const wordCache = new Map();
let wordRequest = 0;

function localTopicWords(topic) {
  const clean = String(topic || "").trim().toLowerCase();
  const name = TOPIC_ALIASES[clean] || clean;
  return WORD_LISTS[name] || [];
}

function usableWords(list) {
  const seen = new Set();
  const words = [];
  list.forEach((word) => {
    const text = String(word || "").trim().toLowerCase();
    if (!/^[a-z][a-z' -]{1,24}$/.test(text) || seen.has(text)) return;
    seen.add(text);
    words.push(text);
  });
  return words;
}

async function readWordJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("dictionary");
  return response.json();
}

async function randomDictionaryWords() {
  try {
    const data = await readWordJson("https://getrandomword.com/api/random-word?count=40&safe=true");
    const words = usableWords((data.words || []).map((item) => item.word));
    if (words.length) return words;
  } catch {
    /* The saved list covers a dropped connection. */
  }
  return GENERAL_WORDS;
}

async function topicDictionaryWords(topic) {
  const encoded = encodeURIComponent(topic);
  const [means, triggers] = await Promise.all([
    readWordJson(`https://api.datamuse.com/words?ml=${encoded}&max=40`).catch(() => null),
    readWordJson(`https://api.datamuse.com/words?rel_trg=${encoded}&max=30`).catch(() => null),
  ]);
  const remote = [...(means || []), ...(triggers || [])].map((row) => row.word);
  const words = usableWords([...remote, ...localTopicWords(topic)]).filter((word) => word !== topic);
  if (words.length) return words;
  if (!means && !triggers) throw new Error("offline");
  throw new Error("empty");
}

async function dictionaryWords(topic) {
  const clean = String(topic || "").trim().toLowerCase();
  if (!clean) return randomDictionaryWords();
  if (wordCache.has(clean)) return wordCache.get(clean);
  const words = await topicDictionaryWords(clean);
  wordCache.set(clean, words);
  return words;
}

function pickRandomStudent(course) {
  const students = course ? sortedStudents(course) : [];
  if (!students.length) {
    showToast("Add students before picking one.");
    return;
  }
  let pool = students.filter((student) => !tools.pickedIds.includes(student.id));
  if (!pool.length) {
    tools.pickedIds = [];
    pool = students;
  }
  const chosen = pool[Math.floor(Math.random() * pool.length)];
  const labelFor = (student) => toolDisplayName(student, students);
  runToolSpin("student-spin", pool.map(labelFor), labelFor(chosen), () => {
    tools.lastStudent = labelFor(chosen);
    if (!tools.pickedIds.includes(chosen.id)) tools.pickedIds.push(chosen.id);
    render();
  });
}

function shuffleClassOrder(course) {
  const students = course ? sortedStudents(course) : [];
  if (!students.length) {
    showToast("Add students before picking one.");
    return;
  }
  tools.orderIds = shuffle(students).map((student) => student.id);
  render();
}

function makeGroups(course) {
  const students = course ? sortedStudents(course) : [];
  if (students.length < 2) {
    showToast("Add at least two students.");
    return;
  }
  const bySize = tools.groupMode === "size";
  let count = Math.round(wheelNumber("group-count", bySize ? tools.groupSize : tools.groupCount));
  if (!Number.isFinite(count)) count = bySize ? 2 : 2;
  count = Math.min(students.length, Math.max(bySize ? 1 : 2, count));
  if (bySize) tools.groupSize = count;
  else tools.groupCount = count;
  const shuffled = shuffle(students);
  tools.groupLeftovers = [];
  if (bySize && tools.groupSameSize) {
    const full = Math.floor(students.length / count);
    if (!full) {
      tools.groups = [];
      tools.groupLeftovers = shuffled.map((student) => student.id);
      tools.pickedGroup = -1;
      showToast("Not enough students for a full group.");
      render();
      return;
    }
    const groups = Array.from({ length: full }, () => []);
    shuffled.slice(0, full * count).forEach((student, index) => groups[Math.floor(index / count)].push(student.id));
    tools.groups = groups;
    tools.groupLeftovers = shuffled.slice(full * count).map((student) => student.id);
    tools.pickedGroup = -1;
    render();
    return;
  }
  const groupTotal = bySize ? Math.ceil(students.length / count) : count;
  const groups = Array.from({ length: groupTotal }, () => []);
  if (bySize) {
    shuffled.forEach((student, index) => groups[Math.floor(index / count)].push(student.id));
  } else {
    shuffled.forEach((student, index) => groups[index % groupTotal].push(student.id));
  }
  tools.groups = groups.filter((group) => group.length);
  tools.pickedGroup = -1;
  render();
}

function pickRandomGroup() {
  if (!tools.groups.length) {
    showToast("Make groups first.");
    return;
  }
  const labels = tools.groups.map((_, index) => `Group ${index + 1}`);
  const chosen = Math.floor(Math.random() * labels.length);
  runToolSpin("group-spin", labels, labels[chosen], () => {
    tools.pickedGroup = chosen;
    render();
  });
}

function pickRandomNumber() {
  let min = Math.round(wheelNumber("number-min", tools.numberMin));
  let max = Math.round(wheelNumber("number-max", tools.numberMax));
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    showToast("Enter a lowest and highest number.");
    return;
  }
  if (min > max) [min, max] = [max, min];
  if (max - min > 100000) {
    showToast("Choose a smaller range.");
    return;
  }
  tools.numberMin = min;
  tools.numberMax = max;
  const choice = min + Math.floor(Math.random() * (max - min + 1));
  const labels = Array.from({ length: 12 }, () => String(min + Math.floor(Math.random() * (max - min + 1))));
  runToolSpin("number-spin", labels, String(choice), () => {
    tools.number = choice;
    render();
  });
}

async function pickRandomWord() {
  const field = document.getElementById("word-topic");
  const topic = field ? field.value : tools.wordTopic;
  tools.wordTopic = topic;
  const ticket = ++wordRequest;
  stopToolSpin();
  const node = document.getElementById("word-spin");
  node?.closest(".tool-stage")?.classList.remove("is-landed");
  if (node) node.textContent = "Looking up words...";
  let words;
  try {
    words = await dictionaryWords(topic);
  } catch (error) {
    if (ticket !== wordRequest || !document.getElementById("word-spin")) return;
    document.getElementById("word-spin").textContent = tools.word || "Pick a word";
    showToast(error.message === "empty" ? "No dictionary words found for that topic." : "Could not reach the dictionary. Check the connection and try again.");
    return;
  }
  if (ticket !== wordRequest || !document.getElementById("word-spin")) return;
  const choice = words[Math.floor(Math.random() * words.length)];
  runToolSpin("word-spin", words, choice, () => {
    tools.word = choice;
    render();
  });
}

function renderHome() {
  if (!db.courses.length) {
    return `<section class="card"><p>${esc(t("Start by adding a class."))}</p><p><a class="primary" href="#/new" style="display:inline-block;text-decoration:none">${esc(t("Create A Class"))}</a></p></section>`;
  }
  return `<section class="card"><h2>${esc(t("Choose A Class"))}</h2><p>${esc(t("Use the active class list at the top. Each class keeps its own students, seating plan, and entries."))}</p></section>`;
}

function courseChoiceLabel(code) {
  const course = findOntarioCourse(code);
  return course ? `${course.code} — ${course.title}` : "";
}

function courseCodeFields(selected) {
  const shown = ui.codeQuery || courseChoiceLabel(selected) || selected || "";
    return `<label class="field span-2 course-search">${esc(t("Search For Courses"))}
      <input id="code-search" type="search" value="${esc(shown)}" placeholder="${esc(t("Enter course code, or single keyword."))}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="course-results" />
      <input id="course-code" name="code" type="hidden" value="${esc(selected || "")}" />
      <ul id="course-results" class="course-results" role="listbox" hidden></ul>
    </label>`;
}

function closeCourseResults() {
  const list = document.getElementById("course-results");
  const input = document.getElementById("code-search");
  if (list) {
    list.hidden = true;
    list.innerHTML = "";
  }
  input?.setAttribute("aria-expanded", "false");
  input?.removeAttribute("aria-activedescendant");
}

function showCourseResults(query) {
  const list = document.getElementById("course-results");
  const input = document.getElementById("code-search");
  if (!list || !input) return;
  const matches = searchOntarioCourses(query);
  if (!String(query || "").trim() || !matches.length) {
    closeCourseResults();
    return;
  }
  list.hidden = false;
  input.setAttribute("aria-expanded", "true");
  list.innerHTML = matches.map((item, index) => `<li role="presentation"><button type="button" role="option" id="course-option-${index}" data-action="pick-course" data-code="${esc(item.code)}" ${index === 0 ? `class="is-active" aria-selected="true"` : `aria-selected="false"`}>${esc(item.code)} — ${esc(item.title)}</button></li>`).join("");
  input.setAttribute("aria-activedescendant", "course-option-0");
}

function moveCourseResult(delta) {
  const buttons = [...document.querySelectorAll("#course-results [data-action='pick-course']")];
  if (!buttons.length) return;
  const current = buttons.findIndex((button) => button.classList.contains("is-active"));
  const next = (current + delta + buttons.length) % buttons.length;
  buttons.forEach((button, index) => {
    const on = index === next;
    button.classList.toggle("is-active", on);
    button.setAttribute("aria-selected", on ? "true" : "false");
    if (on) {
      button.scrollIntoView({ block: "nearest" });
      document.getElementById("code-search")?.setAttribute("aria-activedescendant", button.id);
    }
  });
}

function applyCoursePick(code) {
  const catalogue = findOntarioCourse(code);
  if (!catalogue) return;
  ui.draftCode = catalogue.code;
  ui.codeQuery = courseChoiceLabel(catalogue.code);
  const hidden = document.getElementById("course-code");
  const input = document.getElementById("code-search");
  if (hidden) hidden.value = catalogue.code;
  if (input) input.value = ui.codeQuery;
  closeCourseResults();
  const form = input?.closest("form");
  if (!form) return;
  const grade = form.querySelector("[name=grade]");
  if (grade) grade.value = String(catalogue.grade);
  if (form.dataset.action === "create-course") {
    const name = form.querySelector("[name=name]");
    if (name) name.value = catalogue.title;
  }
}

function onCourseSearchKey(event) {
  if (event.target?.id !== "code-search") return false;
  const list = document.getElementById("course-results");
  const open = Boolean(list && !list.hidden);
  if (event.key === "ArrowDown") {
    event.preventDefault();
    if (!open) showCourseResults(event.target.value);
    else moveCourseResult(1);
    return true;
  }
  if (event.key === "ArrowUp" && open) {
    event.preventDefault();
    moveCourseResult(-1);
    return true;
  }
  if (event.key === "Escape" && open) {
    closeCourseResults();
    return true;
  }
  if (event.key === "Enter" && open) {
    event.preventDefault();
    const choice = document.querySelector("#course-results [data-action='pick-course'].is-active")
      || document.querySelector("#course-results [data-action='pick-course']");
    if (choice) applyCoursePick(choice.dataset.code);
    return true;
  }
  return false;
}

function periodValue(value) {
  const period = String(value || "").trim();
  return ["1", "2", "3", "4", "5"].includes(period) ? period : "";
}

function periodField(value) {
  const current = periodValue(value);
  const options = [
    ["", "Not Set"],
    ["1", "Period 1"],
    ["2", "Period 2"],
    ["3", "Period 3"],
    ["4", "Period 4"],
    ["5", "Period 5"],
  ];
  return `<label class="field">${esc(t("Period"))}<select name="period">${options.map(([period, label]) => `<option value="${period}" ${current === period ? "selected" : ""}>${esc(t(label))}</option>`).join("")}</select></label>`;
}

function gradeOptions(selected) {
  const grade = [9, 10, 11, 12].includes(Number(selected)) ? Number(selected) : "";
  return [9, 10, 11, 12].map((item) => `<option ${item === grade ? "selected" : ""}>${item}</option>`).join("");
}

function newClassCancelHref() {
  const course = courseById(db.lastCourseId);
  return course ? hrefFor(course.id, "setup") : "#/";
}

function renderNewCourse() {
  const selected = ui.draftCode;
  const catalogue = findOntarioCourse(selected);
  return `<form class="card form-grid" data-action="create-course">
    ${courseCodeFields(selected)}
    <label class="field span-2">${esc(t("Course Title"))}<input name="name" type="text" required value="${esc(catalogue?.title || "")}" placeholder="${esc(t("English"))}" /></label>
    <div class="class-meta span-2">
      <label class="field">${esc(t("Grade"))}<select name="grade">${gradeOptions(catalogue?.grade ?? 10)}</select></label>
      <label class="field">${esc(t("Semester"))}<input name="semester" type="text" value="Semester 1, 2026–27" /></label>
      ${periodField("")}
    </div>
    <div class="span-2 form-actions"><a class="ghost" href="${esc(newClassCancelHref())}">${esc(t("Cancel"))}</a><button class="primary" type="submit">${esc(t("Create Class"))}</button></div>
  </form>`;
}

function isoFromDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function shiftISO(iso, days) {
  const [year, month, day] = String(iso || "").split("-").map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() + days);
  return isoFromDate(date);
}

function mondayOnOrBefore(iso) {
  const [year, month, day] = String(iso || "").split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const weekday = date.getDay();
  date.setDate(date.getDate() + (weekday === 0 ? -6 : 1 - weekday));
  return isoFromDate(date);
}

function weekStartFor(course) {
  const monday = mondayOnOrBefore(todayISO());
  if (!course) return monday;
  const stored = /^\d{4}-\d{2}-\d{2}$/.test(course.weekStart || "") ? course.weekStart : "";
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(course.weekStartAnchor || "") ? course.weekStartAnchor : "";
  if (course.weekStartManual && stored && anchor === monday) return stored;
  if (stored === monday && !course.weekStartManual && anchor === monday) return monday;
  if (courseReadOnly(course)) return stored || monday;
  course.weekStart = monday;
  course.weekStartManual = false;
  course.weekStartAnchor = monday;
  persist();
  return monday;
}

function observationOnDay(entry, studentId, day) {
  return entry.studentId === studentId && entry.kind === "observation" && !isBehaviourEntry(entry) && entry.date === day;
}

function dailyEntryCount(course, studentId, day) {
  return course.entries.filter((entry) => observationOnDay(entry, studentId, day)).length;
}

function weeklyEntryCount(course, studentId, start) {
  const end = shiftISO(start, 6);
  return course.entries.filter((entry) => entry.studentId === studentId && entry.kind === "observation" && !isBehaviourEntry(entry) && entry.date >= start && entry.date <= end).length;
}

function studentIsOut(course, studentId) {
  return coursePasses(course).some((pass) => pass.studentId === studentId && !pass.inAt);
}

function goalNote(daily, weekly) {
  if (!daily && !weekly) return t("Choose a daily goal, a weekly goal, or both. Zero turns a goal off.");
  if (daily && weekly) return t("A yellow tile means the student is behind the daily goal of {daily} or the weekly goal of {weekly}. Green means both goals are met.", { daily, weekly });
  if (daily) return t(daily === 1 ? "A yellow tile means the student does not yet have {count} observation today. Green means the daily goal is met." : "A yellow tile means the student does not yet have {count} observations today. Green means the daily goal is met.", { count: daily });
  return t(weekly === 1 ? "A yellow tile means the student does not yet have {count} observation this week. Green means the weekly goal is met." : "A yellow tile means the student does not yet have {count} observations this week. Green means the weekly goal is met.", { count: weekly });
}

function seatLayout(course) {
  const columns = course.seatColumns;
  const students = seatedStudents(course);
  const needed = Math.max(1, Math.ceil(students.length / columns) || 1);
  const chosen = Number(course.seatRows);
  const rows = Math.max(needed, chosen >= 1 && chosen <= 8 ? chosen : needed);
  const capacity = columns * rows;
  const bySeat = new Map();
  const loose = [];
  for (const student of students) {
    const seat = student.seat;
    if (Number.isInteger(seat) && seat >= 0 && seat < capacity && !bySeat.has(seat)) bySeat.set(seat, student);
    else loose.push(student);
  }
  for (const student of loose) {
    for (let seat = 0; seat < capacity; seat += 1) {
      if (!bySeat.has(seat)) {
        bySeat.set(seat, student);
        break;
      }
    }
  }
  const cells = [];
  for (let seat = 0; seat < capacity; seat += 1) cells.push(bySeat.get(seat) || null);
  return { columns, rows, cells };
}

function entryModeIcon(mode) {
  if (mode === "multi") {
    return `<svg viewBox="0 0 36 24" aria-hidden="true"><g fill="currentColor"><circle cx="7" cy="7.2" r="3"/><path d="M1.8 21c.2-3.1 2.4-5.2 5.2-5.2s5 2.1 5.2 5.2z"/><circle cx="29" cy="7.2" r="3"/><path d="M23.8 21c.2-3.1 2.4-5.2 5.2-5.2s5 2.1 5.2 5.2z"/><circle cx="18" cy="6.2" r="3.5"/><path d="M11.2 21.4c.3-3.7 3.1-6.2 6.8-6.2s6.5 2.5 6.8 6.2z"/></g></svg>`;
  }
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>`;
}

function entryModeTabs(mode) {
  const tabs = [["single", "Single"], ["multi", "Multiple"]];
  return `<div class="setup-tabs entry-tabs" role="tablist" aria-label="${esc(t("Entry mode"))}">${tabs.map(([id, label]) => `<button type="button" class="setup-tab entry-mode${id === mode ? " is-active" : ""}" role="tab" aria-selected="${id === mode ? "true" : "false"}" data-action="entry-mode" data-mode="${id}">${entryModeIcon(id)}<span>${esc(t(label))}</span></button>`).join("")}</div>`;
}

function expectKind(course) {
  const saved = ui.expectKind[course.id];
  if (saved === "skill" || saved === "behaviour" || saved === "curriculum") return saved;
  if (ui.behaviourFocus[course.id]) return "behaviour";
  if (ui.skillFocus[course.id]) return "skill";
  return "curriculum";
}

function savedEntryDetail(course) {
  const kind = ui.expectKind[course.id];
  if (kind !== "skill" && kind !== "behaviour" && kind !== "curriculum") return null;
  const id = kind === "skill" ? ui.skillFocus[course.id] : kind === "behaviour" ? ui.behaviourFocus[course.id] : ui.focus[course.id];
  if (!id) return null;
  const typeLabels = { curriculum: "Curriculum", skill: "Learning Skill", behaviour: "Behaviour" };
  if (id === "custom") {
    const text = String(classDraft(course.id).text || "").trim();
    if (!text) return null;
    return { kind, id, typeLabel: typeLabels[kind], label: text };
  }
  const option = entryDetailOptions(course, kind).find((item) => item.id === id);
  if (!option?.label) return null;
  return { kind, id, typeLabel: typeLabels[kind], label: option.label };
}

function entryDetailsFields(course) {
  const session = sessionOn(course, ui.date);
  const saved = savedEntryDetail(course);
  const summary = saved
    ? `<div class="entry-saved"><p class="entry-saved-kind">${esc(t(saved.typeLabel))}</p><strong>${esc(saved.label)}</strong></div>`
    : "";
  return `<div class="class-focus">
    <div class="topic-date">
      <label class="field"><input id="class-topic" type="text" placeholder="${esc(t("Class Activity"))}" aria-label="${esc(t("Class Activity"))}" value="${esc(session?.topic || "")}" /></label>
      <label class="field"><input id="class-date" type="date" aria-label="${esc(t("Class Date"))}" value="${esc(ui.date)}" /></label>
    </div>
    ${summary}
    <button type="button" class="primary full-button" data-action="create-entry">${esc(t("Choose Entry Criteria"))}</button>
  </div>`;
}

function entryDetailOptions(course, kind) {
  if (kind === "skill") return (course.learningSkills || []).map((item) => ({ id: item.id, label: item.label || item.detail || "" }));
  if (kind === "behaviour") return (course.behaviourExpectations || []).map((item) => ({ id: item.id, label: item.label || "" }));
  return [
    ...loadedExpectations(course).map((item) => ({ id: item.id, label: item.label || item.detail || "" })),
    { id: "custom", label: "Create Custom Expectation" },
  ];
}

function openCreateEntry(course) {
  const saved = savedEntryDetail(course);
  const state = { kind: saved?.kind || "", id: saved?.id || "" };
  let choice = "";
  let customText = classDraft(course.id).text || "";
  let saveCustom = classDraft(course.id).saveCustom !== false;
  const types = [["curriculum", "Curriculum"], ["skill", "Learning Skill"], ["behaviour", "Behaviour"]];
  const headings = { curriculum: "Choose a Curriculum Expectation", skill: "Choose a Learning Skill Expectation", behaviour: "Choose A Behaviour Expectation" };
  const emptyNotes = {
    curriculum: "No curriculum expectations yet.",
    skill: "No learning skills yet.",
    behaviour: "No behaviour expectations yet.",
  };
  const captureCustom = () => {
    const field = document.getElementById("class-custom-expectation");
    if (field) customText = field.value;
    const box = document.getElementById("class-save-custom");
    if (box) saveCustom = box.checked;
  };
  const paint = (scrollTop = 0) => {
    const typeButtons = types.map(([id, label]) => `<button type="button" class="kind-btn expect-kind" data-entry-kind="${id}" aria-pressed="${state.kind === id ? "true" : "false"}">${esc(t(label))}</button>`).join("");
    const options = state.kind ? entryDetailOptions(course, state.kind).filter((item) => item.id === "custom" || item.label) : [];
    const choices = options.filter((item) => item.id !== "custom");
    let list = "";
    if (state.kind) {
      const rows = options.map((item) => `<button type="button" data-entry-option="${esc(item.id)}" aria-pressed="${state.id === item.id ? "true" : "false"}">${esc(t(item.label))}</button>`).join("");
      list = `<h3>${esc(t(headings[state.kind]))}</h3>${choices.length ? "" : `<p>${esc(t(emptyNotes[state.kind]))}</p>`}<div class="entry-pick-list" role="listbox" aria-label="${esc(t(headings[state.kind]))}">${rows}</div>`;
      if (state.kind === "curriculum" && state.id === "custom") {
        list += customExpectationFields({ text: customText, saveCustom, textId: "class-custom-expectation", checkId: "class-save-custom" });
      }
    }
    modalEl.innerHTML = `<form method="dialog">
      <header class="entry-details-bar">
        <h2>${esc(t("Choose Entry Criteria"))}</h2>
        <button class="entry-cancel" value="cancel" type="submit" aria-label="${esc(t("Cancel"))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18.3 5.71 12 12l6.3 6.29-1.41 1.42L10.59 13.4 4.29 19.71 2.88 18.29 9.17 12 2.88 5.71 4.29 4.29l6.3 6.3 6.29-6.3z"/></svg></button>
        <p>${esc(t("What type of entry is this?"))}</p>
        <div class="expect-kind-row" role="group" aria-label="${esc(t("Expectation type"))}">${typeButtons}</div>
      </header>
      <div class="entry-details-scroll">${list}</div>
      <menu class="stack-menu"><button class="primary" value="save" type="submit">${esc(t("Save Entry Details"))}</button></menu>
    </form>`;
    const scroller = modalEl.querySelector(".entry-details-scroll");
    if (scroller) scroller.scrollTop = scrollTop;
    modalEl.querySelectorAll("[data-entry-kind]").forEach((button) => {
      button.addEventListener("click", () => {
        captureCustom();
        const kind = button.dataset.entryKind === "skill" || button.dataset.entryKind === "behaviour" ? button.dataset.entryKind : "curriculum";
        if (state.kind !== kind) state.id = "";
        state.kind = kind;
        paint();
      });
    });
    modalEl.querySelectorAll("[data-entry-option]").forEach((button) => {
      button.addEventListener("click", () => {
        captureCustom();
        state.id = button.dataset.entryOption || "";
        paint();
      });
    });
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        captureCustom();
        if (button.value === "save" || button.value === "cancel") choice = button.value;
      });
    });
  };
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries");
  modalEl.classList.add("entry-details");
  paint();
  if (!modalEl.open) modalEl.showModal();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => {
      modalEl.classList.remove("entry-details");
      const value = choice || modalEl.returnValue;
      if (value !== "save" || !state.kind || !state.id) {
        resolve(null);
        return;
      }
      resolve({ kind: state.kind, id: state.id, customText, saveCustom });
    }, { once: true });
  });
}

function seatLockIcon(locked) {
  return locked
    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2zm-3 0h-4V7a2 2 0 1 1 4 0v2z"/></svg>`
    : `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M17 9V7a4 4 0 0 0-7.2-2.4l1.5 1.3A2 2 0 0 1 15 7v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2zm0 10H7v-8h10v8z"/></svg>`;
}

function seatLockButton(locked) {
  const label = t(locked ? "Unlock Seats" : "Lock Seats");
  return `<button type="button" class="ghost seat-lock" data-action="toggle-seat-lock" aria-pressed="${locked ? "true" : "false"}" aria-label="${label}">${seatLockIcon(locked)}</button>`;
}

const HALL_REASONS = [
  ["bathroom", "Personal Needs"],
  ["administrative", "Administrative"],
  ["other", "Other"],
];
const RETURN_ESTIMATES = [
  ["under5", "<5 Mins", 5],
  ["about10", "~10 Minutes", 10],
  ["about15", "~15 Minutes", 15],
  ["over20", ">20 Minutes", 20],
];

function hallReasonLabel(reason) {
  return HALL_REASONS.find(([id]) => id === reason)?.[1] || "Other";
}

function coursePasses(course) {
  return Array.isArray(course?.passes) ? course.passes : [];
}

function passesForStudent(course, studentId) {
  return coursePasses(course).filter((pass) => pass.studentId === studentId);
}

function isoPlusDays(iso, days) {
  const [year, month, day] = String(iso || "").split("-").map(Number);
  if (!year || !month || !day) return "";
  const date = new Date(year, month - 1, day + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function passSpan(pass, now = Date.now()) {
  const start = Date.parse(pass?.outAt);
  const end = pass?.inAt ? Date.parse(pass.inAt) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;
  return end - start;
}

function formatStay(ms) {
  const seconds = Math.max(0, Math.round(Number(ms) / 1000));
  if (seconds < 60) return t("{count} sec", { count: seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("{count} min", { count: minutes });
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? t("{hours} h {minutes} min", { hours, minutes: rest }) : t("{hours} h", { hours });
}

function shortStay(outAt, endAt) {
  const seconds = Math.max(0, Math.round(passSpan({ outAt, inAt: endAt || "" }) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function clockTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(getLang() === "fr" ? "fr-CA" : "en-CA", { hour: "numeric", minute: "2-digit" });
}

function passStayLabel(pass) {
  const estimate = RETURN_ESTIMATES.find(([id]) => id === pass?.estimate);
  if (estimate) return estimate[1];
  return formatStay(passSpan(pass));
}

function passLine(pass) {
  const left = clockTime(pass.outAt);
  if (!pass.inAt) return t("Out since {time}", { time: left });
  return t("{left} to {back} · {stay}", { left, back: clockTime(pass.inAt), stay: t(passStayLabel(pass)) });
}

function hallTotals(passes) {
  const byReason = { bathroom: 0, administrative: 0, other: 0 };
  let span = 0;
  for (const pass of passes) {
    if (byReason[pass.reason] != null) byReason[pass.reason] += 1;
    span += passSpan(pass);
  }
  return { count: passes.length, byReason, span };
}

function hallReasonBits(byReason) {
  return HALL_REASONS
    .filter(([id]) => byReason[id])
    .map(([id, label]) => t(`${label} {count}`, { count: byReason[id] }));
}

function hourOfDayLabel(hour) {
  if (getLang() === "fr") return new Intl.DateTimeFormat("fr-CA", { hour: "numeric" }).format(new Date(2026, 0, 1, hour, 0, 0));
  const suffix = hour < 12 ? "AM" : "PM";
  return `${hour % 12 || 12} ${suffix}`;
}

function usualOutHour(passes) {
  const byHour = new Map();
  for (const pass of passes) {
    const start = Date.parse(pass?.outAt);
    if (!Number.isFinite(start)) continue;
    const hour = new Date(start).getHours();
    const bucket = byHour.get(hour) || { count: 0, span: 0 };
    bucket.count += 1;
    bucket.span += passSpan(pass);
    byHour.set(hour, bucket);
  }
  let usual = null;
  for (const [hour, bucket] of byHour) {
    const ahead = !usual
      || bucket.count > usual.count
      || (bucket.count === usual.count && bucket.span > usual.span)
      || (bucket.count === usual.count && bucket.span === usual.span && hour < usual.hour);
    if (ahead) usual = { hour, count: bucket.count, span: bucket.span };
  }
  return usual ? usual.hour : null;
}

function usualWeekday(passes) {
  const counts = new Map();
  for (const pass of passes) {
    const [year, month, day] = String(pass.date || "").split("-").map(Number);
    if (!year || !month || !day) continue;
    const name = new Intl.DateTimeFormat(getLang() === "fr" ? "fr-CA" : "en-CA", { weekday: "long" }).format(new Date(year, month - 1, day));
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  let usual = null;
  for (const [name, count] of counts) {
    if (!usual || count > usual.count) usual = { name, count };
  }
  return usual;
}

function outPatternLine(passes) {
  if (!passes.length) return "";
  const totals = hallTotals(passes);
  const days = new Set(passes.map((pass) => pass.date).filter(Boolean)).size;
  const hour = usualOutHour(passes);
  const weekday = passes.length > 1 ? usualWeekday(passes) : null;
  let reason = null;
  for (const [id, label] of HALL_REASONS) {
    const count = totals.byReason[id] || 0;
    if (count && (!reason || count > reason.count)) reason = { label, count };
  }
  const sentences = [];
  if (hour != null) sentences.push(t("Most often leaves around {hour}.", { hour: hourOfDayLabel(hour) }));
  if (weekday && weekday.count > 1) sentences.push(t("Most often on {day}.", { day: weekday.name }));
  if (reason && reason.count > 1) sentences.push(t("Most often for {reason}.", { reason: t(reason.label) }));
  if (days) sentences.push(t("Average {time} on days with a trip.", { time: formatStay(totals.span / days) }));
  return sentences.join(" ");
}

function outTimeTable(course, studentId) {
  const passes = passesForStudent(course, studentId);
  const totals = hallTotals(passes);
  const days = new Set(passes.map((pass) => pass.date).filter(Boolean)).size;
  const time = totals.count ? formatStay(totals.span) : t("{count} min", { count: 0 });
  const average = days ? formatStay(totals.span / days) : "—";
  const hour = usualOutHour(passes);
  const hourText = hour == null ? "—" : hourOfDayLabel(hour);
  const timeTitle = t("Total time out of class: {time}", { time });
  const daysTitle = t(days === 1 ? "{count} day with time out of class" : "{count} days with time out of class", { count: days });
  const averageTitle = days ? t("Average {time} on days with time out of class", { time: average }) : t("No average yet");
  const hourTitle = hour == null ? t("No usual hour out of class") : t("Most often out at {hour}", { hour: hourText });
  const label = t("Out of class: {time} total, {days} days, average {average}, most often {hour}", { time, days, average, hour: hourText });
  const cells = [
    ["Total", time, timeTitle],
    ["Days", String(days), daysTitle],
    ["Avg", average, averageTitle],
    ["Common", hourText, hourTitle],
  ].map(([heading, value, title]) => `<td title="${esc(title)}"><span>${esc(t(heading))}</span><strong>${esc(value)}</strong></td>`).join("");
  return `<div class="out-time"><table aria-label="${esc(label)}"><tr>${cells}</tr></table></div>`;
}

function hallRosterLine(course, studentId) {
  const passes = passesForStudent(course, studentId);
  if (!passes.length) return "";
  const totals = hallTotals(passes);
  const open = passes.some((pass) => !pass.inAt);
  const line = t(totals.count === 1 ? "{count} time out of class · {time}" : "{count} times out of class · {time}", {
    count: totals.count,
    time: formatStay(totals.span),
  });
  return open ? `${line}${t(" · out now")}` : line;
}

function hallTile(course, student, weekStart) {
  const passes = passesForStudent(course, student.id);
  const open = passes.find((pass) => !pass.inAt);
  const weekEnd = isoPlusDays(weekStart, 7);
  const weekly = weekEnd ? passes.filter((pass) => pass.date >= weekStart && pass.date < weekEnd).length : passes.length;
  const total = passes.length;
  const extra = open ? t(", out for {reason}", { reason: t(hallReasonLabel(open.reason)) }) : "";
  const label = t("{name}, {weekly} this week, {total} total{extra}", { name: studentName(student), weekly, total, extra });
  const weekMark = open
    ? `<span class="tile-count week" data-out-at="${esc(open.outAt)}">${esc(shortStay(open.outAt))}</span>`
    : `<span class="tile-count week" aria-hidden="true">${weekly}</span>`;
  const tip = `${studentName(student)}${open ? ` · ${t(hallReasonLabel(open.reason))}` : ""}`;
  return `<div class="tile${open ? " is-out" : ""}" data-student="${esc(student.id)}">${weekMark}<span class="tile-count total" aria-hidden="true">${total}</span><button type="button" data-action="hall-toggle" data-student="${esc(student.id)}" aria-pressed="${open ? "true" : "false"}" aria-label="${esc(label)}"><strong>${esc(studentFirstName(student))}</strong></button><span class="tile-tip" role="tooltip">${esc(tip)}</span></div>`;
}

function hallList(course, weekStart) {
  const weekEnd = isoPlusDays(weekStart, 7);
  const rows = listViewStudents(course).map((student) => {
    const passes = passesForStudent(course, student.id);
    const open = passes.find((pass) => !pass.inAt);
    const weekly = weekEnd ? passes.filter((pass) => pass.date >= weekStart && pass.date < weekEnd).length : passes.length;
    const detail = open
      ? `${esc(t(hallReasonLabel(open.reason)))} · <span data-out-at="${esc(open.outAt)}">${esc(shortStay(open.outAt))}</span>`
      : esc(t("{weekly} this week, {total} total", { weekly, total: passes.length }));
    return `<button type="button" class="hall-row${open ? " is-out" : ""}" data-action="hall-toggle" data-student="${esc(student.id)}" aria-pressed="${open ? "true" : "false"}"><strong>${esc(studentName(student))}</strong><span>${detail}</span></button>`;
  }).join("");
  return `<div class="hall-list">${rows}</div>`;
}

function hallCountLine(passes) {
  const totals = hallTotals(passes);
  const open = passes.some((pass) => !pass.inAt);
  const line = t(totals.count === 1 ? "{count} time · {time}" : "{count} times · {time}", {
    count: totals.count,
    time: formatStay(totals.span),
  });
  return open ? `${line} · ${t("out now")}` : line;
}

function dayOutLabel(day, totals) {
  if (!totals.count) return t("{day}, no time out of class", { day });
  return t(totals.count === 1 ? "{day}, {count} time, {time}" : "{day}, {count} times, {time}", {
    day,
    count: totals.count,
    time: formatStay(totals.span),
  });
}

function hallRecordSection(course, student) {
  const passes = [...passesForStudent(course, student.id)].sort((a, b) => b.outAt.localeCompare(a.outAt));
  const open = passes.find((pass) => !pass.inAt);
  const totals = hallTotals(passes);
  const bits = hallReasonBits(totals.byReason);
  const summary = passes.length
    ? `${hallCountLine(passes)}${bits.length ? ` · ${bits.join(" · ")}` : ""}`
    : t("No out-of-class records yet.");
  const pattern = outPatternLine(passes);
  const current = open ? `<p>${esc(t("Currently out: {reason}, since {time}.", { reason: t(hallReasonLabel(open.reason)), time: clockTime(open.outAt) }))}</p>` : "";
  const rows = passes.map((pass) => `<li class="hall-pass"><p>${esc(formatDate(pass.date))} · ${esc(t(hallReasonLabel(pass.reason)))} · ${esc(passLine(pass))}</p><button type="button" class="trash-button" data-action="delete-pass" data-pass="${esc(pass.id)}" aria-label="${esc(t("Delete"))}">${trashIcon()}</button></li>`).join("");
  const list = rows ? `<ul class="hall-passes">${rows}</ul>` : "";
  return `<section class="panel"><h2>${esc(t("Out of Class"))}</h2><p>${esc(summary)}</p>${pattern ? `<p class="sub">${esc(pattern)}</p>` : ""}${current}${list}</section>`;
}

function hallReportBlock(course, student) {
  const passes = [...passesForStudent(course, student.id)].sort((a, b) => a.outAt.localeCompare(b.outAt));
  if (!passes.length) return "";
  const totals = hallTotals(passes);
  const bits = hallReasonBits(totals.byReason);
  const days = new Set(passes.map((pass) => pass.date).filter(Boolean)).size;
  const hour = usualOutHour(passes);
  const stats = t("Out of class: {time} total, {days} days, average {average}, most often {hour}", {
    time: formatStay(totals.span),
    days,
    average: days ? formatStay(totals.span / days) : "—",
    hour: hour == null ? "—" : hourOfDayLabel(hour),
  });
  const pattern = outPatternLine(passes);
  const rows = passes.map((pass) => `<tr><td>${esc(formatDate(pass.date))}</td><td>${esc(t(hallReasonLabel(pass.reason)))}</td><td>${esc(clockTime(pass.outAt))}</td><td>${esc(pass.inAt ? clockTime(pass.inAt) : t("Still out"))}</td><td>${esc(t(passStayLabel(pass)))}</td></tr>`).join("");
  return `<h2>${esc(t("Out of Class"))}</h2><p>${esc(t(totals.count === 1 ? "{count} time · {time}" : "{count} times · {time}", { count: totals.count, time: formatStay(totals.span) }))}${bits.length ? ` ${esc(bits.join(" · "))}.` : ""}</p><p>${esc(stats)}</p>${pattern ? `<p>${esc(pattern)}</p>` : ""}<table class="report-table"><thead><tr><th>${esc(t("Date"))}</th><th>${esc(t("Reason"))}</th><th>${esc(t("Left"))}</th><th>${esc(t("Returned"))}</th><th>${esc(t("Time out"))}</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function nearestReturnMinutes(ms) {
  const minutes = Math.max(0, Number(ms) || 0) / 60000;
  const snapped = Math.round(minutes / 5) * 5;
  return Math.min(90, Math.max(5, snapped));
}

function returnMinuteValue() {
  const raw = Number(document.getElementById("return-minutes")?.value);
  const snapped = Math.round((Number.isFinite(raw) ? raw : 5) / 5) * 5;
  return Math.min(90, Math.max(5, snapped));
}

function chooseReturnEstimate(name, elapsedMs) {
  const preset = nearestReturnMinutes(elapsedMs);
  const timedLabel = formatStay(elapsedMs);
  const presetLabel = t("{count} min", { count: preset });
  const slider = `<div class="return-custom"><label class="field">${esc(t("Minutes"))}<input id="return-minutes" type="range" min="5" max="90" step="5" value="${preset}" dir="ltr" aria-label="${esc(t("Minutes"))}" aria-valuetext="${esc(presetLabel)}" /></label><span class="percent-now" id="return-minutes-now">${esc(presetLabel)}</span></div>`;
  const adjusted = `<button class="primary" value="custom" type="submit">${esc(t("Use adjusted time."))}</button>`;
  const timed = `<button class="primary return-timed" value="timed" type="submit"><strong>${esc(timedLabel)}</strong><span>${esc(t("Use timed value."))}</span></button>`;
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Adjust the return time?"))}</h2><p>${esc(t("{name} is back. The timer has stopped. Use that time, or adjust it.", { name }))}</p><menu class="stack-menu">${slider}${adjusted}${timed}<button class="danger" value="drop" type="submit">${esc(t("Cancel This Entry"))}</button></menu></form>`;
  const minutes = modalEl.querySelector("#return-minutes");
  const readout = modalEl.querySelector("#return-minutes-now");
  let pickedMinutes = preset;
  const rememberMinutes = () => {
    pickedMinutes = returnMinuteValue();
    const label = t("{count} min", { count: pickedMinutes });
    if (readout) readout.textContent = label;
    minutes?.setAttribute("aria-valuetext", label);
  };
  minutes?.addEventListener("input", rememberMinutes);
  minutes?.addEventListener("change", rememberMinutes);
  modalEl.showModal();
  return new Promise((resolve) => {
    let choice = "";
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        if (button.value === "custom") {
          rememberMinutes();
          choice = `custom:${pickedMinutes}`;
          return;
        }
        if (button.value === "timed" || button.value === "drop") choice = button.value;
      });
    });
    modalEl.addEventListener("close", () => {
      const value = choice || modalEl.returnValue;
      if (value === "custom") {
        resolve(`custom:${pickedMinutes}`);
        return;
      }
      resolve(/^custom:\d+$/.test(value) || value === "timed" || value === "drop" ? value : "");
    }, { once: true });
  });
}

function liveHallPass(courseId, passId) {
  const course = courseById(courseId);
  const pass = course?.passes?.find((item) => item.id === passId);
  return pass ? { course, pass } : null;
}

function finishHallReturn(course, pass, student, choice, stoppedAt = "") {
  const live = liveHallPass(course?.id, pass?.id) || { course, pass };
  course = live.course;
  pass = live.pass;
  if (!course || !pass) return;
  if (choice === "drop") {
    course.deletedPassIds = [...new Set([...(course.deletedPassIds || []), pass.id])];
    course.passes = coursePasses(course).filter((item) => item.id !== pass.id);
    persist();
    showToast("Out-of-class entry cancelled.");
    render();
    return;
  }
  const custom = /^custom:(\d+)$/.exec(choice || "");
  const estimate = RETURN_ESTIMATES.find(([id]) => id === choice);
  if (custom) {
    pass.estimate = "";
    pass.inAt = new Date(Date.parse(pass.outAt) + Number(custom[1]) * 60000).toISOString();
  } else if (estimate) {
    pass.estimate = "";
    pass.inAt = new Date(Date.parse(pass.outAt) + estimate[2] * 60000).toISOString();
  } else if (choice === "timed" || choice === "now") {
    pass.estimate = "";
    const frozen = Date.parse(stoppedAt || pass.inAt);
    pass.inAt = Number.isFinite(frozen) ? new Date(frozen).toISOString() : new Date().toISOString();
  } else {
    return;
  }
  persist();
  showToast("{name} is back. {time} out of class.", { name: studentFirstName(student), time: t(passStayLabel(pass)) });
  render();
}

async function toggleHall(course, studentId) {
  const student = studentById(course, studentId);
  if (!student) return;
  if (!Array.isArray(course.passes)) course.passes = [];
  const open = course.passes.find((pass) => pass.studentId === studentId && !pass.inAt);
  if (open) {
    const stoppedAt = new Date().toISOString();
    const courseId = course.id;
    const passId = open.id;
    const stopping = liveHallPass(courseId, passId);
    if (!stopping) return;
    stopping.pass.inAt = stoppedAt;
    stopping.pass.estimate = "";
    persist();
    render();
    const elapsed = passSpan(stopping.pass);
    const choice = await chooseReturnEstimate(studentFirstName(student), elapsed);
    const pending = liveHallPass(courseId, passId);
    if (!pending) return;
    if (!choice) {
      pending.pass.inAt = "";
      persist();
      render();
      return;
    }
    finishHallReturn(pending.course, pending.pass, student, choice, stoppedAt);
    return;
  } else {
    const reason = HALL_REASONS.some(([id]) => id === ui.hallReason) ? ui.hallReason : "bathroom";
    ui.hallReason = reason;
    course.passes.push({
      id: uid("out"),
      studentId,
      reason,
      date: todayISO(),
      outAt: new Date().toISOString(),
      inAt: "",
    });
    persist();
    showToast("{name} left the class. {reason}.", { name: studentFirstName(student), reason: t(hallReasonLabel(reason)) });
  }
  render();
}

const HALL_PROMPT_WAIT = 20 * 60 * 1000;
const hallPrompted = new Map();
let hallWatch = 0;
let hallPromptBusy = false;
let guideSettled = false;

function openPassRows() {
  const rows = [];
  for (const course of db.courses || []) {
    for (const pass of coursePasses(course)) {
      if (pass.inAt) continue;
      const student = studentById(course, pass.studentId);
      if (!student) continue;
      rows.push({ course, pass, student });
    }
  }
  return rows;
}

function outBar(route) {
  const rows = openPassRows().filter((row) => route?.name !== "hall" || row.course.id !== route.courseId);
  if (!rows.length) return "";
  const chips = rows.map(({ course, pass, student }) => {
    const other = course.id !== route?.courseId;
    const label = t("{name} is out of {class} for {reason}, {time}", {
      name: studentName(student),
      class: course.code || course.name,
      reason: t(hallReasonLabel(pass.reason)),
      time: shortStay(pass.outAt),
    });
    return `<button type="button" class="out-chip is-out" data-action="show-out" data-course="${esc(course.id)}" aria-label="${esc(label)}"><strong>${esc(studentName(student))}</strong><span>${esc(t(hallReasonLabel(pass.reason)))}</span>${other ? `<span>${esc(course.code || course.name)}</span>` : ""}<span data-out-at="${esc(pass.outAt)}">${esc(shortStay(pass.outAt))}</span></button>`;
  }).join("");
  return `<div class="out-bar" role="status" aria-label="${esc(t("Students out of class"))}">${chips}</div>`;
}

function refreshOutClocks() {
  document.querySelectorAll("[data-out-at]").forEach((node) => {
    node.textContent = shortStay(node.dataset.outAt);
  });
}

function ensureHallWatch() {
  refreshOutClocks();
  if (!openPassRows().length) {
    clearInterval(hallWatch);
    hallWatch = 0;
    return;
  }
  if (!hallWatch) hallWatch = setInterval(tickHallWatch, 1000);
  tickHallWatch();
}

function tickHallWatch() {
  const rows = openPassRows();
  refreshOutClocks();
  if (!rows.length) {
    clearInterval(hallWatch);
    hallWatch = 0;
    return;
  }
  if (hallPromptBusy || modalEl.open || !guideSettled) return;
  const now = Date.now();
  const due = rows.find(({ pass }) => {
    const elapsed = now - Date.parse(pass.outAt);
    if (elapsed < HALL_PROMPT_WAIT) return false;
    const asked = hallPrompted.get(pass.id) || 0;
    return now - asked >= HALL_PROMPT_WAIT;
  });
  if (!due) return;
  hallPromptBusy = true;
  hallPrompted.set(due.pass.id, now);
  askIfStillOut(due).finally(() => {
    hallPromptBusy = false;
  });
}

function askIfStillOut({ course, pass, student }) {
  const name = studentName(student);
  const time = formatStay(passSpan(pass));
  const reason = t(hallReasonLabel(pass.reason));
  const className = course.code || course.name;
  const options = RETURN_ESTIMATES.map(([id, label]) => `<button class="primary" value="${id}" type="submit">${esc(t(label))}</button>`).join("");
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Is {name} still out?", { name }))}</h2><p>${esc(t("{name} has been out of {class} for {time}. {reason}.", { name, class: className, time, reason }))}</p><p>${esc(t("If they are back, choose how long they were gone."))}</p><menu class="stack-menu"><button class="ghost" value="still" type="submit">${esc(t("Still out"))}</button>${options}<button class="danger" value="now" type="submit">${esc(t("It's Accurate."))}</button></menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    let choice = "";
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        choice = button.value;
      });
    });
    modalEl.addEventListener("close", () => {
      const value = choice || modalEl.returnValue;
      const keepOpen = !value || value === "still";
      if (!keepOpen && !pass.inAt && (value === "now" || RETURN_ESTIMATES.some(([id]) => id === value))) finishHallReturn(course, pass, student, value);
      resolve(value);
    }, { once: true });
  });
}

function trashIcon() {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 3.5h6l.7 1.5H20v2H4v-2h4.3L9 3.5zM6.2 9h11.6l-.8 11.2a1.5 1.5 0 0 1-1.5 1.3H8.5a1.5 1.5 0 0 1-1.5-1.3L6.2 9z"/></svg>`;
}

function hallReasonIcon(id) {
  const paths = {
    bathroom: `<circle cx="12" cy="7" r="3.1" fill="currentColor"/><path fill="currentColor" d="M6.2 20.5v-1c0-3 2.5-5.1 5.8-5.1s5.8 2.1 5.8 5.1v1H6.2z"/>`,
    administrative: `<path fill="currentColor" d="M8 3.5h8a1.5 1.5 0 0 1 1.5 1.5h.8A1.7 1.7 0 0 1 20 6.7v12.1a1.7 1.7 0 0 1-1.7 1.7H5.7A1.7 1.7 0 0 1 4 18.8V6.7A1.7 1.7 0 0 1 5.7 5h.8A1.5 1.5 0 0 1 8 3.5zm.4 1.6v1.2h7.2V5.1H8.4zM7.2 9.2h9.6v1.6H7.2V9.2zm0 3.4h9.6V14H7.2v-1.4zm0 3.3h6.2v1.6H7.2v-1.6z"/>`,
    other: `<circle cx="6" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="18" cy="12" r="1.8" fill="currentColor"/>`,
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[id] || paths.other}</svg>`;
}

function hallReasonButtons() {
  const reason = HALL_REASONS.some(([id]) => id === ui.hallReason) ? ui.hallReason : "bathroom";
  ui.hallReason = reason;
  return `<div class="hall-reasons" role="group" aria-label="${esc(t("Reason"))}">${HALL_REASONS.map(([id, label]) => `<button type="button" class="hall-reason" data-action="hall-reason" data-reason="${id}" aria-pressed="${id === reason ? "true" : "false"}" aria-label="${esc(t(label))}" title="${esc(t(label))}">${hallReasonIcon(id)}</button>`).join("")}</div>`;
}

function renderHall(course) {
  const layout = seatLayout(course);
  const weekStart = weekStartFor(course);
  const today = todayISO();
  const grouped = new Map();
  for (const pass of coursePasses(course)) {
    if (pass.date !== today && pass.inAt) continue;
    if (!grouped.has(pass.studentId)) grouped.set(pass.studentId, []);
    grouped.get(pass.studentId).push(pass);
  }
  const logRows = listViewStudents(course).filter((student) => grouped.has(student.id));
  const log = logRows.length
    ? `<div class="hall-log">${logRows.map((student) => {
        const passes = [...grouped.get(student.id)].sort((a, b) => b.outAt.localeCompare(a.outAt));
        const rows = passes.map((pass) => `<li class="hall-pass"><p>${esc(t(hallReasonLabel(pass.reason)))} · ${esc(passLine(pass))}</p><button type="button" class="trash-button" data-action="delete-pass" data-pass="${esc(pass.id)}" aria-label="${esc(t("Delete"))}">${trashIcon()}</button></li>`).join("");
        return `<details class="hall-fold" data-hall-log="${esc(student.id)}"${ui.hallLogOpen[student.id] ? " open" : ""}><summary><p><strong>${esc(studentName(student))}</strong> · ${esc(hallCountLine(passes))}</p></summary><ul class="hall-passes">${rows}</ul></details>`;
      }).join("")}</div>`
    : `<p class="sub">${esc(t("No out-of-class records yet."))}</p>`;
  return `<div class="stack class-page">
    ${sampleBanner(course)}
    ${seatPlanPanel(course, { hall: true, layout, weekStart })}
    <section class="panel"><h2>${esc(t("Today"))}</h2>${log}</section>
  </div>`;
}

function enteredToday(course, studentId, today) {
  return course.entries.some((entry) => entry.studentId === studentId && entry.date === today);
}

function todayMark(done) {
  return `<span class="today-mark${done ? " is-done" : ""}" aria-hidden="true"></span>`;
}

function seatPlanPanel(course, { picking = false, hall = false, layout, target, weekStart }) {
  const picked = new Set(picking ? (ui.multi?.ids || []) : []);
  const today = todayISO();
  const tiles = layout.cells
    .map((student) => {
      if (!student) return `<div class="tile is-empty" aria-hidden="true"></div>`;
      if (hall) return hallTile(course, student, weekStart);
      const weekly = weeklyEntryCount(course, student.id, weekStart);
      const dailyCount = dailyEntryCount(course, student.id, today);
      const dailyTarget = Number(course.dailyTarget) || 0;
      const total = course.entries.filter((entry) => entry.studentId === student.id && !isBehaviourEntry(entry)).length;
      const done = enteredToday(course, student.id, today);
      const out = studentIsOut(course, student.id);
      const lagging = (dailyTarget > 0 && dailyCount < dailyTarget) || (target > 0 && weekly < target);
      const met = (dailyTarget > 0 || target > 0) && !lagging;
      const tone = met ? "is-met" : lagging ? "is-short" : "";
      const progress = target ? t(", {weekly} of {target} observations toward the weekly goal", { weekly, target }) : "";
      const dailyProgress = dailyTarget ? t(", {daily} of {target} observations today", { daily: dailyCount, target: dailyTarget }) : "";
      const chosen = picked.has(student.id);
      const extra = `${progress}${dailyProgress}${t(done ? ", entry saved today" : ", no entry today")}${lagging ? t(", behind the observation goal") : ""}${out ? t(", out of class") : ""}${picking ? t(chosen ? ", selected" : ", not selected") : ""}`;
      const label = t("{name}, {weekly} this week, {total} total{extra}", { name: studentName(student), weekly, total, extra });
      const face = picking
        ? `<button type="button" data-action="toggle-multi-student" data-student="${esc(student.id)}" aria-pressed="${chosen ? "true" : "false"}" aria-label="${esc(label)}"><strong>${esc(studentFirstName(student))}</strong></button>`
        : `<button type="button" data-action="quick-entry" data-student="${esc(student.id)}" aria-label="${esc(label)}"><strong>${esc(studentFirstName(student))}</strong></button>`;
      return `<div class="tile ${tone}${out ? " is-out" : ""}${chosen ? " is-picked" : ""}" data-student="${esc(student.id)}"><span class="tile-count week" aria-hidden="true">${weekly}</span><span class="tile-count total" aria-hidden="true">${total}</span>${face}${todayMark(done)}<span class="tile-tip" role="tooltip">${esc(studentName(student))}</span></div>`;
    })
    .join("");
  const listView = ui.studentView === "list";
  const studentOptions = listViewStudents(course)
    .map((student) => {
      const name = studentName(student);
      const label = ui.sortFewest ? `${name} · ${studentEntryCount(course, student.id)}` : name;
      return `<option value="${esc(student.id)}">${esc(label)}</option>`;
    })
    .join("");
  const seatNote = [
    hall ? t("Tap a student to sign them out. Tap again when they return.") : "",
    course.seatLocked ? "" : t("Drag tiles to rearrange them."),
    hall ? "" : t("A check in the bottom right means an entry was saved for that student today. An empty square means none yet today."),
  ].filter(Boolean).join(" ");
  const addStudents = `<button type="button" class="primary add-students" data-action="add-students">${esc(t("Add Students"))}</button>`;
  const tileBlock = course.students.length
    ? `<div class="floor-slot"><div class="floor-fit" style="--cols:${layout.columns};--rows:${layout.rows}"><div class="floor">${tiles}</div></div></div>${seatNote ? `<p class="sub seat-note">${seatNote}</p>` : ""}`
    : addStudents;
  const pickButtons = picking ? `<button type="button" class="ghost" data-action="multi-all">${esc(t("Select All"))}</button><button type="button" class="ghost" data-action="multi-clear">${esc(t("Clear"))}</button>` : "";
  const seatControls = hall
    ? ""
    : `<div class="row seats-row">
        <label class="field">${esc(t("Cols"))}<input id="seat-columns" type="number" min="2" max="8" value="${layout.columns}" ${course.seatLocked ? "disabled" : ""} /></label>
        <label class="field">${esc(t("Rows"))}<input id="seat-rows" type="number" min="1" max="8" value="${layout.rows}" ${course.seatLocked ? "disabled" : ""} /></label>
        ${pickButtons}
      </div>`;
  const levelSubmit = picking ? `<button type="button" class="primary full-button" data-action="multi-review">${esc(t("Submit Entries"))}</button>` : "";
  const sortControl = picking ? "" : `<label class="check fewest-sort"><input id="sort-fewest" type="checkbox" ${ui.sortFewest ? "checked" : ""} /> ${esc(t("Sort List Fewest Entries First"))}</label>`;
  const listed = picking ? seatedStudents(course) : listViewStudents(course);
  const listTools = sortControl || pickButtons ? `<div class="row seats-row">${sortControl}${pickButtons}</div>` : "";
  const listBody = hall
    ? hallList(course, weekStart)
    : `${listTools}
          ${picking
            ? `<div class="multi-checks" role="group" aria-label="${esc(t("Students for this entry"))}">${listed.map((student) => {
                const name = studentName(student);
                const chosen = picked.has(student.id);
                return `<label class="check multi-check"><input type="checkbox" data-action="toggle-multi-student" data-student="${esc(student.id)}" ${chosen ? "checked" : ""} /> ${esc(name)}</label>`;
              }).join("")}</div>`
            : `<label class="field">${esc(t("Student"))}<select id="student-list-pick"><option value="">${esc(t("Choose A Student"))}</option>${studentOptions}</select></label>`}`;
  return `<section class="panel seat-plan${hall ? " is-hall" : ""}${course.seatLocked ? " is-locked" : ""}${picking ? " is-multi" : ""}">
      <div class="panel-head">
        <h2>${esc(t("STUDENTS"))}</h2>
        <div class="panel-actions">
          ${seatLockButton(course.seatLocked)}
          <button type="button" class="ghost" data-action="toggle-student-view">${esc(t(listView ? "TILE VIEW" : "LIST VIEW"))}</button>
        </div>
      </div>
      ${hall ? hallReasonButtons() : ""}
      ${listView
        ? (course.students.length ? `${listBody}${levelSubmit}` : addStudents)
        : `${tileBlock}${seatControls}${levelSubmit}`}
    </section>`;
}

function renderClass(course) {
  const mode = ui.entryMode === "multi" ? "multi" : "single";
  const layout = seatLayout(course);
  const target = Number(course.weeklyTarget) || 0;
  const dailyTarget = Number(course.dailyTarget) || 0;
  const weekStart = weekStartFor(course);
  if (mode === "multi" && !ui.multi) ui.multi = { kind: "observation", level: null, percent: null, ids: [], note: "" };
  const seatPlan = seatPlanPanel(course, { picking: mode === "multi", layout, target, weekStart });
  const addStudents = `<button type="button" class="primary add-students" data-action="add-students">${esc(t("Add Students"))}</button>`;
  const details = `<section class="panel entry-panel${mode === "multi" ? " is-multi" : ""}">
      <h2>${esc(t("NEW ENTRY DETAILS"))}</h2>
      ${course.students.length ? entryDetailsFields(course) : addStudents}
    </section>`;
  const goals = `<section class="panel week-plan">
      <h2>${esc(t("DATA COLLECTION GOALS"))}</h2>
      <label class="field week-date">${esc(t("Week Of"))}<input id="week-start" type="date" value="${esc(weekStart)}" /></label>
      <div class="goal-block">
        <p class="goal-label" id="daily-goal-label">${esc(t("Each day"))}</p>
        <div class="goal-picks" role="group" aria-labelledby="daily-goal-label">
          ${[0, 1, 2, 3, 4, 5].map((count) => `<button type="button" class="goal-pick${count === dailyTarget ? " is-selected" : ""}" data-action="set-daily" data-count="${count}" aria-pressed="${count === dailyTarget ? "true" : "false"}">${count}</button>`).join("")}
        </div>
      </div>
      <div class="goal-block">
        <p class="goal-label" id="weekly-goal-label">${esc(t("This week"))}</p>
        <div class="goal-picks" role="group" aria-labelledby="weekly-goal-label">
          ${[0, 1, 2, 3, 4, 5].map((count) => `<button type="button" class="goal-pick${count === target ? " is-selected" : ""}" data-action="set-weekly" data-count="${count}" aria-pressed="${count === target ? "true" : "false"}">${count}</button>`).join("")}
        </div>
      </div>
      <p class="week-note">${esc(goalNote(dailyTarget, target))}</p>
    </section>`;
  const body = `${seatPlan}${details}${goals}`;
  return `<div class="stack class-page">
    ${sampleBanner(course)}
    <div class="entry-switch">
      ${entryModeTabs(mode)}
      <div class="entry-mode-body">${body}</div>
    </div>
  </div>`;
}

function percentSlider({ id, min, max, value, disabled, attrs = "", readoutId = "", readout = "" }) {
  const low = Number(min);
  const high = Number(max);
  return `<div class="percent-row"><label class="field">${esc(t("Percentage"))}<input id="${id}" ${attrs} dir="ltr" type="range" min="${low}" max="${high}" step="1" value="${value}" ${disabled ? "disabled" : ""} aria-label="${esc(t("Percentage"))}" /></label><span class="percent-now"${readoutId ? ` id="${readoutId}"` : ""}>${esc(readout)}</span></div>`;
}

function studentFirstName(student) {
  return (student?.preferredName || student?.firstName || "").trim() || t("Student");
}

function classEntrySource(course) {
  const behaviourFocusId = knownBehaviour(course, ui.behaviourFocus[course.id]) ? ui.behaviourFocus[course.id] : "";
  const skillFocusId = !behaviourFocusId && knownSkill(course, ui.skillFocus[course.id]) ? ui.skillFocus[course.id] : "";
  const focusId = behaviourFocusId || skillFocusId ? "" : (ui.focus[course.id] || "");
  const draft = classDraft(course.id);
  const customField = document.getElementById("class-custom-expectation");
  if (customField) draft.text = customField.value;
  const useBehaviour = Boolean(behaviourFocusId);
  const useSkill = Boolean(skillFocusId);
  const useCustom = !useBehaviour && !useSkill && focusId === "custom";
  const found = useBehaviour || useSkill || useCustom ? null : knownExpectation(course, focusId);
  const level = levelById(ui.multi?.level);
  let percent = Number(ui.multi?.percent);
  if (!level) percent = 75;
  else if (!Number.isFinite(percent)) percent = level.midpoint;
  else percent = Math.min(level.max, Math.max(level.min, Math.round(percent)));
  return {
    date: ui.date,
    kind: ui.multi?.kind || "observation",
    record: useBehaviour ? "behaviour" : useSkill ? "skill" : "assessment",
    expectationId: useBehaviour ? behaviourFocusId : useSkill ? skillFocusId : useCustom ? "custom" : found ? focusId : null,
    customText: useCustom ? draft.text : (isUserExpectation(found) ? (found.detail || found.label || "") : ""),
    saveCustom: useCustom ? draft.saveCustom : true,
    level: level ? level.id : null,
    percent,
    touched: Boolean(level),
    note: String(ui.multi?.note || "").trim(),
    photo: "",
    audio: "",
    entryId: null,
    studentId: "",
  };
}

function entryPreview(course, source) {
  const behaviourEntry = source.record === "behaviour";
  const skillEntry = source.record === "skill";
  let label = "";
  if (behaviourEntry) label = knownBehaviour(course, source.expectationId)?.label || "Behaviour";
  else if (skillEntry) label = knownSkill(course, source.expectationId)?.label || "Learning Skill";
  else if (source.expectationId === "custom") label = source.customText.trim();
  else {
    const found = knownExpectation(course, source.expectationId);
    label = expectationDescription(found?.detail) || found?.label || "";
  }
  const level = levelById(source.level);
  const topic = sessionOn(course, source.date)?.topic || "";
  return { behaviourEntry, label, level, topic };
}

function sampleBanner(course) {
  if (!course.sample) return "";
  return `<aside class="banner"><p><strong>${esc(t("Sample class."))}</strong> ${esc(t("The students are fictional. Remove it before you record a real class on this device."))}</p><button type="button" class="ghost noprint" data-action="delete-course">${esc(t("Remove Sample"))}</button></aside>`;
}

function evidenceRecord(course, entry) {
  if (isBehaviourEntry(entry)) return "behaviour";
  if (entry?.record === "skill" || knownSkill(course, entry?.expectationId)) return "skill";
  return "curriculum";
}

function evidenceLevelCounts(entries) {
  const byLevel = { 4: 0, 3: 0, 2: 0, 1: 0, 0: 0 };
  const counts = { conversation: 0, observation: 0 };
  for (const entry of entries) {
    if (byLevel[entry.level] != null) byLevel[entry.level] += 1;
    if (counts[entry.kind] != null) counts[entry.kind] += 1;
  }
  return { byLevel, counts };
}

function expectationGroups(entries) {
  const grouped = new Map();
  for (const entry of entries) {
    const key = entry.expectationId || `custom:${entry.expectationLabel}`;
    if (!grouped.has(key)) grouped.set(key, { label: entry.expectationLabel || "Expectation", count: 0 });
    const bucket = grouped.get(key);
    bucket.count += 1;
    if (entry.expectationLabel) bucket.label = entry.expectationLabel;
  }
  return [...grouped.values()];
}

function evidenceSection({ title, entries, note, empty, extras = "", marks = "" }) {
  const { byLevel, counts } = evidenceLevelCounts(entries);
  const groups = expectationGroups(entries)
    .map((item) => `<li><strong>${esc(t(item.label))}</strong> · ${esc(t(item.count === 1 ? "{count} entry" : "{count} entries", { count: item.count }))}</li>`)
    .join("");
  const tally = marks
    ? `<div class="tally student-tally behaviour-marks">${marks}</div>`
    : `<div class="tally student-tally">${levelCountTiles(byLevel, extras)}</div>`;
  const summary = marks ? "" : `<p>${esc(t("{talk} conversations and {saw} observations. {note}", { talk: counts.conversation, saw: counts.observation, note: t(note) }))}</p>`;
  return `<section class="card">
    <h2>${esc(t(title))}</h2>
    ${tally}
    ${summary}
    ${groups ? `<ul>${groups}</ul>` : `<p class="sub">${esc(t(empty))}</p>`}
    ${entries.length ? trendLine(entries) : ""}
  </section>`;
}

function entryCard(course, entry) {
  const student = studentById(course, entry.studentId);
  const level = levelById(entry.level);
  const recordLabel = evidenceRecord(course, entry) === "behaviour" ? t("Behaviour") : evidenceRecord(course, entry) === "skill" ? t("Learning Skill") : t("Curriculum");
  const kindLabel = `${t(kindById(entry.kind).label)} · ${recordLabel}`;
  return `<article class="entry" data-entry-card="${esc(entry.id)}">
    <header>
      <strong>${esc(student ? studentName(student) : t("Student"))} · ${esc(kindLabel)}</strong>
      <span class="mini lv-${esc(entry.level)}">${esc(level ? t(level.name) : t("Level"))} · ${esc(entry.percent)}%</span>
    </header>
    <div>${esc(t(entry.expectationLabel))}</div>
    <div class="sub">${esc(formatDate(entry.date))}</div>
    ${entry.note ? `<p class="note">${esc(entry.note)}</p>` : ""}
    ${photoSrc(entry.photo) ? `<img class="entry-photo" alt="${esc(t("Photo For This Entry"))}" src="${entry.photo}" />` : ""}
    ${audioSrc(entry.audio) ? `<audio class="entry-audio" controls src="${esc(entry.audio)}"></audio>` : ""}
    <div class="row noprint">
      <a class="ghost" style="text-decoration:none" href="${captureHref(course.id, entry.studentId, entry.id, "student")}">${esc(t("Edit"))}</a>
      <button type="button" class="text-button" data-action="delete-entry" data-entry="${esc(entry.id)}">${esc(t("Delete"))}</button>
    </div>
  </article>`;
}

function ensureCapture(course, route) {
  const key = `${route.studentId}:${route.entryId || "new"}`;
  if (ui.capture?.key === key) return;
  if (route.entryId) {
    const entry = course.entries.find((item) => item.id === route.entryId);
    if (!entry) {
      ui.capture = null;
      return;
    }
    const behaviourEntry = isBehaviourEntry(entry);
    const skill = behaviourEntry ? null : knownSkill(course, entry.expectationId);
    const foundExpectation = behaviourEntry || skill ? null : knownExpectation(course, entry.expectationId);
    const stillThere = behaviourEntry ? Boolean(knownBehaviour(course, entry.expectationId)) : Boolean(skill || foundExpectation);
    const userWritten = isUserExpectation(foundExpectation);
    ui.capture = {
      key,
      date: entry.date,
      studentId: entry.studentId,
      entryId: entry.id,
      kind: entry.kind,
      record: behaviourEntry ? "behaviour" : skill ? "skill" : "assessment",
      expectationId: behaviourEntry ? (stillThere ? entry.expectationId : null) : (stillThere ? entry.expectationId : "custom"),
      customText: userWritten ? (foundExpectation.detail || foundExpectation.label || entry.expectationLabel) : (behaviourEntry || stillThere ? "" : entry.expectationLabel),
      saveCustom: false,
      level: entry.level,
      percent: entry.percent,
      touched: true,
      note: entry.note || "",
      photo: photoSrc(entry.photo),
      audio: audioSrc(entry.audio),
      recording: false,
      showNote: Boolean(entry.note),
    };
    return;
  }
  ui.capture = newCaptureState(course, route.studentId, key);
}

function newCaptureState(course, studentId, key = `${studentId}:new`) {
  const behaviourFocusId = knownBehaviour(course, ui.behaviourFocus[course.id]) ? ui.behaviourFocus[course.id] : "";
  const skillFocusId = !behaviourFocusId && knownSkill(course, ui.skillFocus[course.id]) ? ui.skillFocus[course.id] : "";
  const focusId = behaviourFocusId || skillFocusId ? "" : (ui.focus[course.id] || "");
  const draft = classDraft(course.id);
  const useBehaviour = Boolean(behaviourFocusId);
  const useSkill = Boolean(skillFocusId);
  const useCustom = !useBehaviour && !useSkill && focusId === "custom";
  const stickSkill = !useBehaviour && !useSkill && !focusId && ui.stick.record === "skill" ? ui.stick.expectationId : null;
  const stickAssessment = !useBehaviour && !useSkill && !focusId && ui.stick.record !== "behaviour" && ui.stick.record !== "skill" ? ui.stick.expectationId : null;
  const preferred = useBehaviour ? behaviourFocusId : useSkill ? skillFocusId : useCustom ? "custom" : (focusId || stickSkill || stickAssessment);
  const record = useBehaviour ? "behaviour" : (useSkill || (preferred && preferred === stickSkill)) ? "skill" : "assessment";
  const knownItem = record === "behaviour" ? knownBehaviour(course, preferred) : record === "skill" ? knownSkill(course, preferred) : knownExpectation(course, preferred);
  const knownPreferred = preferred === "custom" || Boolean(knownItem);
  const keptText = useCustom ? draft.text : (isUserExpectation(knownItem) ? (knownItem.detail || knownItem.label || "") : "");
  const evidence = ui.evidenceKind[course.id];
  return {
    key,
    date: ui.date,
    studentId,
    entryId: null,
    kind: evidence === "conversation" || evidence === "observation" ? evidence : (ui.stick.kind || "observation"),
    record,
    expectationId: knownPreferred ? preferred : null,
    customText: keptText,
    saveCustom: useCustom ? draft.saveCustom : true,
    level: null,
    percent: 75,
    touched: false,
    note: "",
    photo: "",
    audio: "",
    recording: false,
    showNote: false,
  };
}

function readClassSession(course) {
  const date = document.getElementById("class-date");
  const topic = document.getElementById("class-topic");
  if (date?.value) ui.date = date.value;
  if (!topic || !course) return;
  const session = ensureSession(course, ui.date);
  const value = topic.value.trim();
  if (session.topic === value) return;
  session.topic = value;
  persist();
}

function closeQuickEntry() {
  ui.quickEntry = null;
  ui.capture = null;
  modalEl.classList.remove("quick-entry");
  if (modalEl.open) modalEl.close();
}

function openLevelWindow(course, students) {
  const list = (students || []).filter(Boolean);
  if (!course || !list.length) return;
  readClassSession(course);
  ui.quickEntry = {
    courseId: course.id,
    studentId: list[0].id,
    studentIds: list.map((student) => student.id),
    paused: false,
  };
  ui.capture = newCaptureState(course, list[0].id);
  paintQuickEntry();
}

function openQuickEntry(course, student) {
  openLevelWindow(course, student ? [student] : []);
}

function paintQuickEntry() {
  const quick = ui.quickEntry;
  if (!quick || quick.paused || !ui.capture) return;
  const course = courseById(quick.courseId);
  const students = (quick.studentIds?.length ? quick.studentIds : [quick.studentId])
    .map((id) => studentById(course, id))
    .filter(Boolean);
  if (!course || !students.length) return;
  const capture = ui.capture;
  const expectationOk = expectationReady(course, capture);
  const ready = capture.touched && expectationOk;
  const saveLabel = entrySaveLabel(course, capture);
  const chosenLevel = capture.touched ? levelById(capture.level) : null;
  const entryPercent = chosenLevel
    ? Math.min(chosenLevel.max, Math.max(chosenLevel.min, Math.round(Number(capture.percent))))
    : Math.round(Number(capture.percent) || 0);
  const levelButtons = LEVELS.filter((item) => item.id !== "0")
    .map((item) => `<button type="button" class="level-btn" data-action="pick-level" data-level="${item.id}" aria-pressed="${capture.touched && capture.level === item.id}"><b>${item.short}</b><small>${item.band}</small></button>`)
    .join("");
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries", "entry-details");
  modalEl.classList.add("quick-entry");
  const evidenceButtons = ["observation", "conversation"].map((id) => {
    const kind = KINDS.find((item) => item.id === id);
    return `<button type="button" class="kind-btn ${id === "observation" ? "observation" : ""}" data-action="pick-kind" data-kind="${id}" aria-pressed="${capture.kind === id ? "true" : "false"}">${esc(t(kind.label))}</button>`;
  }).join("");
  const heading = students.length > 1
    ? `<div class="level-students"><p>${esc(t("Students for this entry"))}</p><ul>${students.map((student) => `<li>${esc(studentName(student))}</li>`).join("")}</ul></div>`
    : `<h2>${esc(studentName(students[0]))}</h2>`;
  modalEl.innerHTML = `<form class="capture quick-capture">
    ${students.length > 1 ? heading : ""}
    <div class="kind-row" role="group" aria-label="${esc(t("Observation"))} / ${esc(t("Conversation"))}">${evidenceButtons}</div>
    ${students.length > 1 ? "" : heading}
    <div class="evidence-actions">
      <button type="button" class="primary" data-action="add-note">${esc(t("Add Note"))}</button>
      <button type="button" class="primary" data-action="add-photo">${esc(t("Add Photo"))}</button>
      <button type="button" class="primary voice-note ${capture.recording ? "voice-live" : ""}" data-action="toggle-voice">${esc(t(capture.recording ? "Stop Voice Note" : "Add Voice Note"))}</button>
    </div>
    <input id="entry-photo" class="photo-input" type="file" accept="image/*" />
    ${photoSrc(capture.photo) ? `<img class="entry-photo" alt="${esc(t("Photo For This Entry"))}" src="${capture.photo}" /><button type="button" class="text-button" data-action="remove-photo">${esc(t("Remove Photo"))}</button>` : ""}
    ${audioSrc(capture.audio) ? `<audio class="entry-audio" controls src="${esc(capture.audio)}"></audio><button type="button" class="text-button" data-action="remove-voice">${esc(t("Remove Voice Note"))}</button>` : ""}
    ${capture.showNote ? `<label class="field"><input id="entry-note" type="text" maxlength="400" aria-label="Note" value="${esc(capture.note)}" /></label>` : ""}
    <section class="dock ${capture.touched ? "is-set" : ""}">
      <div class="level-row">${levelButtons}<button type="button" class="level-btn below-btn" data-action="pick-level" data-level="0" aria-pressed="${capture.touched && capture.level === "0"}">${esc(t("< Level 1"))}</button></div>
      ${percentSlider({ id: "entry-percent", min: chosenLevel ? chosenLevel.min : 0, max: chosenLevel ? chosenLevel.max : 100, value: entryPercent, disabled: !capture.touched, readoutId: "entry-percent-readout", readout: capture.touched ? `${entryPercent}%` : "" })}
      <button id="save-entry" class="primary full-button" type="button" data-action="save-quick-entry" ${ready ? "" : "disabled"}>${esc(saveLabel)}</button>
      <button type="button" class="danger full-button cancel-entry" data-action="cancel-quick-entry">${esc(t("Cancel"))}</button>
    </section>
  </form>`;
  const form = modalEl.querySelector("form.quick-capture");
  form?.addEventListener("submit", (event) => event.preventDefault());
  form?.querySelector("#entry-note")?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (ui.capture) ui.capture.note = event.currentTarget.value;
    event.currentTarget.blur();
  });
  if (!modalEl.open) modalEl.showModal();
}

function entrySaveLabel(course, capture) {
  const many = ui.quickEntry?.studentIds?.length > 1 ? ui.quickEntry.studentIds.length : 0;
  const student = course && capture ? studentById(course, capture.studentId) : null;
  const name = student ? studentName(student) : "";
  const expectationOk = Boolean(course && capture && expectationReady(course, capture));
  if (many) {
    if (capture?.touched && expectationOk) return t("Save Entry for {count} students", { count: many });
    if (expectationOk) return t("Choose Level To Save Entry");
    return t("No Expectation Selected");
  }
  if (capture?.touched && expectationOk) return name ? t("Save Entry for {name}", { name }) : t("Save Entry");
  if (expectationOk) return name ? t("Choose Level To Save Entry for {name}", { name }) : t("Choose Level To Save Entry");
  return t("No Expectation Selected");
}

function renderCapture(course, student) {
  const capture = ui.capture;
  const behaviourEntry = capture.record === "behaviour";
  const skillEntry = capture.record === "skill";
  const selected = behaviourEntry || skillEntry ? null : knownExpectation(course, capture.expectationId);
  const skillSelected = skillEntry ? knownSkill(course, capture.expectationId) : null;
  const behaviourSelected = behaviourEntry ? knownBehaviour(course, capture.expectationId) : null;
  const expectationOk = expectationReady(course, capture);
  const ready = capture.touched && expectationOk;
  const saveLabel = entrySaveLabel(course, capture);
  const expectationOptions = expectationMenu(course, behaviourEntry || skillEntry ? "" : capture.expectationId);
  const userWritten = isUserExpectation(selected);
  const expectKindId = behaviourEntry ? "behaviour" : skillEntry ? "skill" : "curriculum";
  const expectTypes = [["curriculum", "Curriculum"], ["skill", "Learning Skill"], ["behaviour", "Behaviour"]];
  const expectMenus = {
    curriculum: `<option value="">${esc(t("Choose a Curriculum Expectation"))}</option>${expectationOptions}${customExpectationOption(!behaviourEntry && !skillEntry && capture.expectationId === "custom")}`,
    skill: `<option value="">${esc(t("Choose a Learning Skill Expectation"))}</option>${skillChoices(course, skillSelected ? capture.expectationId : "")}`,
    behaviour: `<option value="">${esc(t("Choose A Behaviour Expectation"))}</option>${behaviourChoices(course, behaviourSelected ? capture.expectationId : "")}`,
  };
  const expectLabels = { curriculum: "Curriculum Expectation", skill: "Learning Skill Expectation", behaviour: "Behaviour Expectation" };
  const chosenLevel = capture.touched ? levelById(capture.level) : null;
  const entryPercent = chosenLevel
    ? Math.min(chosenLevel.max, Math.max(chosenLevel.min, Math.round(Number(capture.percent))))
    : Math.round(Number(capture.percent) || 0);
  const levelButtons = LEVELS.filter((item) => item.id !== "0")
    .map((item) => `<button type="button" class="level-btn" data-action="pick-level" data-level="${item.id}" aria-pressed="${capture.touched && capture.level === item.id}"><b>${item.short}</b><small>${item.band}</small></button>`)
    .join("");
  const backHref = parseRoute().returnTo === "student" ? studentHref(course.id, student.id) : hrefFor(course.id);
  return `<form class="capture" data-action="save-form">
    <a class="back" href="${backHref}">← ${esc(formatDate(capture.date || ui.date))}</a>
    <h1>${esc(studentName(student))}</h1>
    <section>
      <div class="kind-row">
        ${["observation", "conversation"].map((id) => KINDS.find((kind) => kind.id === id)).map((kind) => `<button type="button" class="kind-btn ${kind.id === "observation" ? "observation" : ""}" data-action="pick-kind" data-kind="${kind.id}" aria-pressed="${capture.kind === kind.id}">${esc(t(kind.label))}</button>`).join("")}
      </div>
    </section>
    <section class="capture-expectations">
      <div class="expect-kind-row" role="group" aria-label="${esc(t("Expectation type"))}">${expectTypes.map(([id, label]) => `<button type="button" class="kind-btn expect-kind" data-action="capture-expect-kind" data-kind="${id}" aria-pressed="${expectKindId === id ? "true" : "false"}">${esc(t(label))}</button>`).join("")}</div>
      <label class="field"><select id="capture-expectation" aria-label="${esc(t(expectLabels[expectKindId]))}">${expectMenus[expectKindId]}</select></label>
      ${expectKindId === "curriculum" && capture.expectationId === "custom"
        ? customExpectationFields({ text: capture.customText, saveCustom: capture.saveCustom, textId: "custom-expectation", checkId: "save-custom" })
        : expectKindId === "curriculum" && userWritten
          ? `<label class="field">${esc(t("Custom Expectation"))}<textarea id="custom-expectation" maxlength="400">${esc(capture.customText || selected.detail || selected.label)}</textarea></label>`
          : ""}
      <div class="evidence-actions">
        <button type="button" class="primary" data-action="add-note">${esc(t("Add Note"))}</button>
        <button type="button" class="primary" data-action="add-photo">${esc(t("Add Photo"))}</button>
        <button type="button" class="primary voice-note ${capture.recording ? "voice-live" : ""}" data-action="toggle-voice">${esc(t(capture.recording ? "Stop Voice Note" : "Add Voice Note"))}</button>
      </div>
      <input id="entry-photo" class="photo-input" type="file" accept="image/*" />
      ${photoSrc(capture.photo) ? `<img class="entry-photo" alt="${esc(t("Photo For This Entry"))}" src="${capture.photo}" /><button type="button" class="text-button" data-action="remove-photo">${esc(t("Remove Photo"))}</button>` : ""}
      ${audioSrc(capture.audio) ? `<audio class="entry-audio" controls src="${esc(capture.audio)}"></audio><button type="button" class="text-button" data-action="remove-voice">${esc(t("Remove Voice Note"))}</button>` : ""}
      ${capture.showNote ? `<label class="field" style="margin-top:10px"><input id="entry-note" type="text" maxlength="400" aria-label="Note" value="${esc(capture.note)}" /></label>` : ""}
    </section>
    <section class="dock ${capture.touched ? "is-set" : ""}">
      <div class="level-row">${levelButtons}<button type="button" class="level-btn below-btn" data-action="pick-level" data-level="0" aria-pressed="${capture.touched && capture.level === "0"}">${esc(t("< Level 1"))}</button></div>
      ${percentSlider({ id: "entry-percent", min: chosenLevel ? chosenLevel.min : 0, max: chosenLevel ? chosenLevel.max : 100, value: entryPercent, disabled: !capture.touched, readoutId: "entry-percent-readout", readout: capture.touched ? `${entryPercent}%` : "" })}
      <a class="ghost full-button cancel-entry" href="${backHref}">${esc(t("Cancel"))}</a>
      <button id="save-entry" class="save-bar save" type="submit" ${ready ? "" : "disabled"}>${esc(saveLabel)}</button>
    </section>
  </form>`;
}

function reportKindColor(kind) {
  return kind === "conversation" ? "#0f7a4b" : "#1d4ed8";
}

function reportLegend() {
  return `<p class="report-legend"><i class="is-observation"></i> ${esc(t("Observation"))} <i class="is-conversation"></i> ${esc(t("Conversation"))}</p>`;
}

function reportChartSvg({ aria, yTitle, yTicks, points, connect }) {
  const width = 640;
  const height = 248;
  const left = 72;
  const right = 16;
  const top = 12;
  const bottom = 52;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const ticks = yTicks.map((tick) => {
    const y = top + (1 - tick.t) * plotH;
    return `<line x1="${left}" y1="${y.toFixed(1)}" x2="${left + plotW}" y2="${y.toFixed(1)}" stroke="#e3e5ea" /><text x="${left - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="#3c434d">${esc(tick.label)}</text>`;
  }).join("");
  const coords = points.map((point, index) => ({
    ...point,
    x: points.length === 1 ? left + plotW / 2 : left + (index / (points.length - 1)) * plotW,
    y: top + (1 - point.t) * plotH,
  }));
  const line = connect && coords.length > 1
    ? `<polyline fill="none" stroke="#121417" stroke-width="1.5" points="${coords.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")}" />`
    : "";
  const dots = coords.map((point) => `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="5" fill="${reportKindColor(point.kind)}" stroke="#ffffff" stroke-width="1.5"><title>${esc(point.title)}</title></circle>`).join("");
  const dateIndexes = coords.length <= 4 ? coords.map((_, index) => index) : [0, Math.floor((coords.length - 1) / 2), coords.length - 1];
  const dates = dateIndexes.map((index) => `<text x="${coords[index].x.toFixed(1)}" y="${(top + plotH + 20).toFixed(1)}" text-anchor="middle" font-size="12" fill="#3c434d">${esc(coords[index].dateLabel)}</text>`).join("");
  const yLabel = `<text transform="translate(16 ${(top + plotH / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" font-size="12" font-weight="700" fill="#121417">${esc(yTitle)}</text>`;
  const xLabel = `<text x="${(left + plotW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="12" font-weight="700" fill="#121417">${esc(t("Date"))}</text>`;
  const axis = `<line x1="${left}" y1="${top}" x2="${left}" y2="${top + plotH}" stroke="#121417" /><line x1="${left}" y1="${top + plotH}" x2="${left + plotW}" y2="${top + plotH}" stroke="#121417" />`;
  return `<svg class="report-graph" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(aria)}">${yLabel}${ticks}${axis}${line}${dots}${dates}${xLabel}</svg>`;
}

function reportPerformance(entries, { title, empty, caption }) {
  const levelPoints = [...entries].reverse().filter((entry) => levelById(entry.level)).map((entry) => ({
    t: Number(entry.level) / 4,
    kind: entry.kind,
    dateLabel: shortMonthDay(entry.date),
    title: `${formatDate(entry.date)}, ${t(kindById(entry.kind).label)}, ${t(levelById(entry.level).name)}`,
  }));
  const levelChart = levelPoints.length
    ? reportChartSvg({
      aria: `${title}, oldest to newest. ${levelPoints.map((point) => point.title).join("; ")}`,
      yTitle: t("Achievement Level"),
      yTicks: [0, 1, 2, 3, 4].map((level) => ({ t: level / 4, label: String(level) })),
      points: levelPoints,
      connect: true,
    })
    : `<p>${esc(t(empty))}</p>`;
  return `<h2>${esc(t(title))}</h2>
    <figure class="report-chart">${levelChart}${reportLegend()}<p>${esc(t(caption))}</p></figure>`;
}

function classReportLine(course) {
  return [course.code, course.name, course.semesterLabel, course.grade ? t("Grade {grade}", { grade: course.grade }) : "", course.period ? t(`Period ${course.period}`) : ""].filter(Boolean).join(" · ");
}

function studentReportPage(course, student) {
  const summary = summarizeStudent(course, student);
  const averaged = assessmentForAverage(summary.assessment, summary.mark);
  const average = averageLevel(averaged);
  const bars = levelCountTiles(summary.byLevel, `<span class="behaviour-count">B ${summary.behaviour.length}</span>${behaviourSignalMark(summary.behaviour)}`);
  const notes = String(summary.mark?.comment || "").trim();
  const checkpoints = Array.isArray(summary.mark?.checkpoints) ? summary.mark.checkpoints : [];
  const entries = [...summary.entries].reverse();
  const entryRows = entries.length
    ? entries.map((entry) => {
      const level = levelById(entry.level);
      const written = String(entry.note || "").trim();
      const photo = photoSrc(entry.photo);
      const note = [
        written ? `<span class="report-note">${esc(written)}</span>` : "",
        photo ? `<img class="entry-photo report-photo" alt="${esc(t("Photo For This Entry"))}" src="${esc(photo)}" />` : "",
        audioSrc(entry.audio) ? `<span class="report-voice">${esc(t("Voice note attached."))}</span>` : "",
      ].filter(Boolean).join("");
      const recordName = evidenceRecord(course, entry) === "behaviour" ? t("Behaviour") : evidenceRecord(course, entry) === "skill" ? t("Learning Skill") : t("Curriculum");
      const kindLabel = `${t(kindById(entry.kind).label)} · ${recordName}`;
      return `<tr><td>${esc(formatDate(entry.date))}</td><td>${esc(kindLabel)}</td><td>${esc(t(entry.expectationLabel || ""))}</td><td>${esc(level ? t(level.name) : "")}</td><td>${Number.isFinite(Number(entry.percent)) ? `${esc(entry.percent)}%` : ""}</td><td>${note}</td></tr>`;
    }).join("")
    : `<tr><td colspan="6">${esc(t("No entries yet."))}</td></tr>`;
  const checkpointBlock = checkpoints.length
    ? `<h2>${esc(t("Checkpoints"))}</h2><ul class="report-list">${checkpoints.map((item) => `<li><strong>${esc(t(item.name || "Checkpoint"))}</strong>${item.date ? ` · ${esc(formatDate(item.date))}` : ""}${item.average != null && item.average !== "" ? ` · ${esc(t("Average {value}", { value: Number(item.average).toFixed(1) }))}` : ""}${item.note ? ` · ${esc(item.note)}` : ""}</li>`).join("")}</ul>`
    : "";
  const sinceCheckpoint = summary.mark?.sinceSnapshot ? checkpointForAverage(summary.mark) : null;
  const countLabel = `${t(averaged.length === 1 ? "{count} curriculum or learning skill entry" : "{count} curriculum or learning skill entries", { count: averaged.length })}${sinceCheckpoint ? ` ${t("since {name}", { name: sinceCheckpoint.name })}` : ""}`;
  const behaviourNote = summary.behaviour.length
    ? ` ${t(summary.behaviour.length === 1 ? "{count} behaviour entry is listed separately and not included in the average." : "{count} behaviour entries are listed separately and not included in the average.", { count: summary.behaviour.length })}`
    : "";
  return `<article class="report-page">
    <p class="report-brand">Gather</p>
    <h1>${esc(studentName(student))}</h1>
    <p class="report-meta">${esc(classReportLine(course))}</p>
    <h2>${esc(t("Levels"))}</h2>
    <div class="tally">${bars}</div>
    <p>${average == null ? "No curriculum or learning skill levels recorded yet." : `Average level ${esc(levelSummaryText(average))} from ${countLabel}.`}${behaviourNote} The average uses curriculum and learning skill entries.</p>
    ${reportPerformance(summary.entries.filter((entry) => evidenceRecord(course, entry) === "curriculum"), {
      title: "Curriculum Expectations",
      empty: "No curriculum entries yet.",
      caption: "The line joins each recorded curriculum level, oldest on the left. Each point is one conversation or observation. The vertical axis is the achievement level, and 0 is below Level 1.",
    })}
    ${reportPerformance(summary.entries.filter((entry) => evidenceRecord(course, entry) === "skill"), {
      title: "Learning Skill Expectations",
      empty: "No learning skill entries yet.",
      caption: "The line joins each recorded learning skill level, oldest on the left. Learning skill entries are listed separately from curriculum expectations.",
    })}
    ${reportPerformance(summary.behaviour, {
      title: "Behaviour",
      empty: "No behaviour entries yet.",
      caption: "The line joins each recorded behaviour entry, oldest on the left. The traffic signal shows the average behaviour level: green is Level 3 or 4, yellow is Level 2, and red is Level 1 or below. Behaviour entries are not included in the average or the level counts.",
    })}
    ${hallReportBlock(course, student)}
    ${notes ? `<h2>${esc(t("Notes"))}</h2><p class="report-notes">${esc(notes)}</p>` : ""}
    <h2>Entries</h2>
    <table class="report-table"><thead><tr><th>${esc(t("Date"))}</th><th>${esc(t("Kind"))}</th><th>${esc(t("Expectation"))}</th><th>${esc(t("Level"))}</th><th>${esc(t("Percent"))}</th><th>${esc(t("Note"))}</th></tr></thead><tbody>${entryRows}</tbody></table>
    ${checkpointBlock}
  </article>`;
}

function reportFilePart(value) {
  return String(value || "").replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim();
}

function reportFileName(course, students) {
  const date = todayISO();
  const code = reportFilePart(course.code) || "Class";
  if (students.length === 1) return `${reportFilePart(studentName(students[0])) || "Student"} ${code} ${date}`;
  const period = course.period ? `Period ${reportFilePart(course.period)}` : "Period not set";
  return `${code} ${period} ${date}`;
}

function reportStylesheetText() {
  for (const sheet of document.styleSheets) {
    if (!sheet.href || !sheet.href.includes("/css/styles.css")) continue;
    try {
      return [...sheet.cssRules].map((rule) => rule.cssText).join("\n").replace(/<\/style/gi, "<\\/style");
    } catch (error) {
      return "";
    }
  }
  return "";
}

function numberOrBlank(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : "";
}

function listRows(items) {
  const rows = [["Name", "Description"]];
  for (const item of items || []) rows.push([item.label || "", item.detail && item.detail !== item.label ? item.detail : ""]);
  return rows;
}

function hallSheetRows(course) {
  const students = new Map(sortedStudents(course).map((student) => [student.id, student]));
  const rows = [["Student", "Reason", "Date", "Left", "Returned", "Time out"]];
  for (const pass of [...coursePasses(course)].sort((a, b) => a.outAt.localeCompare(b.outAt))) {
    const student = students.get(pass.studentId);
    rows.push([
      student ? studentName(student) : "Former student",
      hallReasonLabel(pass.reason),
      pass.date || "",
      clockTime(pass.outAt),
      pass.inAt ? clockTime(pass.inAt) : "Still out",
      passStayLabel(pass),
    ]);
  }
  return rows;
}

function excelSheets(course) {
  const students = sortedStudents(course);
  const byStudent = new Map(students.map((student) => [student.id, student]));
  const topics = new Map((course.sessions || []).map((session) => [session.id, session.topic || ""]));
  const entries = [...(course.entries || [])].sort((a, b) => (a.date || "").localeCompare(b.date || "") || (a.createdAt || "").localeCompare(b.createdAt || ""));
  const entryRows = [["Date", "Student", "Record", "Evidence", "Expectation", "Level", "Percent", "Topic", "Note", "Photo", "Voice note"]];
  for (const entry of entries) {
    const student = byStudent.get(entry.studentId);
    const level = levelById(entry.level);
    entryRows.push([
      entry.date || "",
      student ? studentName(student) : "Former student",
      isBehaviourEntry(entry) ? "Behaviour" : "Assessment",
      kindById(entry.kind).label,
      entry.expectationLabel || "",
      level ? level.name : "",
      numberOrBlank(entry.percent),
      topics.get(entry.sessionId) || "",
      entry.note || "",
      entry.photo ? "Yes" : "",
      entry.audio ? "Yes" : "",
    ]);
  }
  const checkpointRows = [["Student", "Checkpoint", "Date", "Average percent", "Level", "Entries included", "Note"]];
  for (const student of students) {
    const checkpoints = course.marks?.[student.id]?.checkpoints || [];
    for (const checkpoint of checkpoints) {
      const level = Number.isFinite(Number(checkpoint.levelValue)) ? levelById(String(Math.round(Number(checkpoint.levelValue)))) : null;
      checkpointRows.push([
        studentName(student),
        checkpoint.name || "",
        checkpoint.date || "",
        numberOrBlank(checkpoint.percent),
        level ? level.name : "",
        numberOrBlank(checkpoint.count),
        checkpoint.note || "",
      ]);
    }
  }
  const markRows = [["Student", "Level", "Percent", "Comment"]];
  for (const student of students) {
    const mark = course.marks?.[student.id];
    const level = levelById(mark?.level);
    markRows.push([
      studentName(student),
      level ? level.name : "",
      numberOrBlank(mark?.percent),
      mark?.comment || "",
    ]);
  }
  const sheets = [
    { name: "Course", rows: [
      ["Field", "Value"],
      ["Course code", course.code || ""],
      ["Course title", course.name || ""],
      ["Grade", numberOrBlank(course.grade)],
      ["Semester", course.semesterLabel || ""],
      ["Period", course.period ? `Period ${course.period}` : ""],
      ["Daily observation goal", numberOrBlank(course.dailyTarget)],
      ["Weekly observation goal", numberOrBlank(course.weeklyTarget)],
      ["Week starting", course.weekStart || ""],
    ] },
    { name: "Students", rows: [["First name", "Last name", "Preferred name", "Seat"], ...students.map((student) => [student.firstName || "", student.lastName || "", student.preferredName || "", Number.isInteger(student.seat) ? student.seat + 1 : ""])] },
    { name: "Entries", rows: entryRows },
    { name: "Curriculum", rows: listRows(course.expectations) },
    { name: "Learning Skills", rows: listRows(course.learningSkills) },
    { name: "Behaviour Expectations", rows: listRows(course.behaviourExpectations) },
    { name: "Out of Class", rows: hallSheetRows(course) },
    { name: "Checkpoints", rows: checkpointRows },
    { name: "Marks", rows: markRows },
  ];
  return sheets.map((sheet) => ({
    name: t(sheet.name).slice(0, 31),
    rows: sheet.rows.map((row) => row.map((cell) => (typeof cell === "string" ? t(cell) : cell))),
  }));
}

function downloadBlob(name, blob) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function downloadExcel(course) {
  const name = classCsvName(course).replace(/\.csv$/i, ".xlsx");
  downloadBlob(name, workbookFile(excelSheets(course)));
  showToast("Excel file downloaded.");
}

function exportReports(course, students) {
  if (!students.length) {
    showToast("There are no students to export.");
    return;
  }
  const name = reportFileName(course, students);
  const pages = students.map((student) => studentReportPage(course, student)).join("");
  let frame = document.getElementById("print-frame");
  if (!frame) {
    frame = document.createElement("iframe");
    frame.id = "print-frame";
    frame.title = "Report";
    frame.setAttribute("aria-hidden", "true");
    document.body.appendChild(frame);
  }
  frame.style.cssText = "position:fixed;left:0;top:0;width:816px;height:1056px;border:0;z-index:-1;background:#fff;";
  const doc = frame.contentDocument;
  doc.open();
  doc.write(`<!DOCTYPE html><html lang="${getLang() === "fr" ? "fr-CA" : "en-CA"}"><head><meta charset="utf-8"><title>${esc(name)}</title><style>${reportStylesheetText()}</style></head><body class="is-report-print"><div class="report-root">${pages}</div></body></html>`);
  doc.close();
  const win = frame.contentWindow;
  const clearFrame = () => {
    win.removeEventListener("afterprint", clearFrame);
    setTimeout(() => {
      if (doc.body) doc.body.replaceChildren();
    }, 1500);
  };
  win.addEventListener("afterprint", clearFrame);
  win.focus();
  win.print();
}

function renderRoster(course) {
  const query = ui.search.trim().toLowerCase();
  const rows = sortedStudents(course)
    .filter((student) => !query || studentName(student).toLowerCase().includes(query))
    .map((student) => {
      const summary = summarizeStudent(course, student);
      const bars = levelCountTiles(summary.byLevel, `${outTimeTable(course, student.id)}<span class="behaviour-count" title="Behaviour recordings">B ${summary.behaviour.length}</span>${behaviourSignalMark(summary.behaviour)}`);
      return `<article class="card summary-card">
        <a class="summary-row" href="${studentHref(course.id, student.id)}">
          <span class="summary-person">
            <strong>${esc(studentName(student))}</strong>
            ${trendLine(summary.assessment)}
          </span>
          <div class="summary-side">
            <div class="tally" aria-label="${esc(t("Assessment entries by level, behaviour count, and behaviour signal"))}">${bars}</div>
            <p class="sub">${esc(t("{count} conversations · {saw} observations", { count: summary.counts.conversation, saw: summary.counts.observation }))}${summary.behaviour.length ? ` · ${esc(t(summary.behaviour.length === 1 ? "{count} behaviour entry" : "{count} behaviour entries", { count: summary.behaviour.length }))}` : ""}${hallRosterLine(course, student.id) ? ` · ${esc(hallRosterLine(course, student.id))}` : ""}</p>
          </div>
        </a>
        <div class="summary-actions noprint">
          <button type="button" class="ghost" data-action="export-student-pdf" data-student="${esc(student.id)}">${esc(t("Export Individual PDF Report"))}</button>
        </div>
      </article>`;
    })
    .join("");
  return `<div class="stack">
    <button type="button" class="primary full-button noprint" data-action="export-class-pdf">${esc(t("Export All Student Reports"))}</button>
    <button type="button" class="primary full-button noprint" data-action="export-class-excel">${esc(t("Download for Excel"))}</button>
    <label class="field noprint"><input id="roster-search" type="search" value="${esc(ui.search)}" placeholder="${esc(t("Find A Student"))}" aria-label="${esc(t("Find A Student"))}" /></label>
    <div class="summary-list">${rows || `<p>${esc(t("No students match."))}</p>`}</div>
    <p class="sub">${esc(t("The coloured tiles count assessment entries at each level, from L4 to below Level 1. The B number counts behaviour recordings. The traffic signal shows the average behaviour level: green is Level 3 or 4, yellow is Level 2, and red is Level 1 or below. The line is each recorded assessment percent, oldest to newest. Behaviour recordings are not included in the level counts or the line. Neither one is a calculated mark."))}</p>
    ${coursePasses(course).length ? `<p class="sub">${esc(t("Out-of-class times are listed with each student. They are not part of the level average."))}</p>` : ""}
    <button type="button" class="danger full-button noprint" data-action="clear-class-entries">${esc(t("Erase All Entries"))}</button>
  </div>`;
}

function showEntryPhoto(src) {
  modalEl.classList.add("photo-view");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Photo"))}</h2><img class="entry-photo" alt="${esc(t("Photo For This Entry"))}" src="${src}" /><menu><button class="primary" value="close" type="submit">${esc(t("Close"))}</button></menu></form>`;
  modalEl.addEventListener("close", () => modalEl.classList.remove("photo-view"), { once: true });
  modalEl.showModal();
}

function trendLine(entries) {
  const values = [...entries]
    .reverse()
    .map((entry) => Number(entry.percent))
    .filter((value) => Number.isFinite(value));
  const width = 120;
  const height = 36;
  const pad = 3;
  if (!values.length) {
    return `<svg class="trend is-empty" viewBox="0 0 ${width} ${height}" focusable="false" aria-hidden="true"></svg>`;
  }
  const coords = values.map((value, index) => {
    const x = values.length === 1 ? width / 2 : pad + (index * (width - pad * 2)) / (values.length - 1);
    const clamped = Math.min(100, Math.max(0, value));
    const y = pad + ((100 - clamped) / 100) * (height - pad * 2);
    return [x.toFixed(1), y.toFixed(1)];
  });
  const path = coords.map(([x, y], index) => `${index ? "L" : "M"}${x} ${y}`).join("");
  const dots = coords.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" />`).join("");
  const label = values.map((value) => `${Math.round(value)}%`).join(", ");
  return `<svg class="trend" viewBox="0 0 ${width} ${height}" focusable="false" role="img" aria-label="Recorded Percents, Oldest To Newest: ${esc(label)}"><title>${esc(label)}</title><path d="${path}" />${dots}</svg>`;
}

function levelScatter(entries) {
  const chronological = [...entries].reverse().filter((entry) => levelById(entry.level));
  const stamps = chronological.map((entry) => entryDay(entry.date));
  const min = stamps.length ? Math.min(...stamps) : 0;
  const span = stamps.length ? Math.max(...stamps) - min : 0;
  const groups = new Map();
  const placed = chronological.map((entry, index) => {
    const raw = span === 0 ? 0.5 : 0.08 + ((stamps[index] - min) / span) * 0.84;
    const level = String(entry.level);
    const key = `${raw.toFixed(4)}:${level}`;
    if (!groups.has(key)) groups.set(key, []);
    const group = groups.get(key);
    group.push(index);
    return { entry, raw, key, level };
  });
  const yLabels = [4, 3, 2, 1, 0]
    .map((level) => `<span class="scatter-ylabel" style="--y:${(4 - level) / 4}">${level}</span>`)
    .join("");
  const grids = [4, 3, 2, 1, 0]
    .map((level) => `<span class="scatter-grid" style="--y:${(4 - level) / 4}"></span>`)
    .join("");
  const dots = placed
    .map(({ entry, raw, key, level }, index) => {
      const group = groups.get(key);
      const slot = group.indexOf(index);
      const offset = (slot - (group.length - 1) / 2) * 0.045;
      const x = Math.min(0.96, Math.max(0.04, raw + offset));
      const y = (4 - Number(level)) / 4;
      const text = `${formatDate(entry.date)} · ${kindById(entry.kind).label} · ${levelById(level).name} · ${entry.percent}%`;
      return `<span class="scatter-point lv-${esc(level)}" style="--x:${x.toFixed(4)}; --y:${y}" title="${esc(text)}"></span>`;
    })
    .join("");
  const described = placed.length
    ? placed.map(({ entry, level }) => `${formatDate(entry.date)}, ${levelById(level).name}`).join("; ")
    : "No entries yet";
  return `<figure class="scatter">
    <div class="scatter-frame" role="img" aria-label="Scatter Of Recorded Levels, Oldest To Newest. ${esc(described)}">
      ${yLabels}
      <div class="scatter-area">${grids}${dots}</div>
    </div>
    <div class="scatter-dates">${scatterDates(placed, stamps, min, span)}</div>
  </figure>`;
}

function scatterDates(placed, stamps, min, span) {
  if (!placed.length) return "";
  const unique = [];
  placed.forEach((item, index) => {
    if (!unique.some((row) => row.date === item.entry.date)) unique.push({ date: item.entry.date, stamp: stamps[index] });
  });
  const shown = unique.length <= 5 ? unique : [unique[0], unique[Math.floor((unique.length - 1) / 2)], unique[unique.length - 1]];
  return shown
    .map((item) => {
      const x = span === 0 ? 0.5 : 0.08 + ((item.stamp - min) / span) * 0.84;
      const shift = x < 0.15 ? "0" : x > 0.85 ? "-100%" : "-50%";
      return `<span style="--x:${x.toFixed(4)}; --shift:${shift}">${esc(shortMonthDay(item.date))}</span>`;
    })
    .join("");
}

const LEVEL_TONE = {
  4: { rgb: [15, 122, 75], color: "#ffffff" },
  3: { rgb: [58, 146, 107], color: "#121417" },
  2: { rgb: [250, 204, 21], color: "#121417" },
  1: { rgb: [251, 146, 60], color: "#121417" },
  0: { rgb: [185, 28, 28], color: "#ffffff" },
};

function calendarMonthKey() {
  return /^\d{4}-\d{2}$/.test(ui.calendarMonth || "") ? ui.calendarMonth : todayISO().slice(0, 7);
}

function shiftMonth(key, delta) {
  const [year, month] = key.split("-").map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function averageEntryColor(entries) {
  const levels = entries.map((entry) => Number(entry.level)).filter((level) => LEVEL_TONE[level]);
  if (!levels.length) return null;
  const tones = levels.map((level) => LEVEL_TONE[level]);
  const total = tones.reduce((sum, tone) => [sum[0] + tone.rgb[0], sum[1] + tone.rgb[1], sum[2] + tone.rgb[2]], [0, 0, 0]);
  const rgb = total.map((channel) => Math.round(channel / tones.length));
  const sameText = tones.every((tone) => tone.color === tones[0].color);
  let color = tones[0].color;
  if (!sameText) {
    const linear = rgb.map((channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
    color = luminance > 0.45 ? "#121417" : "#ffffff";
  }
  return {
    background: `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`,
    color,
    count: levels.length,
    average: Math.round((levels.reduce((sum, level) => sum + level, 0) / levels.length) * 10) / 10,
  };
}

function monthTitle(year, monthIndex) {
  return new Intl.DateTimeFormat(getLang() === "fr" ? "fr-CA" : "en-CA", { month: "long", year: "numeric" }).format(new Date(year, monthIndex - 1, 1));
}

function weekdayHeads() {
  const locale = getLang() === "fr" ? "fr-CA" : "en-CA";
  return Array.from({ length: 7 }, (_, index) => {
    const label = new Intl.DateTimeFormat(locale, { weekday: "narrow" }).format(new Date(2026, 0, 5 + index));
    return `<span>${esc(label)}</span>`;
  }).join("");
}

function calendarControls() {
  const month = calendarMonthKey();
  const [year, monthIndex] = month.split("-").map(Number);
  return `<div class="cal-head">
    <button type="button" class="ghost cal-nav" data-action="calendar-shift" data-shift="-1" aria-label="${esc(t("Previous month"))}">‹</button>
    <h3>${esc(monthTitle(year, monthIndex))}</h3>
    <button type="button" class="ghost cal-nav" data-action="calendar-shift" data-shift="1" aria-label="${esc(t("Next month"))}">›</button>
  </div>`;
}

function levelCalendar(entries, studentLabel, studentId) {
  const month = calendarMonthKey();
  const [year, monthIndex] = month.split("-").map(Number);
  const startOffset = (new Date(year, monthIndex - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex, 0).getDate();
  const byDay = new Map();
  const behaviourDays = new Set();
  for (const entry of entries) {
    if (!String(entry.date || "").startsWith(`${month}-`)) continue;
    if (isBehaviourEntry(entry)) {
      behaviourDays.add(entry.date);
      continue;
    }
    if (!LEVEL_TONE[Number(entry.level)]) continue;
    if (!byDay.has(entry.date)) byDay.set(entry.date, []);
    byDay.get(entry.date).push(entry);
  }
  const today = todayISO();
  const cells = Array.from({ length: startOffset }, () => `<span class="cal-day is-pad" aria-hidden="true"></span>`);
  for (let day = 1; day <= daysInMonth; day += 1) {
    const iso = `${month}-${String(day).padStart(2, "0")}`;
    const tone = averageEntryColor(byDay.get(iso) || []);
    const behaviour = behaviourDays.has(iso);
    const countLabel = tone ? t(tone.count === 1 ? "{count} entry" : "{count} entries", { count: tone.count }) : "";
    const label = tone && behaviour
      ? t("{date}, average level {level} from {count}, with a behaviour entry", { date: formatDate(iso), level: tone.average.toFixed(1), count: countLabel })
      : tone
        ? t("{date}, average level {level} from {count}", { date: formatDate(iso), level: tone.average.toFixed(1), count: countLabel })
        : behaviour
          ? t("{date}, behaviour entry", { date: formatDate(iso) })
          : t("{date}, no entries", { date: formatDate(iso) });
    const todayClass = iso === today ? " is-today" : "";
    const kindClass = tone && behaviour ? " is-split" : behaviour ? " is-behaviour" : "";
    const style = tone && behaviour
      ? ` style="background:linear-gradient(135deg, #5b21b6 50%, ${tone.background} 50%)"`
      : tone
        ? ` style="background:${tone.background};color:${tone.color}"`
        : "";
    if (!tone && !behaviour) {
      cells.push(`<span class="cal-day${todayClass}" title="${esc(label)}" aria-label="${esc(label)}">${day}</span>`);
    } else {
      cells.push(`<button type="button" class="cal-day${kindClass}${todayClass}"${style} data-action="calendar-day" data-student="${esc(studentId)}" data-date="${iso}" title="${esc(label)}" aria-label="${esc(label)}">${day}</button>`);
    }
  }
  return `<div class="day-calendar" role="group" aria-label="${esc(t("Achievement for {name}", { name: studentLabel }))}">
    ${calendarControls()}
    <div class="cal-week" aria-hidden="true">${weekdayHeads()}</div>
    <div class="cal-grid">${cells.join("")}</div>
  </div>`;
}

function outDayTone(minutes) {
  if (!(minutes > 0)) return null;
  if (minutes < 5) return { background: "#bbf7d0", color: "#14532d" };
  if (minutes <= 15) return { background: "#facc15", color: "#121417" };
  if (minutes <= 30) return { background: "#fb923c", color: "#121417" };
  return { background: "#b91c1c", color: "#ffffff" };
}

function hallCalendar(passes, studentLabel, studentId) {
  const month = calendarMonthKey();
  const [year, monthIndex] = month.split("-").map(Number);
  const startOffset = (new Date(year, monthIndex - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex, 0).getDate();
  const byDay = new Map();
  for (const pass of passes) {
    if (!String(pass.date || "").startsWith(`${month}-`)) continue;
    if (!byDay.has(pass.date)) byDay.set(pass.date, []);
    byDay.get(pass.date).push(pass);
  }
  const today = todayISO();
  const cells = Array.from({ length: startOffset }, () => `<span class="cal-day is-pad" aria-hidden="true"></span>`);
  for (let day = 1; day <= daysInMonth; day += 1) {
    const iso = `${month}-${String(day).padStart(2, "0")}`;
    const totals = hallTotals(byDay.get(iso) || []);
    const tone = outDayTone(totals.span / 60000);
    const label = dayOutLabel(formatDate(iso), totals);
    const todayClass = iso === today ? " is-today" : "";
    const count = totals.count ? `<small>${totals.count}</small>` : "";
    const style = tone ? ` style="background:${tone.background};color:${tone.color}"` : "";
    if (totals.count) cells.push(`<button type="button" class="cal-day${count ? " has-count" : ""}${todayClass}"${style} data-action="hall-day" data-student="${esc(studentId)}" data-date="${iso}" title="${esc(label)}" aria-label="${esc(label)}">${day}${count}</button>`);
    else cells.push(`<span class="cal-day${todayClass}" title="${esc(label)}" aria-label="${esc(label)}">${day}</span>`);
  }
  return `<div class="day-calendar" role="group" aria-label="${esc(t("Out of class days for {name}", { name: studentLabel }))}">
    ${calendarControls()}
    <div class="cal-week" aria-hidden="true">${weekdayHeads()}</div>
    <div class="cal-grid">${cells.join("")}</div>
  </div>`;
}

function showDayEntries(course, student, entries) {
  const cards = entries.map((entry) => {
    const level = levelById(entry.level);
    const tone = LEVEL_TONE[Number(entry.level)];
    const chip = tone ? ` style="background:rgb(${tone.rgb.join(", ")});color:${tone.color}"` : "";
    const record = evidenceRecord(course, entry);
    const recordLabel = record === "behaviour" ? t("Behaviour") : record === "skill" ? t("Learning Skill") : t("Curriculum");
    const kindLabel = `${t(kindById(entry.kind).label)} · ${recordLabel}`;
    const photo = photoSrc(entry.photo);
    return `<article class="entry day-entry">
      <header>
        <strong>${esc(kindLabel)}</strong>
        <span class="mini"${chip}>${esc(level ? t(level.name) : t("Level"))} · ${esc(entry.percent)}%</span>
      </header>
      <div>${esc(t(entry.expectationLabel || "Expectation"))}</div>
      ${entry.note ? `<p class="note">${esc(entry.note)}</p>` : ""}
      ${photo ? `<img class="entry-photo" alt="${esc(t("Photo For This Entry"))}" src="${esc(photo)}" />` : ""}
      ${audioSrc(entry.audio) ? `<p class="sub">${esc(t("Voice note attached."))}</p>` : ""}
      <button class="primary" value="open:${esc(entry.id)}" type="submit">${esc(t("Open Entry"))}</button>
    </article>`;
  }).join("");
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view");
  modalEl.classList.add("day-entries");
  modalEl.innerHTML = `<form method="dialog">
    <h2>${esc(studentName(student))}</h2>
    <p class="sub">${esc(formatDate(entries[0]?.date || ""))}</p>
    ${cards}
    <menu><button class="ghost" value="close" type="submit">${esc(t("Close"))}</button></menu>
  </form>`;
  modalEl.addEventListener("close", () => {
    modalEl.classList.remove("day-entries");
    const value = modalEl.returnValue || "";
    if (!value.startsWith("open:")) return;
    focusEntryId = value.slice(5);
    ui.entriesOpen[student.id] = true;
    scrollStudentEntries = student.id;
    const next = studentHref(course.id, student.id);
    if ((location.hash || "#/") !== next) location.hash = next;
    else render();
  }, { once: true });
  if (!modalEl.open) modalEl.showModal();
}

async function confirmDeleteHallPass(course, pass) {
  const current = courseById(course?.id) || course;
  const record = current?.passes?.find((item) => item.id === pass?.id);
  if (!current || !record) return false;
  const student = studentById(current, record.studentId);
  const name = student ? studentName(student) : t("Student");
  const ok = await confirmAction(t("Delete this out-of-class record for {name}?", { name }), "Delete");
  if (!ok) return false;
  const live = liveHallPass(current.id, record.id);
  if (!live) return false;
  live.course.deletedPassIds = [...new Set([...(live.course.deletedPassIds || []), record.id])];
  live.course.passes = coursePasses(live.course).filter((item) => item.id !== record.id);
  persist();
  render();
  return true;
}

function showHallDay(course, student, date) {
  const fresh = courseById(course?.id) || course;
  const passes = passesForStudent(fresh, student.id).filter((pass) => pass.date === date).sort((a, b) => a.outAt.localeCompare(b.outAt));
  if (!passes.length) {
    if (modalEl.open) modalEl.close();
    return;
  }
  const cards = passes.map((pass) => `<article class="entry day-entry hall-day-pass"><div class="hall-day-copy"><header><strong>${esc(t(hallReasonLabel(pass.reason)))}</strong><span>${esc(t(passStayLabel(pass)))}</span></header><p>${esc(passLine(pass))}</p></div><button type="button" class="trash-button" data-action="delete-pass" data-pass="${esc(pass.id)}" aria-label="${esc(t("Delete"))}">${trashIcon()}</button></article>`).join("");
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view");
  modalEl.classList.add("day-entries");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(studentName(student))}</h2><p class="sub">${esc(formatDate(date))}</p>${cards}<menu><button class="ghost" value="close" type="submit">${esc(t("Close"))}</button></menu></form>`;
  const onClick = async (event) => {
    const button = event.target.closest?.("[data-action='delete-pass']");
    if (!button || !modalEl.contains(button)) return;
    event.preventDefault();
    event.stopPropagation();
    const pass = coursePasses(courseById(fresh.id) || fresh).find((item) => item.id === button.dataset.pass);
    if (!pass) return;
    await confirmDeleteHallPass(fresh, pass);
    showHallDay(courseById(fresh.id) || fresh, student, date);
  };
  modalEl.addEventListener("click", onClick);
  modalEl.addEventListener("close", () => {
    modalEl.removeEventListener("click", onClick);
    modalEl.classList.remove("day-entries");
  }, { once: true });
  if (!modalEl.open) modalEl.showModal();
}

function entryDay(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return 0;
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(year, month - 1, day).getTime();
}

function shortMonthDay(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  const [year, month, day] = iso.split("-").map(Number);
  return new Intl.DateTimeFormat(getLang() === "fr" ? "fr-CA" : "en-CA", { month: "short", day: "numeric" }).format(new Date(year, month - 1, day));
}

function orderedCheckpoints(mark) {
  return (Array.isArray(mark?.checkpoints) ? mark.checkpoints : [])
    .filter((item) => item && (item.date || item.createdAt))
    .sort((a, b) => String(a.date || a.createdAt).localeCompare(String(b.date || b.createdAt)) || String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
}

function checkpointForAverage(mark) {
  const items = orderedCheckpoints(mark);
  if (!items.length) return null;
  return items.find((item) => item.id && item.id === mark?.sinceCheckpointId) || latestCheckpoint(mark);
}

function latestCheckpoint(mark) {
  const items = (Array.isArray(mark?.checkpoints) ? mark.checkpoints : []).filter((item) => item && (item.date || item.createdAt));
  if (!items.length) return null;
  return [...items].sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date)))[0];
}

function assessmentForAverage(entries, mark) {
  if (!mark?.sinceSnapshot) return entries;
  const checkpoint = checkpointForAverage(mark);
  if (!checkpoint) return entries;
  const cutoff = String(checkpoint.createdAt || "");
  const day = String(checkpoint.date || "");
  return entries.filter((entry) => {
    if (cutoff && entry.createdAt) return String(entry.createdAt) > cutoff;
    return Boolean(day) && String(entry.date || "") > day;
  });
}

function averageLevel(entries) {
  const values = entries.map((entry) => Number(entry.level)).filter((value) => Number.isFinite(value));
  if (!values.length) return null;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
}

function behaviourSignal(entries) {
  const average = averageLevel(entries);
  if (average == null) return { tone: "green", label: t("Behaviour signal {color}. No behaviour entries yet", { color: t("Green") }) };
  const rounded = Math.round(average);
  const tone = rounded >= 3 ? "green" : rounded === 2 ? "yellow" : "red";
  const name = tone === "green" ? "Green" : tone === "yellow" ? "Yellow" : "Red";
  return { tone, label: t("Behaviour signal {color}. Average behaviour level {average}", { color: t(name), average: average.toFixed(1) }) };
}

function behaviourSignalMark(entries) {
  const signal = behaviourSignal(entries);
  const lamps = ["red", "yellow", "green"].map((tone) => `<i class="lamp lamp-${tone}${signal.tone === tone ? " is-on" : ""}"></i>`).join("");
  return `<span class="signal" role="img" aria-label="${esc(signal.label)}" title="${esc(signal.label)}">${lamps}</span>`;
}

function levelCountTiles(byLevel, extras = "") {
  const tiles = LEVELS.map((level) => {
    const count = byLevel[level.id] || 0;
    const text = `L${level.id} · ${count}`;
    return `<span class="lv-${level.id}">${text}</span>`;
  }).join("");
  return `<div class="level-counts">${tiles}${extras}</div>`;
}

function storedLevelValue(mark) {
  const direct = Number(mark?.levelValue);
  if (Number.isFinite(direct)) return Math.round(Math.min(4, Math.max(0, direct)) * 10) / 10;
  if (mark?.level != null && mark.level !== "" && levelById(mark.level)) return Number(mark.level);
  return null;
}

function levelSummaryText(value) {
  if (value == null) return t("No levels recorded yet");
  const nearest = levelById(String(Math.min(4, Math.max(0, Math.round(value)))));
  return `${value.toFixed(1)} · ${t(nearest.name)}`;
}

function percentFromLevelValue(value) {
  const stops = [40, 55, 65, 75, 90];
  const clamped = Math.min(4, Math.max(0, value));
  const lower = Math.floor(clamped);
  const upper = Math.ceil(clamped);
  return Math.round(stops[lower] + (stops[upper] - stops[lower]) * (clamped - lower));
}

const CHECKPOINT_NAMES = ["Progress Report", "Midterm Report", "Final Report"];

function checkpointDraft(studentId) {
  if (!ui.checkpointDraft[studentId]) ui.checkpointDraft[studentId] = { choice: "", custom: "" };
  return ui.checkpointDraft[studentId];
}

function checkpointList(checkpoints) {
  const items = Array.isArray(checkpoints) ? checkpoints : [];
  if (!items.length) return `<p class="sub">No checkpoints saved.</p>`;
  return `<ul class="checkpoint-list">${items
    .map((item) => {
      const average = Number.isFinite(Number(item.average)) ? Number(item.average).toFixed(1) : "none";
      const used = Number.isFinite(Number(item.levelValue)) ? levelById(String(Math.round(Number(item.levelValue))))?.name || Number(item.levelValue).toFixed(1) : "none";
      const percent = Number.isFinite(Number(item.percent)) ? `${Math.round(Number(item.percent))}%` : "";
      const note = String(item.note || "").trim() ? `<p class="note">${esc(item.note)}</p>` : "";
      return `<li><strong>${esc(item.name)}</strong><p class="sub">${esc(formatDate(item.date))} · Average ${average} · ${esc(used)}${percent ? ` · ${percent}` : ""} · ${item.count || 0} ${Number(item.count) === 1 ? "entry" : "entries"}</p>${note}<button type="button" class="text-button" data-action="delete-checkpoint" data-checkpoint="${esc(item.id)}">Delete</button></li>`;
    })
    .join("")}</ul>`;
}

function chosenMark(mark, average) {
  const storedLevel = levelById(mark?.level) || (Number.isFinite(Number(mark?.levelValue)) ? levelById(String(Math.min(4, Math.max(0, Math.round(Number(mark.levelValue)))))) : null);
  if (storedLevel) {
    const percent = Number(mark?.percent);
    const value = Number.isFinite(percent) ? Math.round(percent) : storedLevel.midpoint;
    return { level: storedLevel, percent: Math.min(storedLevel.max, Math.max(storedLevel.min, value)), adjusted: true };
  }
  if (average == null) return { level: null, percent: null, adjusted: false };
  const level = levelById(String(Math.min(4, Math.max(0, Math.round(average)))));
  return { level, percent: Math.min(level.max, Math.max(level.min, percentFromLevelValue(average))), adjusted: false };
}

function renderStudent(course, student) {
  const summary = summarizeStudent(course, student);
  const mark = summary.mark || {};
  const averaged = assessmentForAverage(summary.assessment, mark);
  const average = averageLevel(averaged);
  const checkpoints = orderedCheckpoints(mark);
  const sinceReady = checkpoints.length > 0;
  const sinceCheckpoint = checkpointForAverage(mark);
  const chosen = chosenMark(mark, average);
  const levelButtons = LEVELS.filter((item) => item.id !== "0")
    .map((item) => `<button type="button" class="level-btn" data-action="set-mark" data-student="${esc(student.id)}" data-level="${item.id}" aria-pressed="${chosen.level?.id === item.id}" ${chosen.level ? "" : "disabled"}><b>${item.short}</b><small>${item.band}</small></button>`)
    .join("");
  const curriculumEntries = summary.entries.filter((entry) => evidenceRecord(course, entry) === "curriculum");
  const skillEntries = summary.entries.filter((entry) => evidenceRecord(course, entry) === "skill");
  return `<div class="stack student-page">
    <div class="student-head">
      <a href="${hrefFor(course.id, "roster")}">${esc(t("← Summary"))}</a>
      <div class="student-actions noprint">
        <button type="button" class="blank-button" data-action="export-student-pdf" data-student="${esc(student.id)}">${esc(t("Export Individual PDF Report"))}</button>
      </div>
      <h2 class="student-name">${esc(studentName(student))}</h2>
    </div>
    <section class="card summary-card day-calendar-card">
      <div class="calendar-pair">
        <div class="summary-calendar">
          ${levelCalendar(summary.entries, studentName(student), student.id)}
          <p class="sub"><strong>${esc(t("Achievement"))}:</strong> ${esc(t("Each day uses the average colour of that student's levels recorded on that day. Purple is a behaviour entry. A diagonal split means a behaviour entry and another entry on the same day."))}</p>
        </div>
        <div class="summary-calendar">
          ${hallCalendar(passesForStudent(course, student.id), studentName(student), student.id)}
          <p class="sub"><strong>${esc(t("Out of Class"))}:</strong> ${esc(t("The small number is how many times the student left class that day. No colour means they stayed in class. Light green is under 5 minutes out, yellow is 5 to 15 minutes, orange is more than 15 minutes, and red is more than 30 minutes."))}</p>
        </div>
      </div>
    </section>
    ${evidenceSection({
      title: "Curriculum Expectations",
      entries: curriculumEntries,
      note: "These entries are for curriculum expectations.",
      empty: "No curriculum entries yet.",
    })}
    ${evidenceSection({
      title: "Learning Skill Expectations",
      entries: skillEntries,
      note: "These entries are for learning skills.",
      empty: "No learning skill entries yet.",
    })}
    ${evidenceSection({
      title: "Behaviour",
      entries: summary.behaviour,
      empty: "No behaviour entries yet.",
      marks: `<span class="behaviour-count">B ${summary.behaviour.length}</span>${behaviourSignalMark(summary.behaviour)}`,
    })}
    ${hallRecordSection(course, student)}
    <section class="panel checkpoint-panel">
      <h2>${esc(t("Checkpoints"))}</h2>
      <p class="sub">${esc(t("Save a snapshot for a report, such as a midterm. It keeps the average, the level, the percentage, and the notes as they are now."))}</p>
      <div class="row checkpoint-save">
        <label class="field">${esc(t("Checkpoint"))}<select id="checkpoint-name" data-student="${esc(student.id)}" aria-label="${esc(t("Checkpoint"))}">${["", ...CHECKPOINT_NAMES, "custom"].map((value) => {
          const label = value === "" ? "Choose A Checkpoint" : value === "custom" ? "Custom" : value;
          return `<option value="${esc(value)}" ${checkpointDraft(student.id).choice === value ? "selected" : ""}>${esc(t(label))}</option>`;
        }).join("")}</select></label>
        <button type="button" class="primary save" data-action="save-checkpoint" data-student="${esc(student.id)}">${esc(t("Save Checkpoint"))}</button>
      </div>
      ${checkpointDraft(student.id).choice === "custom" ? `<label class="field">${esc(t("Custom Name"))}<input id="checkpoint-custom" type="text" placeholder="${esc(t("Checkpoint Name"))}" value="${esc(checkpointDraft(student.id).custom)}" /></label>` : ""}
      ${checkpointList(mark.checkpoints)}
    </section>
    <section class="panel">
      <h2>${esc(t("Current Average Level"))}</h2>
      <p class="sub">${esc(t("This is calculated as an average from curriculum and learning skill entries. Behaviour entries are not included. Tune this value manually using the slider or the level options before creating a Checkpoint snapshot."))}</p>
      <label class="check"><input id="since-snapshot" data-student="${esc(student.id)}" type="checkbox" ${mark.sinceSnapshot ? "checked" : ""} ${sinceReady ? "" : "disabled"} /> ${esc(t("Use only entries since a checkpoint"))}</label>
      ${mark.sinceSnapshot && sinceReady ? `<label class="field">${esc(t("Checkpoint"))}<select id="since-checkpoint" data-student="${esc(student.id)}" aria-label="${esc(t("Checkpoint for the average"))}">${checkpoints.map((item) => `<option value="${esc(item.id)}" ${sinceCheckpoint?.id === item.id ? "selected" : ""}>${esc(t(item.name))} · ${esc(formatDate(item.date))}</option>`).join("")}</select></label>` : ""}
      <p class="readout" id="level-readout">${average == null ? esc(t("No levels recorded yet")) : esc(levelSummaryText(average))}</p>
      <p class="sub">${average == null ? esc(t("Record a curriculum or learning skill level before choosing one here.")) : esc(t("Average of the recorded curriculum and learning skill levels: {average} from {count}.", { average: average.toFixed(1), count: t(averaged.length === 1 ? "{count} entry" : "{count} entries", { count: averaged.length }) }))}${mark.sinceSnapshot && sinceCheckpoint ? ` ${esc(t("Entries after {name} on {date} are included.", { name: sinceCheckpoint.name, date: formatDate(sinceCheckpoint.date) }))}` : ""}</p>
      <div class="level-row">${levelButtons}</div>
      <button type="button" class="chip-btn below-btn" data-action="set-mark" data-student="${esc(student.id)}" data-level="0" aria-pressed="${chosen.level?.id === "0"}" ${chosen.level ? "" : "disabled"}>${esc(t("Below Level 1 · Under 50%"))}</button>
      ${percentSlider({ id: "percent-slider", min: chosen.level ? chosen.level.min : 0, max: chosen.level ? chosen.level.max : 100, value: chosen.percent ?? 0, disabled: !chosen.level, attrs: `data-student="${esc(student.id)}"`, readoutId: "percent-readout", readout: chosen.percent == null ? "" : `${chosen.percent}%` })}
      ${chosen.adjusted ? `<button type="button" class="text-button" data-action="use-average" data-student="${esc(student.id)}">${esc(t("Use The Average"))}</button>` : ""}
      <label class="field">${esc(t("Notes"))}<textarea id="mark-comment" data-student="${esc(student.id)}">${esc(mark.comment || "")}</textarea></label>
    </section>
    <button type="button" class="danger full-button noprint" data-action="clear-student-entries" data-student="${esc(student.id)}">${esc(t("Clear All Entries"))}</button>
    <details class="card stack setup-fold entry-fold" data-entries="${esc(student.id)}"${ui.entriesOpen[student.id] ? " open" : ""}>
      <summary>${esc(t("All Entries for {name}", { name: studentName(student) }))}</summary>
      ${summary.entries.length ? summary.entries.map((entry) => entryCard(course, entry)).join("") : `<p class="sub">${esc(t("Nothing recorded yet."))}</p>`}
    </details>
  </div>`;
}

function syncIcon() {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 4V1L7 6l5 5V7a5 5 0 0 1 4.9 6h2.02A7 7 0 0 0 12 4zm0 16v3l5-5-5-5v3a5 5 0 0 1-4.9-6H5.08A7 7 0 0 0 12 20z"/></svg>`;
}

function syncControl() {
  const outNow = openPassRows().length > 0;
  const dot = outNow ? `<span class="out-live" role="status" aria-label="${esc(t("A student is out of class"))}"></span>` : "";
  return `<div class="sync-stack noprint"><div class="sync-row"><button type="button" class="sync-icon" data-action="drive-pull" aria-label="${esc(t("Sync Data"))}" title="${esc(t("Sync Classes with Google Drive"))}">${syncIcon()}<span class="sync-label"><span>${esc(t("Sync"))}</span><span>${esc(t("Data"))}</span></span></button>${dot}</div><p class="sub sync-time">${esc(lastSyncText())}</p></div>`;
}

function deviceStatus() {
  if (deviceSaveFailed) {
    return {
      kind: "save",
      text: t("This device could not save the latest change. Download a zip backup so the class is not lost."),
      action: "email-backup",
      label: t("Download zip"),
    };
  }
  if (!db.courses.length) return null;
  if (!navigator.onLine) {
    return {
      kind: "device",
      text: withLastSync(t("Gather is offline. Class data stays on this device until the connection returns.")),
      action: "drive-pull",
      label: t("Sync Data"),
    };
  }
  if (!canSyncDriveNow()) {
    const text = !googleAccountReady()
      ? t("Class data is only on this device. Sign in to Google Drive so a copy is saved there.")
      : !canListDrive(storedGoogleToken()?.scope || "")
        ? t("Class data is only on this device. Allow Google Drive access so a copy is saved there.")
        : t("Class data is only on this device. Choose a Google Drive folder so a copy is saved there.");
    return { kind: "device", text: withLastSync(text), action: "drive-pull", label: t("Sync Data") };
  }
  if (syncStatus === "error") {
    return {
      kind: "sync",
      text: withLastSync(t("The last Google Drive sync did not finish. The newest class data may be only on this device.")),
      action: "drive-pull",
      label: t("Sync Data"),
    };
  }
  return null;
}

function withLastSync(text) {
  const stored = localStorage.getItem("class-record-google-synced-at");
  if (!stored) return text;
  return `${text} ${lastSyncText()}`;
}

function deviceStatusHtml() {
  const status = deviceStatus();
  if (!status) return `<p class="device-status noprint" id="device-status" hidden></p>`;
  return `<p class="device-status noprint is-${esc(status.kind)}" id="device-status" role="status"><span>${esc(status.text)}</span><button type="button" class="ghost" data-action="${esc(status.action)}">${esc(status.label)}</button></p>`;
}

function paintDeviceStatus() {
  const node = document.getElementById("device-status");
  if (!node) return;
  const status = deviceStatus();
  node.classList.remove("is-save", "is-device", "is-sync");
  if (!status) {
    node.hidden = true;
    node.replaceChildren();
    return;
  }
  node.hidden = false;
  node.classList.add(`is-${status.kind}`);
  const text = document.createElement("span");
  text.textContent = status.text;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost";
  button.dataset.action = status.action;
  button.textContent = status.label;
  node.replaceChildren(text, button);
}

function driveIcon() {
  return `<svg viewBox="0 0 87.3 78" aria-hidden="true"><path fill="#0066da" d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z"/><path fill="#00ac47" d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0-1.2 4.5h27.5z"/><path fill="#ea4335" d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z"/><path fill="#00832d" d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z"/><path fill="#2684fc" d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z"/><path fill="#ffba00" d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z"/></svg>`;
}

function setupFold(id, title, body, extra = "stack") {
  const open = ui.setupOpen[id] ? " open" : "";
  return `<details class="card ${extra} setup-fold" data-fold="${esc(id)}"${open}><summary>${title}</summary>${body}</details>`;
}

function googleSignedIn() {
  return Boolean(storedGoogleToken()?.token);
}

function signInLabel() {
  return t(googleSignedIn() ? "Signed In" : "Sign In");
}

function googleSetupBody() {
  const signedIn = googleSignedIn();
  const folderName = signedIn ? (storedFolder()?.name || "") : "";
  const email = googleAccountEmail();
  return `<p class="google-account" id="google-account-email">${esc(email || t("Not signed in"))}</p>
      <div class="folder-row google-account-row">
        <button type="button" class="primary drive-mark${signedIn ? " is-signed-in" : ""}" data-action="google-sign-in">${driveIcon()} <span id="google-sign-in-label">${esc(signInLabel())}</span></button>
        <button type="button" class="folder-choice${folderName ? "" : " is-empty"}" id="google-folder-name" data-action="choose-drive-folder" aria-label="${esc(t("Google Folder"))}">${esc(folderName || t("Choose Folder"))}</button>
      </div>
      <button type="button" class="ghost full-button google-sign-out" id="google-sign-out" data-action="google-sign-out" ${signedIn ? "" : "disabled"}>${esc(t("Log Out"))}</button>`;
}

function googlePanel() {
  return setupFold("google", `<span class="google-setup-title">${driveIcon()} ${esc(t("GOOGLE DRIVE SETUP"))}</span>`, googleSetupBody()).replace("<details ", "<details id=\"google-panel\" ");
}

function backupPanel() {
  return setupFold("backup", t("OFFLINE BACKUP / RESTORE"), `<button type="button" class="ghost full-button csv-action" data-action="import">${esc(t("Import Class from Zip File"))}</button>
      <button type="button" class="ghost full-button csv-action" data-action="email-backup">${esc(t("Backup Class to Zip File"))}</button>`).replace("<details ", "<details id=\"backup-panel\" ");
}

function appSettingsPanel() {
  return setupFold("app-settings", t("APP SETTINGS"), `<div class="backup-remind">
      <label class="check"><input id="backup-remind" type="checkbox" ${backupRemindDays() ? "checked" : ""} /> ${esc(t("Remind me to email a zip backup"))}</label>
      <div class="backup-remind-row"><span>${esc(t("Every"))}</span><input id="backup-remind-days" type="number" min="1" max="365" value="${backupRemindDays() || 7}" ${backupRemindDays() ? "" : "disabled"} aria-label="${esc(t("Backup reminder interval in days"))}" /><span>${esc(t("days"))}</span></div>
    </div>
    <label class="field">${esc(t("Language"))}
      <select id="app-language" aria-label="${esc(t("Language"))}">
        <option value="en" ${getLang() === "en" ? "selected" : ""}>English</option>
        <option value="fr" ${getLang() === "fr" ? "selected" : ""}>Français</option>
      </select>
    </label>
    <label class="check"><input id="show-tutorial" type="checkbox" ${guideHidden() ? "" : "checked"} /> ${esc(t("Show Welcome Tutorial at Startup"))}</label>`).replace("<details ", "<details id=\"app-settings-panel\" ");
}

function subscriptionPanel() {
  return setupFold("subscription", t("GATHER PLUS SUBSCRIPTION"), licencePanel()).replace("<details ", "<details id=\"subscription-panel\" ");
}

function legalLinks() {
  return `<nav class="legal-links noprint" aria-label="${esc(t("Legal documents"))}">
      <a href="EULA.html" target="_blank" rel="noopener">${esc(t("End User License Agreement"))}</a>
      <span class="legal-bar" aria-hidden="true">|</span>
      <a href="Privacy.html" target="_blank" rel="noopener">${esc(t("Privacy Policy"))}</a>
    </nav>`;
}

function versionMark() {
  return `<p class="app-version noprint">${esc(APP_VERSION)}</p>`;
}

function setupPanel(id, active, body) {
  return `<div class="setup-panel" id="setup-panel-${id}" data-fold="${id}" role="tabpanel" aria-labelledby="setup-tab-${id}"${id === active ? "" : " hidden"}>${body}</div>`;
}

function renderSetup(course) {
  const listedStudents = course ? sortedStudents(course) : [];
  const draft = course ? ui.studentDraft[course.id] : null;
  if (course && draft == null) ui.studentLineIds[course.id] = listedStudents.map((student) => student.id);
  const studentLines = !course ? "" : draft != null ? draft : listedStudents.map((student) => studentName(student)).join("\n");
  const catalogueDraft = findOntarioCourse(ui.draftCode);
  const codeGrade = course ? (findOntarioCourse(course.code)?.grade ?? course.grade) : (catalogueDraft?.grade ?? 10);
  const behaviourLines = course ? (course.behaviourExpectations || []).map((item) => t(item.label)).join("\n") : "";
  const skillLines = course ? (course.learningSkills || []).map((item) => t(item.label)).join("\n") : "";
  const expectationLines = course ? loadedExpectations(course).map((item) => t(item.label)).join("\n") : "";
  const active = activeSetupTab();
  ui.setupTab = active;
  const locked = courseReadOnly(course);
  const lockAttr = locked ? " disabled" : "";
  const readAttr = locked ? " readonly" : "";
  const tabs = SETUP_TABS.map(([id, label]) => {
    const name = t(label);
    const visible = name === "Comportement" ? "Comporte&shy;ment" : esc(name);
    const labelHtml = id === "google" ? "" : `<span class="setup-tab-label">${visible}</span>`;
    return `<button type="button" class="setup-tab${id === active ? " is-active" : ""}" role="tab" id="setup-tab-${id}" aria-selected="${id === active ? "true" : "false"}" aria-controls="setup-panel-${id}" aria-label="${esc(name)}" data-action="setup-tab" data-tab="${id}">${setupTabIcon(id)}${labelHtml}</button>`;
  }).join("");
  const coursePanel = course ? setupPanel("course", active, `<form class="form-grid" data-action="save-course">
      ${courseCodeFields(course.code).replace("<input id=\"code-search\"", `<input id="code-search"${lockAttr}`)}
      <label class="field span-2">${esc(t("Course Title"))}<input name="name" type="text" value="${esc(course.name)}" required${readAttr} /></label>
      <div class="class-meta span-2">
        <label class="field">${esc(t("Grade"))}<select name="grade"${lockAttr}>${gradeOptions(codeGrade)}</select></label>
        <label class="field">${esc(t("Semester"))}<input name="semester" type="text" value="${esc(course.semesterLabel)}"${readAttr} /></label>
        ${locked ? periodField(course.period).replace("<select name=\"period\">", "<select name=\"period\" disabled>") : periodField(course.period)}
      </div>
      <div class="span-2">
        <button class="primary full-button" type="submit"${lockAttr}>${esc(t("Save Course Details"))}</button>
      </div>
    </form>
    <div class="class-actions">
      <button type="button" class="danger" data-action="delete-course">${esc(t("Delete {name}", { name: course.code || course.name }))}</button>
      <a class="primary setup-add noprint" href="#/new">${esc(t("Create a New Class"))}</a>
    </div>`) : setupPanel("course", active, `<form class="form-grid" data-action="create-course">
      ${courseCodeFields(ui.draftCode)}
      <label class="field span-2">${esc(t("Course Title"))}<input name="name" type="text" required value="${esc(catalogueDraft?.title || "")}" placeholder="${esc(t("English"))}" /></label>
      <div class="class-meta span-2">
        <label class="field">${esc(t("Grade"))}<select name="grade">${gradeOptions(catalogueDraft?.grade ?? 10)}</select></label>
        <label class="field">${esc(t("Semester"))}<input name="semester" type="text" value="Semester 1, 2026–27" /></label>
        ${periodField("")}
      </div>
      <div class="span-2">
        <button class="primary full-button" type="submit">${esc(t("Create Class"))}</button>
      </div>
    </form>`);
  const studentPanel = setupPanel("students", active, `<textarea id="student-list" aria-label="${esc(t("Students, One Name Per Line"))}" rows="${Math.max(8, listedStudents.length + 1)}" spellcheck="false"${readAttr}>${esc(studentLines)}</textarea>
      <button type="button" class="primary save" data-action="save-student-list"${lockAttr}>${esc(t("Save Students"))}</button>
      <p class="sub">${esc(t("One student per line. Change a name, add a line, or delete a line, then press Save Students."))}</p>`);
  const expectationPanel = setupPanel("expectations", active, `<p>${esc(t("Add expectations by adding them to the list below, or press Load Expectations From Curriculum. One expectation per line only."))}</p>
      <button type="button" class="primary full-button" data-action="reload-expectations"${lockAttr}>${esc(t("Load Expectations From Curriculum"))}</button>
      <textarea id="expectation-list" aria-label="${esc(t("Expectations For This Class, One Per Line"))}" rows="${Math.max(8, expectationLines.split("\n").filter(Boolean).length + 1)}" spellcheck="false"${readAttr}>${esc(expectationLines)}</textarea>
      <button type="button" class="primary save" data-action="save-expectation-list"${lockAttr}>${esc(t("Save Expectation List"))}</button>`);
  const skillPanel = setupPanel("skills", active, `<p>${esc(t("Add learning skills by adding them to the list below, or press Load Learning Skills. One skill per line only."))}</p>
      <button type="button" class="primary full-button" data-action="load-learning-skills"${lockAttr}>${esc(t("Load Learning Skills"))}</button>
      <textarea id="skill-list" aria-label="${esc(t("Learning Skills, One Per Line"))}" rows="${Math.max(8, skillLines.split("\n").filter(Boolean).length + 1)}" spellcheck="false"${readAttr}>${esc(skillLines)}</textarea>
      <button type="button" class="primary save" data-action="save-skill-list"${lockAttr}>${esc(t("Save Learning Skills"))}</button>`);
  const behaviourPanel = setupPanel("behaviour", active, `<p>${esc(t("Add behaviour expectations by adding them to the list below, or press Load Suggested Behaviour Expectations. One expectation per line only."))}</p>
      <button type="button" class="primary full-button" data-action="load-behaviour-suggestions"${lockAttr}>${esc(t("Load Suggested Behaviour Expectations"))}</button>
      <textarea id="behaviour-list" aria-label="${esc(t("Behaviour Expectations, One Per Line"))}" rows="${Math.max(8, behaviourLines.split("\n").filter(Boolean).length + 1)}" spellcheck="false"${readAttr}>${esc(behaviourLines)}</textarea>
      <button type="button" class="primary save" data-action="save-behaviour-list"${lockAttr}>${esc(t("Save Behaviour Expectation List"))}</button>`);
  const settingsPanel = setupPanel("settings", active, `${subscriptionPanel()}${backupPanel()}${appSettingsPanel()}
    <p class="sub address-note">${esc(t("This copy of Gather is open at {address}. A sign-in and the class data saved in the browser stay on this address. Another Gather address keeps its own sign-in and its own class data.", { address: location.origin }))}</p>`);
  return `<div class="stack">
    <div class="setup-switch">
      <div class="setup-tabs" role="tablist" aria-label="${esc(t("Class setup"))}">${tabs}</div>
      ${setupPanel("google", active, googleSetupBody())}
      ${coursePanel}
      ${studentPanel}
      ${expectationPanel}
      ${skillPanel}
      ${behaviourPanel}
      ${settingsPanel}
    </div>
  </div>`;
}

function preparedEntry(course, capture) {
  if (!capture || !capture.touched) return { error: "Choose a level." };
  if (!expectationReady(course, capture)) return { error: "Choose an expectation, or write a custom one." };
  let expectationId = capture.expectationId;
  let expectationLabel = "";
  const behaviourEntry = capture.record === "behaviour";
  const skillEntry = capture.record === "skill";
  if (behaviourEntry) {
    const found = knownBehaviour(course, capture.expectationId);
    expectationId = found?.id || null;
    expectationLabel = found?.label || "Behaviour";
  } else if (skillEntry) {
    const found = knownSkill(course, capture.expectationId);
    expectationId = found?.id || null;
    expectationLabel = found?.label || "Learning Skill";
  } else if (capture.expectationId === "custom") {
    const text = capture.customText.trim();
    expectationLabel = text;
    if (capture.saveCustom) {
      const label = buttonLabel(text);
      const existing = course.expectations.find((item) => item.label.toLowerCase() === label.toLowerCase() || item.detail.trim().toLowerCase() === text.toLowerCase());
      if (existing) {
        expectationId = existing.id;
        expectationLabel = existing.detail || existing.label;
      } else {
        const created = { id: uid("exp"), label, detail: text };
        course.expectations.push(created);
        expectationId = created.id;
        expectationLabel = created.detail;
      }
    } else expectationId = null;
    if (expectationId) {
      const draft = classDraft(course.id);
      draft.text = "";
      draft.saveCustom = true;
    }
  } else {
    const found = knownExpectation(course, capture.expectationId);
    if (isUserExpectation(found)) {
      const text = capture.customText.trim();
      found.detail = text;
      found.label = buttonLabel(text);
      expectationId = found.id;
      expectationLabel = text;
      for (const entry of course.entries) {
        if (entry.expectationId === found.id && entry.id !== capture.entryId) entry.expectationLabel = text;
      }
    } else expectationLabel = found?.label || "Expectation";
  }
  const date = capture.date || ui.date;
  const session = ensureSession(course, date);
  return {
    behaviourEntry,
    expectationId,
    payload: {
      sessionId: session.id,
      date,
      studentId: capture.studentId,
      kind: capture.kind,
      record: behaviourEntry ? "behaviour" : "assessment",
      expectationId,
      expectationLabel,
      level: levelFromPercent(capture.percent).id,
      percent: Number(capture.percent),
      note: capture.note.trim(),
      photo: photoSrc(capture.photo),
      audio: audioSrc(capture.audio),
    },
  };
}

function rememberEntryChoice(course, payload, behaviourEntry, expectationId) {
  const skill = !behaviourEntry && knownSkill(course, expectationId);
  if (behaviourEntry) {
    ui.stick = { kind: payload.kind, expectationId: expectationId || null, record: "behaviour" };
    ui.behaviourFocus[course.id] = expectationId || "";
    ui.skillFocus[course.id] = "";
    ui.focus[course.id] = "";
  } else if (skill) {
    ui.stick = { kind: payload.kind, expectationId: expectationId || null, record: "skill" };
    ui.skillFocus[course.id] = expectationId || "";
    ui.behaviourFocus[course.id] = "";
    ui.focus[course.id] = "";
  } else {
    ui.stick = { kind: payload.kind, expectationId: expectationId || ui.stick.expectationId, record: "assessment" };
    ui.behaviourFocus[course.id] = "";
    ui.skillFocus[course.id] = "";
    if (expectationId) ui.focus[course.id] = expectationId;
  }
}

function saveCapture(course) {
  const capture = ui.capture;
  const customField = document.getElementById("custom-expectation");
  if (capture && customField) capture.customText = customField.value;
  const prepared = preparedEntry(course, capture);
  if (prepared.error) {
    showToast(prepared.error);
    if (prepared.error.startsWith("Choose an expectation")) render();
    return;
  }
  const { behaviourEntry, expectationId, payload } = prepared;
  const studentIds = !capture.entryId && ui.quickEntry?.studentIds?.length ? ui.quickEntry.studentIds : [capture.studentId];
  if (capture.entryId) {
    const existing = course.entries.find((item) => item.id === capture.entryId);
    if (existing) Object.assign(existing, payload);
  } else {
    const createdAt = new Date().toISOString();
    for (const studentId of studentIds) {
      course.entries.push({ id: uid("ev"), createdAt, ...payload, studentId });
    }
  }
  rememberEntryChoice(course, payload, behaviourEntry, expectationId);
  if (studentIds.length > 1 && ui.multi) ui.multi.ids = [];
  const fromQuick = Boolean(ui.quickEntry);
  ui.quickEntry = null;
  ui.capture = null;
  if (fromQuick) {
    modalEl.classList.remove("quick-entry");
    if (modalEl.open) modalEl.close();
  }
  persist();
  const savedLevel = t(levelById(payload.level).name);
  showToast(studentIds.length > 1
    ? t("{count} entries saved · {level}", { count: studentIds.length, level: savedLevel })
    : t("{kind} saved · {level}", { kind: t(behaviourEntry ? "Behaviour" : kindById(payload.kind).label), level: savedLevel }));
  warnIfGoogleMissing();
  const backToStudent = parseRoute().returnTo === "student";
  if (!capture.entryId && !backToStudent) scrollTilesToTop = true;
  if (capture.entryId && backToStudent) {
    ui.entriesOpen[capture.studentId] = true;
    scrollStudentEntries = capture.studentId;
  }
  const next = backToStudent ? studentHref(course.id, capture.studentId) : hrefFor(course.id);
  if ((location.hash || "#/") !== next) location.hash = next;
  else render();
}

async function saveMultipleEntries(course) {
  const source = classEntrySource(course);
  if (!expectationReady(course, source)) {
    showToast("Choose an expectation, or write a custom one.");
    return;
  }
  if (!source.touched) {
    showToast("Choose a level.");
    return;
  }
  const students = seatedStudents(course).filter((student) => ui.multi.ids.includes(student.id));
  if (!students.length) {
    showToast("Choose at least one student.");
    return;
  }
  const preview = entryPreview(course, source);
  const topic = preview.topic ? ` Topic: ${preview.topic}.` : "";
  const activity = source.note ? ` Activity: ${source.note}.` : "";
  const listLabel = preview.behaviourEntry ? "Behaviour · " : source.record === "skill" ? "Learning Skill · " : "";
  const summary = `${formatDate(source.date)} · ${listLabel}${kindById(source.kind).label} · ${preview.label} · ${preview.level.name} · ${source.percent}%.${topic}${activity}`;
  const names = students.map((student) => `<li>${esc(studentName(student))}</li>`).join("");
  const ok = await confirmDetails({
    title: `Create this entry for ${students.length} ${students.length === 1 ? "student" : "students"}?`,
    body: `<p>${esc(summary)}</p><ul class="confirm-list">${names}</ul>`,
    confirmLabel: "Create Entries",
  });
  if (!ok) return;
  const prepared = preparedEntry(course, source);
  if (prepared.error) {
    showToast(prepared.error);
    return;
  }
  const createdAt = new Date().toISOString();
  for (const student of students) {
    course.entries.push({ id: uid("ev"), createdAt, ...prepared.payload, studentId: student.id });
  }
  rememberEntryChoice(course, prepared.payload, prepared.behaviourEntry, prepared.expectationId);
  ui.multi = null;
  persist();
  showToast(t(students.length === 1 ? "{count} entry saved · {level}" : "{count} entries saved · {level}", { count: students.length, level: t(levelById(prepared.payload.level).name) }));
  warnIfGoogleMissing();
  scrollTilesToTop = true;
  render();
}

function ensureMark(course, studentId) {
  if (!course.marks[studentId]) course.marks[studentId] = { level: null, percent: null, comment: "" };
  return course.marks[studentId];
}

function folderNameFor(course) {
  const used = new Set();
  for (const item of db.courses || []) {
    let name = classFolderName(item);
    if (used.has(name)) name = `${name} ${String(item.id || "").slice(-4)}`.slice(0, 120);
    used.add(name);
    if (item.id === course.id) return name;
  }
  return classFolderName(course);
}

async function findClassFolder(token, folderId, course) {
  const wanted = folderNameFor(course);
  const folders = await listChildFolders(token, folderId);
  const byProperty = folders.find((folder) => folder.appProperties?.courseId === course.id);
  if (byProperty) return byProperty;
  const byName = folders.find((folder) => folder.name === wanted);
  if (byName) return byName;
  for (const folder of folders) {
    const files = await listChildFiles(token, folder.id);
    const csv = files.find((file) => String(file.name || "").toLowerCase() === "class.csv");
    if (!csv) continue;
    try {
      const parsed = stateFromCsv(await downloadDriveFile(token, csv.id));
      if (parsed.courses?.some((item) => item.id === course.id)) return folder;
    } catch {
      /* A folder that is not a class folder stays untouched. */
    }
  }
  return null;
}

async function trashSyncedClass(course) {
  const token = storedGoogleToken();
  const folder = storedFolder();
  if (!token?.token || !canListDrive(token.scope) || !folder?.id) {
    showToast("Sign in before the class folder can be deleted from the sync folder.");
    return;
  }
  try {
    const classFolder = await findClassFolder(token.token, folder.id, course);
    let removed = false;
    if (classFolder?.id) {
      await trashDriveFile(token.token, classFolder.id);
      removed = true;
    }
    const oldName = classCsvName(course);
    if (await trashClassCsv(token.token, folder.id, oldName)) removed = true;
    showToast(removed ? "The class folder was deleted from the sync folder." : "There is no class folder for this class in the sync folder.");
  } catch (error) {
    showToast(error.message || "The class folder could not be deleted from the sync folder.");
  }
}

function classExports() {
  const used = new Set();
  return (db.courses || []).map((course) => {
    const packed = courseZipBytes(course);
    let name = packed.name;
    if (used.has(name)) name = name.replace(/\.zip$/i, ` ${String(course.id || "").slice(-4)}.zip`);
    used.add(name);
    return { name, bytes: packed.bytes, file: new File([packed.bytes], name, { type: "application/zip" }) };
  });
}

function downloadClassFile(name, bytes) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function downloadClassFiles() {
  const files = classExports();
  files.forEach((item, index) => {
    window.setTimeout(() => downloadClassFile(item.name, item.bytes), index * 400);
  });
  return files.map((item) => item.name);
}

function isCopiedFileName(name) {
  return /^(copy of|copie de)\s+/i.test(String(name || "").trim());
}

function asImportableCourse(course, fileName, usedIds) {
  const copied = isCopiedFileName(fileName);
  if (!copied && !usedIds.has(course.id)) {
    usedIds.add(course.id);
    return course;
  }
  const next = JSON.parse(JSON.stringify(course));
  next.id = uid("course");
  next.importFileName = fileName || "";
  const label = String(fileName || "").replace(/\.csv$/i, "").trim();
  if (label) next.name = label;
  usedIds.add(next.id);
  return next;
}

async function coursesFromCsvFiles(token, files, { keepCopies = false } = {}) {
  const byId = new Map();
  const copies = [];
  const usedIds = new Set();
  for (const file of files) {
    const text = await downloadDriveFile(token, file.id);
    try {
      const parsed = stateFromCsv(text);
      if (!Array.isArray(parsed.courses) || !parsed.courses.length) continue;
      await keepClassFile(token, file);
      for (const course of parsed.courses) {
        if (keepCopies) copies.push(asImportableCourse(course, file.name, usedIds));
        else {
          const previous = byId.get(course.id);
          if (!previous || (course.entries?.length || 0) >= (previous.entries?.length || 0)) byId.set(course.id, course);
        }
      }
    } catch {
      /* A CSV that is not a class file stays untouched. */
    }
  }
  return keepCopies ? copies : [...byId.values()];
}

async function courseFromClassFolder(token, folder) {
  const files = await listChildFiles(token, folder.id);
  const csvFile = files.find((file) => String(file.name || "").toLowerCase() === "class.csv");
  if (!csvFile) return [];
  const csv = await downloadDriveFile(token, csvFile.id);
  const parsed = stateFromCsv(csv);
  if (!parsed.courses?.length) return [];
  const media = new Map();
  const children = await listChildFolders(token, folder.id);
  for (const child of children) {
    const directory = child.name === "voice memos" ? "voice memos" : child.name === "images" ? "images" : "";
    if (!directory) continue;
    for (const file of await listChildFiles(token, child.id)) {
      media.set(`${directory}/${file.name}`, await downloadDriveBytes(token, file.id));
    }
  }
  const needed = new Set(courseMediaPaths(csv));
  for (const path of needed) {
    if (!media.has(path)) {
      /* A missing photo or voice memo stays empty rather than blocking the class. */
    }
  }
  return parsed.courses.map((course) => inflateCourseMedia(course, media));
}

async function readClassesFromFolder(token, folderId) {
  const byId = new Map();
  const remember = (course) => {
    if (!course?.id) return;
    const previous = byId.get(course.id);
    if (!previous || (course.entries?.length || 0) >= (previous.entries?.length || 0)) byId.set(course.id, course);
  };
  for (const folder of await listChildFolders(token, folderId)) {
    try {
      for (const course of await courseFromClassFolder(token, folder)) remember(course);
    } catch {
      /* A folder that is not a class folder stays untouched. */
    }
  }
  const loose = await coursesFromCsvFiles(token, await listCsvFiles(token, folderId));
  for (const course of loose) {
    if (!byId.has(course.id)) remember(course);
  }
  return [...byId.values()];
}

function mergeImportedCourses(current, incoming) {
  const byId = new Map((current || []).map((course) => [course.id, course]));
  for (const course of incoming || []) {
    const previous = byId.get(course.id);
    if (!previous || (course.entries?.length || 0) >= (previous.entries?.length || 0)) byId.set(course.id, course);
  }
  return [...byId.values()];
}

function askCopiedCsvChoice(folderName, foundCount) {
  const lead = t("Choose any older class files in {folder}. A file you select can be imported, including a copy.", { folder: folderName });
  const continueButton = foundCount ? `<button class="primary" value="continue" type="submit">${esc(t("Continue"))}</button>` : "";
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Import Classes"))}</h2><p>${esc(lead)}</p><menu class="stack-menu">
    <button class="primary" value="choose" type="submit">${esc(t("Choose Files"))}</button>
    ${continueButton}
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
  </menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    let choice = "";
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        choice = button.value;
      });
    });
    modalEl.addEventListener("close", () => {
      const value = choice || modalEl.returnValue;
      resolve(value === "choose" || value === "continue" ? value : "");
    }, { once: true });
  });
}

async function recoverClassFiles(token, folderId) {
  const choose = await confirmAction(t("Gather cannot open the older class files from this Google account yet. Choose those files so they can be loaded again."), "Choose Files");
  if (!choose) return [];
  const files = await pickClassCsvFiles(token, folderId, t("Choose Files"));
  return coursesFromCsvFiles(token, files);
}

function applyRemoteClasses(remoteCourses, { includeNew = true, newCourses = null } = {}) {
  if (!remoteCourses.length) return 0;
  if (!includeNew && coursesOnlyInFolder(db.courses, remoteCourses).length === remoteCourses.length) return 0;
  let incoming = remoteCourses;
  let held = [];
  if (includeNew) {
    const limited = allowedIncomingCourses(remoteCourses);
    incoming = limited.allowed;
    held = limited.held;
    if (newCourses) newCourses = allowedIncomingCourses(newCourses).allowed;
  }
  incoming = incoming.filter((course) => {
    const local = db.courses.find((item) => item.id === course.id);
    return !local || !courseReadOnly(local);
  });
  if (newCourses) {
    newCourses = newCourses.filter((course) => {
      const local = db.courses.find((item) => item.id === course.id);
      return !local || !courseReadOnly(local);
    });
  }
  const before = db.courses.reduce((sum, course) => sum + course.entries.length, 0);
  const email = db.backupEmail;
  const last = db.lastCourseId;
  const ready = db.ready;
  db = normalizeState({
    ...db,
    courses: mergeCourses(db.courses, incoming, { includeNew, newCourses }),
    lastCourseId: last,
    backupEmail: email,
  });
  db.backupEmail = email;
  db.ready = ready || db.courses.length > 0;
  reapplyRestoredEntries();
  saveLocal();
  const after = db.courses.reduce((sum, course) => sum + course.entries.length, 0);
  if (held.length) {
    upgradePrompt = t("{count} more classes are in the Google folder. Subscribe to Gather Plus to add them.", { count: held.length });
  }
  return Math.max(0, after - before);
}

async function saveClassesToFolder(token, folderId, { merge = true, includeNew = false } = {}) {
  let added = 0;
  if (merge) added = applyRemoteClasses(await readClassesFromFolder(token, folderId), { includeNew });
  if (!db.courses.length) return { names: [], added, created: [] };
  const folderName = storedFolder()?.name || "the sync folder";
  const missing = [];
  const names = [];
  for (const course of db.courses) {
    const name = folderNameFor(course);
    names.push(name);
    const existing = await findClassFolder(token, folderId, course);
    if (!existing) missing.push(name);
    await saveCourseFolder(token, folderId, course, name, existing);
    await removeOldClassCsv(token, folderId, course);
  }
  if (missing.length === 1) showToast("There is no class folder for {name} in {folder}. A new folder will be created there.", { name: missing[0], folder: folderName });
  else if (missing.length) showToast("There is no class folder for {count} classes in {folder}. New folders will be created there.", { count: missing.length, folder: folderName });
  return { names, added, created: missing };
}

async function saveCourseFolder(token, parentId, course, name, existing) {
  const folder = existing || await ensureChildFolder(token, parentId, name, { gather: "class-folder", courseId: course.id });
  if (existing && existing.name !== name) await renameDriveFile(token, folder.id, name);
  const packed = packCourse(course);
  const images = await ensureChildFolder(token, folder.id, "images");
  const voices = await ensureChildFolder(token, folder.id, "voice memos");
  const kept = new Set();
  for (const file of packed.files) {
    const directory = file.path.startsWith("images/") ? images : voices;
    const fileName = file.path.split("/").pop();
    kept.add(`${directory.id}/${fileName}`);
    await uploadDriveBytes(token, directory.id, fileName, file.bytes, file.mime || "application/octet-stream");
  }
  for (const directory of [images, voices]) {
    for (const file of await listChildFiles(token, directory.id)) {
      if (!kept.has(`${directory.id}/${file.name}`)) await trashDriveFile(token, file.id);
    }
  }
  await uploadDriveBytes(token, folder.id, "class.csv", new TextEncoder().encode(packed.csv), "text/csv");
}

async function removeOldClassCsv(token, folderId, course) {
  const files = await listCsvFiles(token, folderId);
  for (const file of files) {
    try {
      const parsed = stateFromCsv(await downloadDriveFile(token, file.id));
      if (!parsed.courses?.some((item) => item.id === course.id)) continue;
      await trashDriveFile(token, file.id);
    } catch {
      /* An older file that cannot be read stays in the folder. */
    }
  }
}

function savedClassMessage(names, folderName) {
  if (names.length === 1) return `Saved ${names[0]} in ${folderName}.`;
  return `Saved ${names.length} class files in ${folderName}.`;
}

function folderClassLabel(course) {
  const code = course.code || course.name || "Class";
  const period = course.period ? `Period ${course.period}` : "No Period";
  const file = course.importFileName ? ` · ${course.importFileName}` : "";
  return `${code} · ${period}${file}`;
}

function askImportFolderClasses(courses) {
  const items = courses.map((course, index) => `<li><label class="check"><input type="checkbox" name="import-course" value="${index}" checked /> ${esc(folderClassLabel(course))}</label></li>`).join("");
  const lead = courses.length === 1
    ? t("This class is in the Google folder and is not on this device. Choose it to import, or sync only the classes already on this device.")
    : t("These classes are in the Google folder and are not on this device. Choose which ones to import, or sync only the classes already on this device.");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Classes in the Google Folder"))}</h2><p>${esc(lead)}</p><ul class="import-list">${items}</ul><p class="sub" id="import-choice-note"></p><menu class="stack-menu">
    <button class="primary" value="import" type="submit">${esc(t("Import Selected Classes"))}</button>
    <button class="primary" value="match" type="submit">${esc(t("Sync Matching Classes Only"))}</button>
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
  </menu></form>`;
  const form = modalEl.querySelector("form");
  let choice = null;
  form.addEventListener("submit", (event) => {
    const value = event.submitter?.value || "";
    if (value === "match") {
      choice = { includeNew: false, courses: [] };
      return;
    }
    if (value !== "import") {
      choice = null;
      return;
    }
    const picked = [...form.querySelectorAll("input[name='import-course']:checked")].map((box) => courses[Number(box.value)]).filter(Boolean);
    if (!picked.length) {
      event.preventDefault();
      const note = document.getElementById("import-choice-note");
      if (note) note.textContent = "Choose at least one class, or sync only the classes already on this device.";
      return;
    }
    choice = { includeNew: true, courses: picked };
  });
  modalEl.showModal();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => resolve(choice), { once: true });
  });
}

function askConfirmFolderImport(courses, folderName) {
  const items = courses.map((course, index) => `<li><label class="check"><input type="checkbox" name="import-course" value="${index}" checked /> ${esc(folderClassLabel(course))}</label></li>`).join("");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Import Classes"))}</h2><p>${esc(t("These classes are in {folder}. Choose which ones to import into Gather.", { folder: folderName }))}</p><ul class="import-list">${items}</ul><p class="sub" id="import-choice-note"></p><menu class="stack-menu">
    <button class="primary" value="import" type="submit">${esc(t("Import"))}</button>
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
  </menu></form>`;
  const form = modalEl.querySelector("form");
  let choice = null;
  form.addEventListener("submit", (event) => {
    if ((event.submitter?.value || "") !== "import") {
      choice = null;
      return;
    }
    const picked = [...form.querySelectorAll("input[name='import-course']:checked")].map((box) => courses[Number(box.value)]).filter(Boolean);
    if (!picked.length) {
      event.preventDefault();
      const note = document.getElementById("import-choice-note");
      if (note) note.textContent = t("Choose at least one class.");
      return;
    }
    choice = picked;
  });
  modalEl.showModal();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => resolve(choice), { once: true });
  });
}

async function importClassesFromFolder() {
  if (driveBusy) return;
  if (!googleAccountReady()) {
    showToast("Sign in first.");
    return;
  }
  const folder = storedFolder();
  if (!folder) {
    showToast("Choose a folder first.");
    return;
  }
  const before = syncStatus;
  driveBusy = true;
  setSyncStatus("syncing");
  try {
    if (await beginDriveFolder("import-folder")) {
      sessionStorage.setItem("class-record-google-import", "1");
      return;
    }
    const saved = storedGoogleToken();
    if (!saved?.token || !canListDrive(saved.scope)) {
      showToast("Sign in first.");
      setSyncStatus(before);
      return;
    }
    let remote = await readClassesFromFolder(saved.token, folder.id);
    const copies = await askCopiedCsvChoice(folder.name, remote.length);
    if (copies === "choose") {
      const files = await pickClassCsvFiles(saved.token, folder.id, t("Choose older class files"));
      if (!files.length && !remote.length) {
        showToast("Import cancelled.");
        setSyncStatus(before);
        return;
      }
      const picked = await coursesFromCsvFiles(saved.token, files, { keepCopies: true });
      if (files.length && !picked.length && !remote.length) {
        showToast("Those files are not Gather class files.");
        setSyncStatus(before);
        return;
      }
      remote = mergeImportedCourses(remote, picked);
    } else if (copies !== "continue") {
      showToast("Import cancelled.");
      setSyncStatus(before);
      return;
    }
    if (!remote.length) {
      showToast("There are no class folders in {folder}.", { folder: folder.name });
      setSyncStatus(before);
      return;
    }
    const selected = await askConfirmFolderImport(remote, folder.name);
    if (!selected?.length) {
      showToast("Import cancelled.");
      setSyncStatus(before);
      return;
    }
    applyRemoteClasses(selected, { includeNew: true });
    if (!db.lastCourseId) db.lastCourseId = db.courses[0]?.id || null;
    db.ready = true;
    saveLocal();
    showToast(selected.length === 1 ? "Imported {name} from {folder}." : "Imported {count} classes from {folder}.", selected.length === 1 ? { name: folderClassLabel(selected[0]), folder: folder.name } : { count: selected.length, folder: folder.name });
    setSyncStatus(before);
    render();
    if (upgradePrompt) showUpgradeDialog(upgradePrompt);
  } catch (error) {
    showToast(error.message || "The class files could not be read.");
    setSyncStatus("error");
  } finally {
    driveBusy = false;
    if (driveSyncQueued) {
      driveSyncQueued = false;
      scheduleDriveSync();
    }
  }
}

function chooseBackupMode() {
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Backup Class to Zip File"))}</h2><p>${esc(t("Email the zip file, or download it."))}</p><menu class="stack-menu">
    <button class="primary" value="email" type="submit">${esc(t("Email the Zip File"))}</button>
    <button class="primary" value="download" type="submit">${esc(t("Download the Zip File"))}</button>
    <button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button>
  </menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    let choice = "";
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        if (button.value === "email" || button.value === "download" || button.value === "cancel") choice = button.value;
      });
    });
    modalEl.addEventListener("close", () => {
      const value = choice || modalEl.returnValue;
      resolve(value === "email" || value === "download" ? value : "");
    }, { once: true });
  });
}

function askEmail() {
  const preset = googleEmail(googleAccountEmail()) || db.backupEmail || "";
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Email The Zip"))}</h2><p>${esc(t("Each class is its own zip file, named with the course, the year, and the period. The files download, then your mail app opens. Attach the zip files to the message."))}</p><label class="field">${esc(t("Email Address"))}<input id="backup-email" type="email" required value="${esc(preset)}" placeholder="name@school.ca" /></label><menu><button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button><button class="primary" value="ok" type="submit">${esc(t("Email Zip"))}</button></menu></form>`;
  const input = modalEl.querySelector("#backup-email");
  modalEl.showModal();
  input.focus();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => resolve(modalEl.returnValue === "ok" ? input.value.trim() : ""), { once: true });
  });
}

async function emailBackup() {
  const email = await askEmail();
  if (!email) return;
  db.backupEmail = email;
  persist();
  const files = classExports();
  if (!files.length) {
    showToast("There is no class to save.");
    return;
  }
  if (navigator.canShare?.({ files: files.map((item) => item.file) })) {
    try {
      await navigator.share({ files: files.map((item) => item.file), title: "Gather backup", text: `Gather backup for ${email}` });
      markBackupReminded();
      showToast(t("Shared. Send the zip files to {email}.", { email }));
      return;
    } catch (error) {
      if (error?.name === "AbortError") return;
    }
  }
  const names = downloadClassFiles();
  window.location.href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent("Gather backup")}&body=${encodeURIComponent(`Attach ${names.join(", ")}. Import a file to update that class. Other classes stay.`)}`;
  markBackupReminded();
  showToast("Zip files downloaded. Attach them to the email.");
}

async function backupClassFiles() {
  const choice = await chooseBackupMode();
  if (!choice) return;
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (choice === "download") {
    const names = downloadClassFiles();
    if (!names.length) {
      showToast("There is no class to save.");
      return;
    }
    showToast(names.length === 1 ? "Zip file downloaded." : `${names.length} zip files downloaded.`);
    return;
  }
  return emailBackup();
}

const BACKUP_REMIND_KEY = "class-record-backup-remind-days";
const BACKUP_REMIND_LAST_KEY = "class-record-backup-last";
let backupRemindOffered = false;

function backupRemindDays() {
  const count = Number(localStorage.getItem(BACKUP_REMIND_KEY));
  return Number.isInteger(count) && count >= 1 && count <= 365 ? count : 0;
}

function markBackupReminded() {
  localStorage.setItem(BACKUP_REMIND_LAST_KEY, todayISO());
}

function backupDue() {
  const days = backupRemindDays();
  if (!days || !db.courses.length) return false;
  const last = localStorage.getItem(BACKUP_REMIND_LAST_KEY) || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(last)) return true;
  return todayISO() >= isoPlusDays(last, days);
}

function maybeRemindBackup() {
  if (backupRemindOffered || !guideSettled) return;
  setTimeout(() => {
    if (backupRemindOffered || modalEl.open || parseRoute().name === "signin" || !backupDue()) return;
    backupRemindOffered = true;
    askBackupReminder();
  }, 1200);
}

function askBackupReminder() {
  const days = backupRemindDays();
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view", "day-entries");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Email a zip backup"))}</h2><p>${esc(t("It is time to email a backup of your class zip files. This reminder repeats every {count} days.", { count: days }))}</p><menu class="stack-menu"><button class="primary" value="email" type="submit">${esc(t("Email the Zip File"))}</button><button class="ghost" value="later" type="submit">${esc(t("Later"))}</button></menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    let choice = "";
    modalEl.querySelectorAll("button[value]").forEach((button) => {
      button.addEventListener("click", () => {
        choice = button.value;
      });
    });
    modalEl.addEventListener("close", () => {
      const value = choice || modalEl.returnValue;
      if (value === "email") emailBackup();
      else markBackupReminded();
      resolve(value);
    }, { once: true });
  });
}

function googleEmail(value) {
  const clean = String(value || "").trim().slice(0, 120);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : "";
}

function storedFolder() {
  try {
    const folder = JSON.parse(localStorage.getItem("class-record-google-folder") || "");
    if (!folder?.id) return null;
    return { id: String(folder.id), name: String(folder.name || "Folder").slice(0, 120) };
  } catch {
    return null;
  }
}

function showFolderChoice(name) {
  const button = document.getElementById("google-folder-name");
  if (!button) return;
  const visible = googleSignedIn() ? name : "";
  button.textContent = visible || t("Choose Folder");
  button.classList.toggle("is-empty", !visible);
}

function rememberFolder(folder) {
  const saved = { id: String(folder.id), name: String(folder.name || "Folder").slice(0, 120) };
  localStorage.setItem("class-record-google-folder", JSON.stringify(saved));
  showFolderChoice(saved.name);
}

function whenGuideClosed() {
  return new Promise((resolve) => {
    const ready = () => {
      if (modalEl.open && modalEl.querySelector(".guide")) {
        modalEl.addEventListener("close", () => resolve(), { once: true });
        return;
      }
      resolve();
    };
    requestAnimationFrame(() => requestAnimationFrame(ready));
  });
}

function askCreateGatherFolder() {
  modalEl.classList.remove("drive-folder", "photo-view");
  modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Create a Gather Folder"))}</h2><p>${esc(t("No Gather folder is available yet. Create a folder named Gather in My Drive for your class files?"))}</p><menu class="stack-menu"><button class="primary" value="create" type="submit">${esc(t("Create Folder"))}</button><button class="primary" value="choose" type="submit">${esc(t("Choose Existing"))}</button></menu></form>`;
  modalEl.showModal();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => {
      const value = modalEl.returnValue;
      resolve(value === "create" || value === "choose" ? value : "");
    }, { once: true });
  });
}

async function useGatherFolder(token, { create = false } = {}) {
  if (storedFolder()) return;
  const existing = await findGatherFolder(token);
  if (existing) {
    rememberFolder(existing);
    showToast("Google folder set to Gather.");
    autoDriveSync();
    return;
  }
  if (!create) return;
  const created = await createGatherFolder(token);
  rememberFolder(created);
  showToast("Created a Gather folder in My Drive.");
  autoDriveSync();
}

let gatherOffer = null;

function offerGatherFolder() {
  if (gatherOffer || storedFolder() || !googleSignedIn()) return gatherOffer;
  if (sessionStorage.getItem("class-record-gather-folder-declined") === "1") return gatherOffer;
  gatherOffer = (async () => {
    const saved = storedGoogleToken();
    if (saved?.token && canListDrive(saved.scope)) {
      try {
        const existing = await findGatherFolder(saved.token);
        if (existing) {
          if (!storedFolder()) {
            rememberFolder(existing);
            showToast("Google folder set to Gather.");
            autoDriveSync();
          }
          return;
        }
      } catch (error) {
        showToast(error.message || "The Gather folder could not be checked.");
        return;
      }
    }
    await whenGuideClosed();
    if (storedFolder() || modalEl.open) return;
    const choice = await askCreateGatherFolder();
    if (choice === "choose") {
      await chooseDriveFolder(document.getElementById("google-folder-name"));
      return;
    }
    if (choice !== "create") {
      sessionStorage.setItem("class-record-gather-folder-declined", "1");
      return;
    }
    if (await beginDriveFolder("gather-folder")) return;
    const current = storedGoogleToken();
    if (!current?.token) return;
    try {
      await useGatherFolder(current.token, { create: true });
    } catch (error) {
      showToast(error.message || "The Gather folder could not be created.");
    }
  })();
  return gatherOffer;
}

let googleAccessCheck = null;

function checkGoogleAccess({ redirectNow = false } = {}) {
  if (!storedGoogleToken()) {
    refreshGoogleFields();
    if (googleAccountEmail()) {
      const visible = document.visibilityState === "visible";
      restoreGoogleSession({ redirect: visible, force: redirectNow && visible }).finally(() => refreshGoogleFields());
    }
    return;
  }
  if (googleAccessCheck) return;
  googleAccessCheck = confirmGoogleAccess().catch(() => false).finally(() => {
    googleAccessCheck = null;
    refreshGoogleFields();
  });
}

function refreshGoogleFields() {
  const signIn = document.getElementById("google-sign-in-label");
  const signedIn = googleSignedIn();
  const account = document.getElementById("google-account-email");
  if (account) account.textContent = signedIn ? (googleAccountEmail() || t("Not signed in")) : t("Not signed in");
  showFolderChoice(signedIn ? (storedFolder()?.name || "") : "");
  if (signIn) {
    signIn.textContent = signInLabel();
    signIn.closest("button")?.classList.toggle("is-signed-in", signedIn);
  }
  const signOut = document.getElementById("google-sign-out");
  if (signOut) signOut.disabled = !signedIn;
  paintDeviceStatus();
}

function askDriveFolder(token) {
  const stack = [{ id: "root", name: t("My Drive"), driveId: "" }];
  let request = 0;
  modalEl.classList.add("drive-folder");
  modalEl.classList.remove("note-picker", "guide-dialog", "photo-view");
  const paint = async () => {
    const here = stack[stack.length - 1];
    const ticket = ++request;
    modalEl.innerHTML = `<form method="dialog"><h2>${esc(t("Choose Folder"))}</h2><p class="folder-path">${esc(stack.map((item) => item.name).join(" / "))}</p><div class="folder-list"><p>${esc(t("Loading folders."))}</p></div><menu><button class="ghost" type="button" data-folder-back ${stack.length > 1 ? "" : "hidden"}>${esc(t("Back"))}</button><button class="ghost" value="cancel" type="submit">${esc(t("Cancel"))}</button><button class="primary" value="ok" type="submit">${esc(t("Use This Folder"))}</button></menu></form>`;
    if (!modalEl.open) modalEl.showModal();
    try {
      const choice = await listFolderChoices(token, here.id, here.driveId);
      if (ticket !== request || !modalEl.open) return;
      const buttons = [
        ...choice.folders.map((folder) => `<button type="button" data-open-folder="${esc(folder.id)}" data-folder-name="${esc(folder.name)}">${esc(folder.name)}</button>`),
      ];
      const shared = choice.drives.map((drive) => `<button type="button" data-open-drive="${esc(drive.id)}" data-folder-name="${esc(drive.name)}">${esc(drive.name)}</button>`);
      const list = modalEl.querySelector(".folder-list");
      if (!list) return;
      list.innerHTML = `${buttons.join("") || `<p>${esc(t("No folders in this folder."))}</p>`}${shared.length ? `<p class="folder-heading">${esc(t("Shared drives"))}</p>${shared.join("")}` : ""}`;
    } catch (error) {
      if (ticket !== request || !modalEl.open) return;
      const list = modalEl.querySelector(".folder-list");
      if (list) list.innerHTML = `<p>${esc(t(error.message || "The folders could not be read."))}</p>`;
    }
  };
  const onClick = (event) => {
    const open = event.target.closest?.("[data-open-folder], [data-open-drive]");
    if (open) {
      const driveId = open.dataset.openDrive ? open.dataset.openDrive : stack[stack.length - 1].driveId;
      stack.push({ id: open.dataset.openDrive || open.dataset.openFolder, name: open.dataset.folderName || "Folder", driveId });
      paint();
      return;
    }
    if (event.target.closest?.("[data-folder-back]") && stack.length > 1) {
      stack.pop();
      paint();
    }
  };
  modalEl.addEventListener("click", onClick);
  paint();
  return new Promise((resolve) => {
    modalEl.addEventListener("close", () => {
      modalEl.removeEventListener("click", onClick);
      modalEl.classList.remove("drive-folder");
      const here = stack[stack.length - 1];
      resolve(modalEl.returnValue === "ok" && here?.id ? { id: here.id, name: here.name } : null);
    }, { once: true });
  });
}

async function chooseDriveFolder(button) {
  if (!googleSignedIn()) {
    showToast("Sign in first.");
    return;
  }
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    if (await beginDriveFolder()) return;
    const saved = storedGoogleToken();
    if (!saved?.token || !canListDrive(saved.scope)) {
      showToast("Sign in first.");
      return;
    }
    const folder = await askDriveFolder(saved.token);
    if (!folder) return;
    rememberFolder(folder);
    showToast(t("Google folder set to {name}.", { name: folder.name }));
    autoDriveSync({ loadNew: true });
  } catch (error) {
    showToast(error.message || "The folder could not be opened.");
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

function logOutGoogle() {
  if (!googleAccountEmail() && !storedGoogleToken()?.token) return;
  signOutGoogle();
  localStorage.removeItem("class-record-google-folder");
  sessionStorage.removeItem("class-record-gather-folder-declined");
  refreshGoogleFields();
  showToast("Signed out of Google.");
}

function openGoogleSetup() {
  beginGoogleSignIn().catch((error) => {
    showToast(error.message || "Google sign-in did not finish.");
  });
}

async function drivePull({ stay = false } = {}) {
  if (driveBusy) return;
  if (!googleAccountReady()) {
    if (!stay) return;
    const go = await confirmAction(t("Google is not signed in. Do you want to sign in?"), "Sign In");
    if (go) openGoogleSetup();
    return;
  }
  const folder = storedFolder();
  if (!folder) {
    offerGatherFolder();
    return;
  }
  const before = syncStatus;
  driveBusy = true;
  setSyncStatus("syncing");
  try {
    if (await beginDriveFolder()) {
      sessionStorage.setItem("class-record-google-pull", "1");
      return;
    }
    const saved = storedGoogleToken();
    if (!saved?.token) {
      showToast("Sign in first.");
      setSyncStatus(before);
      return;
    }
    const remote = await readClassesFromFolder(saved.token, folder.id);
    const added = applyRemoteClasses(remote, { includeNew: true });
    if (!db.lastCourseId && db.courses[0]) {
      db.lastCourseId = db.courses[0].id;
      saveLocal();
    }
    const generation = syncGeneration;
    const savedClasses = await saveClassesToFolder(saved.token, folder.id, { merge: false });
    if (syncGeneration !== generation) {
      setSyncStatus("pending");
    } else {
      noteDriveSync();
      setSyncStatus("saved");
    }
    const addedText = added ? ` ${added} new ${added === 1 ? "entry" : "entries"} added.` : "";
    const message = !remote.length
      ? savedClassMessage(savedClasses.names, folder.name)
      : `Synced ${savedClasses.names.length} ${savedClasses.names.length === 1 ? "class" : "classes"} from ${folder.name}.${addedText || " Everything in the folder is already on this device."}`;
    showToast(message);
    const place = stay ? window.scrollY : 0;
    render();
    if (upgradePrompt) showUpgradeDialog(upgradePrompt);
    if (stay) requestAnimationFrame(() => window.scrollTo(0, place));
  } catch (error) {
    showToast(error.message || "The class files could not be read.");
    setSyncStatus("error");
  } finally {
    driveBusy = false;
    if (driveSyncQueued) {
      driveSyncQueued = false;
      scheduleDriveSync();
    }
  }
}

function syncSlider() {
  const capture = ui.capture;
  const save = document.getElementById("save-entry");
  if (!capture || !save) return;
  const route = parseRoute();
  const course = courseById(route.courseId);
  const level = levelFromPercent(capture.percent);
  if (capture.touched) capture.level = level.id;
  for (const button of appEl.querySelectorAll("[data-action='pick-level']")) {
    button.setAttribute("aria-pressed", capture.touched && button.dataset.level === level.id ? "true" : "false");
  }
  const ready = capture.touched && course && expectationReady(course, capture);
  save.disabled = !ready;
  save.textContent = entrySaveLabel(course, capture);
}

async function onClick(event) {
  if (ignoreClick) {
    ignoreClick = false;
    event.preventDefault();
    return;
  }
  const wheelItem = event.target.closest(".wheel-item");
  if (wheelItem && appEl.contains(wheelItem)) {
    selectWheelItem(wheelItem);
    return;
  }
  if (!event.target.closest(".course-search")) closeCourseResults();
  const classOption = event.target.closest(".class-menu [data-course]");
  if (classOption && appEl.contains(classOption)) {
    chooseClass(classOption.dataset.course);
    return;
  }
  if (event.target.closest("#class-switch")) {
    toggleClassMenu();
    return;
  }
  if (!event.target.closest(".class-pick")) closeClassMenu();
  const target = event.target.closest("[data-action]");
  const inQuick = Boolean(ui.quickEntry) && modalEl.contains(target);
  if (!target || (!appEl.contains(target) && !inQuick && !toastEl.contains(target))) return;
  const action = target.dataset.action;
  const route = parseRoute();
  const course = courseById(route.courseId);
  if (action === "renew-plus") {
    showUpgradeDialog(t("This extra class is read-only until Gather Plus is renewed."));
    return;
  }
  if (action === "unlock-plus") {
    openPlusUnlock();
    return;
  }
  if (courseReadOnly(course) && !READONLY_OK_ACTIONS.has(action)) {
    refuseReadOnly(course);
    return;
  }
  if (action === "pick-course") {
    applyCoursePick(target.dataset.code);
    return;
  }
  if (action === "email-backup") return backupClassFiles();
  if (action === "drive-pull") return drivePull({ stay: target.classList.contains("sync-icon") || Boolean(target.closest("#device-status")) });
  if (action === "show-out") {
    const next = courseById(target.dataset.course);
    if (next) location.hash = hrefFor(next.id, "hall");
    return;
  }
  if (action === "hall-reason") {
    if (HALL_REASONS.some(([id]) => id === target.dataset.reason)) ui.hallReason = target.dataset.reason;
    render();
    return;
  }
  if (action === "hall-toggle" && course) return toggleHall(course, target.dataset.student);
  if (action === "delete-pass" && course) {
    const pass = coursePasses(course).find((item) => item.id === target.dataset.pass);
    if (pass) await confirmDeleteHallPass(course, pass);
    return;
  }
  if (action === "google-sign-in") {
    if (googleSignedIn()) return;
    rememberScroll();
    sessionStorage.setItem("class-record-setup-tab", "google");
    ui.setupTab = "google";
    ui.setupOpen = { google: true };
    beginGoogleSignIn().catch((error) => {
      sessionStorage.removeItem("class-record-setup-tab");
      sessionStorage.removeItem("class-record-scroll");
      showToast(error.message || "Google sign-in did not finish.");
    });
    return;
  }
  if (action === "import-folder-classes") return importClassesFromFolder();
  if (action === "choose-drive-folder") {
    const y = window.scrollY;
    rememberScroll();
    chooseDriveFolder(target).finally(() => {
      if (sessionStorage.getItem("class-record-google-pending")) return;
      sessionStorage.removeItem("class-record-scroll");
      window.scrollTo(0, y);
    });
    return;
  }
  if (action === "google-sign-out") {
    const y = window.scrollY;
    logOutGoogle();
    requestAnimationFrame(() => window.scrollTo(0, y));
    return;
  }
  if (action === "import") return importEl.click();
  if (action === "subscribe-plus") return beginPlusCheckout();
  if (action === "subscription-key") {
    showSubscriptionKeyDialog();
    return;
  }
  if (action === "copy-licence") {
    const key = storedLicence()?.key || document.getElementById("licence-key-copy")?.textContent || "";
    navigator.clipboard.writeText(key).then(() => showToast("Licence key copied.")).catch(() => showToast("Copy the licence key from the box."));
    return;
  }
  if (action === "activate-licence") {
    const key = document.getElementById("licence-key-entry")?.value || document.getElementById("upgrade-licence-key")?.value || "";
    const finish = async () => {
      const result = await activateLicence(key);
      await loadLicenceDevices();
      showToast(result.plus ? "Gather Plus is active." : "This licence has ended. The first class stays editable. Extra classes are read-only.");
      render();
    };
    finish().catch((error) => handleLicenceError(error, finish));
    return;
  }
  if (action === "remove-licence") {
    removeStoredSubscriptionKey().then(() => {
      showFreePlanChangeToast("removed");
      render();
    }).catch((error) => showToast(error.message || "That subscription key could not be removed.", null, 5000));
    return;
  }
  if (action === "deactivate-device") {
    const deviceId = target.dataset.device || "";
    const email = target.dataset.email || document.getElementById("licence-email")?.value || "";
    deactivateLicenceDevice(deviceId, email).then(async () => {
      await loadLicenceDevices(email);
      if (deviceId === ensureDevice().id) showFreePlanChangeToast("deactivated");
      else showToast("Device deactivated.");
      render();
    }).catch((error) => showToast(error.message || "That device could not be deactivated.", null, 5000));
    return;
  }
  if (action === "manage-plus") {
    openBillingPortal().then((payload) => {
      location.href = payload.url;
    }).catch((error) => showToast(error.message || "The subscription page could not be opened.", null, 5000));
    return;
  }
  if (action === "recover-licence") {
    const email = document.getElementById("licence-email")?.value || "";
    const finish = async () => {
      const result = await recoverLicence(email);
      await loadLicenceDevices(email);
      render();
      showLicenceReady(result);
    };
    finish().catch((error) => handleLicenceError(error, finish));
    return;
  }
  if (action === "export-student-pdf" && course) {
    const student = studentById(course, target.dataset.student);
    if (student) exportReports(course, [student]);
    return;
  }
  if (action === "calendar-shift") {
    ui.calendarMonth = shiftMonth(calendarMonthKey(), Number(target.dataset.shift) || 0);
    render();
    return;
  }
  if (action === "calendar-day" && course) {
    const student = studentById(course, target.dataset.student);
    const date = target.dataset.date || "";
    if (!student || !date) return;
    const entries = summarizeStudent(course, student).entries.filter((entry) => entry.date === date && LEVEL_TONE[Number(entry.level)]);
    if (entries.length) showDayEntries(course, student, entries);
    return;
  }
  if (action === "hall-day" && course) {
    const student = studentById(course, target.dataset.student);
    const date = target.dataset.date || "";
    if (student && date) showHallDay(course, student, date);
    return;
  }
  if (action === "add-students" && course) {
    ui.setupTab = "students";
    for (const [tab] of SETUP_TABS) delete ui.setupOpen[tab];
    scrollSetupFold = "students";
    focusStudentList = true;
    const next = hrefFor(course.id, "setup");
    if ((location.hash || "#/") !== next) location.hash = next;
    else render();
    return;
  }
  if (action === "export-class-pdf" && course) return exportReports(course, sortedStudents(course));
  if (action === "export-class-excel" && course) return downloadExcel(course);
  if (action === "pick-student") return pickRandomStudent(course);
  if (action === "student-mode") {
    tools.studentMode = target.dataset.mode === "order" ? "order" : "pick";
    render();
    return;
  }
  if (action === "shuffle-order") return shuffleClassOrder(course);
  if (action === "group-mode-set") {
    tools.groupMode = target.dataset.mode === "size" ? "size" : "groups";
    render();
    return;
  }
  if (action === "reset-student-picks") {
    tools.pickedIds = [];
    tools.lastStudent = "";
    render();
    return;
  }
  if (action === "make-groups") return makeGroups(course);
  if (action === "pick-group") return pickRandomGroup();
  if (action === "set-timer") return setTimerDuration(Number(target.dataset.seconds));
  if (action === "toggle-timer") return toggleTimer();
  if (action === "reset-timer") return setTimerDuration(tools.timerSet);
  if (action === "pick-number") return pickRandomNumber();
  if (action === "pick-word") return pickRandomWord();
  if (action === "grip") return;
  if (action === "toggle-seat-lock" && course) {
    event.preventDefault();
    course.seatLocked = !course.seatLocked;
    persist();
    target.setAttribute("aria-pressed", course.seatLocked ? "true" : "false");
    target.setAttribute("aria-label", course.seatLocked ? "Unlock Seats" : "Lock Seats");
    target.innerHTML = seatLockIcon(course.seatLocked);
    const plan = target.closest(".seat-plan");
    if (plan) plan.classList.toggle("is-locked", course.seatLocked);
    const note = plan?.querySelector(".seat-note");
    if (note) {
      const selected = note.textContent.match(/\d+ students? selected\./)?.[0] || "";
      note.textContent = [selected, course.seatLocked ? "" : "Drag tiles to rearrange them."].filter(Boolean).join(" ");
      note.hidden = !note.textContent;
    }
    const cols = document.getElementById("seat-columns");
    const rows = document.getElementById("seat-rows");
    if (cols) cols.disabled = course.seatLocked;
    if (rows) rows.disabled = course.seatLocked;
    return;
  }
  if (action === "toggle-student-view") {
    ui.studentView = ui.studentView === "list" ? "tiles" : "list";
    scrollTilesToTop = true;
    render();
    return;
  }
  if (action === "tool-tab") {
    const next = TOOL_TABS.some(([id]) => id === target.dataset.tab) ? target.dataset.tab : "picker";
    if (tools.open !== next) {
      tools.open = next;
      render();
    }
    return;
  }
  if (action === "set-daily" && course) {
    const count = Number(target.dataset.count);
    if (count >= 0 && count <= 5 && course.dailyTarget !== count) {
      course.dailyTarget = count;
      persist();
      render();
    }
    return;
  }
  if (action === "set-weekly" && course) {
    const count = Number(target.dataset.count);
    if (count >= 0 && count <= 5 && course.weeklyTarget !== count) {
      course.weeklyTarget = count;
      persist();
      render();
    }
    return;
  }
  if (action === "capture-expect-kind" && ui.capture) {
    const kind = target.dataset.kind === "skill" || target.dataset.kind === "behaviour" ? target.dataset.kind : "curriculum";
    const record = kind === "behaviour" ? "behaviour" : kind === "skill" ? "skill" : "assessment";
    if (ui.capture.record !== record) {
      ui.capture.record = record;
      ui.capture.expectationId = null;
      ui.capture.customText = "";
    }
    render();
    return;
  }
  if (action === "quick-entry" && course) {
    const student = studentById(course, target.dataset.student);
    if (student) openQuickEntry(course, student);
    return;
  }
  if (action === "cancel-quick-entry") {
    closeQuickEntry();
    return;
  }
  if (action === "save-quick-entry" && course) {
    saveCapture(course);
    return;
  }
  if (action === "create-entry" && course) {
    const picked = await openCreateEntry(course);
    if (!picked) return;
    if (picked.id === "custom" && !String(picked.customText || "").trim()) {
      showToast("Describe Your Expectation Here.");
      return;
    }
    ui.expectKind[course.id] = picked.kind;
    ui.focus[course.id] = picked.kind === "curriculum" ? picked.id : "";
    ui.skillFocus[course.id] = picked.kind === "skill" ? picked.id : "";
    ui.behaviourFocus[course.id] = picked.kind === "behaviour" ? picked.id : "";
    if (picked.id === "custom") {
      const draft = classDraft(course.id);
      draft.text = picked.customText;
      draft.saveCustom = picked.saveCustom !== false;
    }
    render();
    return;
  }
  if (action === "expect-kind" && course) {
    const kind = target.dataset.kind === "skill" || target.dataset.kind === "behaviour" ? target.dataset.kind : "curriculum";
    ui.expectKind[course.id] = kind;
    if (kind !== "curriculum") ui.focus[course.id] = "";
    if (kind !== "skill") ui.skillFocus[course.id] = "";
    if (kind !== "behaviour") ui.behaviourFocus[course.id] = "";
    render();
    return;
  }
  if (action === "entry-mode" && course) {
    const next = target.dataset.mode === "multi" ? "multi" : "single";
    const topic = document.getElementById("class-topic");
    const date = document.getElementById("class-date");
    const custom = document.getElementById("class-custom-expectation");
    if (date?.value) ui.date = date.value;
    if (topic) {
      const current = sessionOn(course, ui.date)?.topic || "";
      const value = topic.value.trim();
      if (value !== current) {
        ensureSession(course, ui.date).topic = value;
        persist();
      }
    }
    if (custom) classDraft(course.id).text = custom.value;
    ui.entryMode = next;
    if (next === "multi" && !ui.multi) ui.multi = { kind: "observation", level: null, percent: null, ids: [], note: "" };
    render();
    return;
  }
  if (action === "open-multi" && course) {
    const source = classEntrySource(course);
    if (!expectationReady(course, source)) {
      showToast("Choose an expectation first.");
      return;
    }
    if (!course.students.length) {
      showToast("Add students before making a multiple entry.");
      return;
    }
    ui.multi = ui.multi ? null : { kind: "observation", level: null, percent: null, ids: [], note: "" };
    render();
    return;
  }
  if (action === "multi-kind" && ui.multi) {
    ui.multi.kind = target.dataset.kind === "conversation" ? "conversation" : "observation";
    render();
    return;
  }
  if (action === "multi-level" && ui.multi) {
    const level = levelById(target.dataset.level);
    if (!level) return;
    ui.multi.level = level.id;
    ui.multi.percent = level.midpoint;
    render();
    return;
  }
  if (action === "toggle-multi-student" && ui.multi && course) {
    const id = target.dataset.student;
    ui.multi.ids = ui.multi.ids.includes(id) ? ui.multi.ids.filter((item) => item !== id) : [...ui.multi.ids, id];
    render();
    return;
  }
  if (action === "multi-all" && ui.multi && course) {
    ui.multi.ids = seatedStudents(course).map((student) => student.id);
    render();
    return;
  }
  if (action === "multi-clear" && ui.multi) {
    ui.multi.ids = [];
    render();
    return;
  }
  if (action === "multi-review" && ui.multi && course) {
    const students = seatedStudents(course).filter((student) => ui.multi.ids.includes(student.id));
    if (!students.length) {
      showToast("Choose at least one student.");
      return;
    }
    openLevelWindow(course, students);
    return;
  }
  if (action === "reload-expectations" && course) {
    scrollFoldBelowBar("expectations");
    const code = loadCourseCode || codeFromCourseSelect() || catalogueCode(course.code);
    loadCourseCode = "";
    loadingExpectations = true;
    if (!code) {
      loadingExpectations = false;
      showToast("Choose an Ontario course code first.");
      return;
    }
    const existing = visibleExpectations(course);
    const progress = showCurriculumProgress();
    const controller = new AbortController();
    progress.whenClosed.then((cancelled) => { if (cancelled) controller.abort(); });
    let payload = null;
    try {
      payload = await fetchCurriculumDocument(code, controller.signal);
    } catch (error) {
      if (progress.cancelled || error?.name === "AbortError") {
        progress.finish();
        loadingExpectations = false;
        return;
      }
      const local = expectationsForCode(code, { includeSpecific: true });
      progress.finish();
      if (error.offline && local.items.length) {
        payload = {
          citation: local.citation,
          hasSpecific: local.hasSpecific,
          items: local.items.map((item) => ({
            ...item,
            strand: item.group || "",
            specific: /\d+\.\d+/.test(item.label.split(" ")[0]),
          })),
        };
        showToast("The curriculum site did not respond. The list saved in the app was used.");
      } else {
        await new Promise((resolve) => setTimeout(resolve, 0));
        loadingExpectations = false;
        await tellUser("No Curriculum Found", "No curriculum was found for {code}. Add your expectations manually, or use a different course code.", { code });
        return;
      }
    }
    if (progress.cancelled) {
      progress.finish();
      loadingExpectations = false;
      return;
    }
    progress.finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!payload?.items?.length) {
      loadingExpectations = false;
      await tellUser("No Curriculum Found", "No curriculum was found for {code}. Add your expectations manually, or use a different course code.", { code });
      return;
    }
    const choice = await chooseExpectationDepth(Boolean(payload.hasSpecific));
    if (!choice) {
      loadingExpectations = false;
      return;
    }
    const mode = await chooseListMode("Load Expectations", "Replace the current list, or add these expectations to it?");
    if (!mode) {
      loadingExpectations = false;
      return;
    }
    const curriculum = {
      citation: payload.citation || "",
      items: curriculumLines(payload, choice),
    };
    course.code = code;
    const catalogue = findOntarioCourse(course.code);
    if (catalogue) {
      course.gradeLabel = catalogue.gradeLabel;
      if (!course.name || course.name === "Untitled course") course.name = catalogue.title;
    }
    if (!applyCatalogueExpectations(course, { mode, existing, curriculum })) {
      loadingExpectations = false;
      await tellUser("No Curriculum Found", "No curriculum was found for {code}. Add your expectations manually, or use a different course code.", { code });
      return;
    }
    persist();
    const loaded = {
      overall: ["Overall expectations added for {code}.", "Overall expectations loaded for {code}."],
      specific: ["Specific expectations added for {code}.", "Specific expectations loaded for {code}."],
      both: ["Overall and specific expectations added for {code}.", "Overall and specific expectations loaded for {code}."],
    }[choice];
    showToast(loaded[mode === "add" ? 0 : 1], { code: course.code });
    scrollSetupFold = "expectations";
    render();
    setTimeout(() => { loadingExpectations = false; }, 0);
    return;
  }
  if (action === "load-learning-skills" && course) {
    scrollFoldBelowBar("skills");
    loadingExpectations = true;
    const existing = visibleLearningSkills(course);
    const choice = await chooseLearningSkillMode();
    if (!choice) {
      loadingExpectations = false;
      return;
    }
    applyLearningSkills(course, choice, existing);
    persist();
    showToast(choice === "add" ? "Learning skills added." : "Learning skills loaded.");
    scrollSetupFold = "skills";
    render();
    setTimeout(() => { loadingExpectations = false; }, 0);
    return;
  }
  if (action === "load-behaviour-suggestions" && course) {
    scrollFoldBelowBar("behaviour");
    const choice = await chooseListMode("Load Suggested Behaviour Expectations", "Replace the current behaviour expectations, or add these suggestions to the existing list?");
    if (!choice) return;
    applySuggestedBehaviours(course, choice);
    persist();
    showToast(choice === "add" ? "Suggested behaviour expectations added." : "Suggested behaviour expectations loaded.");
    warnIfGoogleMissing();
    scrollSetupFold = "behaviour";
    render();
    return;
  }
  if (action === "erase-all") {
    const ok = await confirmAction("Erase every course stored in this browser?", "Erase");
    if (!ok) return;
    db = emptyState();
    db.ready = true;
    persist();
    showToast("Browser record erased.");
    const next = "#/setup";
    if ((location.hash || "#/") !== next) location.hash = next;
    else render();
    return;
  }
  if (action === "setup-tab") {
    showSetupTab(target.dataset.tab);
    return;
  }
  if (!course) return;

  if (action === "view-photo") {
    const entry = course.entries.find((item) => item.id === target.dataset.entry);
    const src = photoSrc(entry?.photo);
    if (src) showEntryPhoto(src);
    return;
  }
  if (action === "save-skill-list" && course) {
    const saved = syncSkillList(course, document.getElementById("skill-list")?.value || "");
    if (saved === false) showToast("Saved.");
    return;
  }
  if (action === "save-expectation-list") {
    if (!course) {
      showToast("Create a class to get started.");
      return;
    }
    const saved = syncExpectationList(course, document.getElementById("expectation-list")?.value || "");
    if (saved === false) showToast("Saved.");
    return;
  }
  if (action === "save-behaviour-list") {
    if (!course) {
      showToast("Create a class to get started.");
      return;
    }
    const saved = syncBehaviourList(course, document.getElementById("behaviour-list")?.value || "");
    if (saved === false) showToast("Saved.");
    return;
  }
  if (action === "save-student-list") {
    if (!course) {
      showToast("Create a class to get started.");
      return;
    }
    const saved = await syncStudentList(course, document.getElementById("student-list")?.value || "");
    if (saved === false) showToast("Saved.");
    return;
  }
  if (action === "set-focus") {
    ui.focus[course.id] = ui.focus[course.id] === target.dataset.expectation ? "" : target.dataset.expectation;
    render();
    return;
  }
  if (action === "pick-kind" && ui.capture) {
    const kind = target.dataset.kind === "conversation" ? "conversation" : "observation";
    ui.capture.kind = kind;
    ui.stick.kind = kind;
    if (course) ui.evidenceKind[course.id] = kind;
    render();
    return;
  }
  if (action === "add-photo") {
    document.getElementById("entry-photo")?.click();
    return;
  }
  if (action === "toggle-voice") {
    toggleVoiceNote();
    return;
  }
  if (action === "remove-voice" && ui.capture) {
    ui.capture.audio = "";
    render();
    return;
  }
  if (action === "add-note" && ui.capture) {
    if (ui.capture.entryId) {
      openNoteField();
      return;
    }
    if (ui.quickEntry) ui.quickEntry.paused = true;
    const mode = await chooseNoteMode();
    if (!ui.capture || mode === "cancel") {
      if (ui.quickEntry) {
        ui.quickEntry.paused = false;
        paintQuickEntry();
      }
      return;
    }
    if (mode === "custom") {
      openNoteField();
      return;
    }
    await offerSuggestedNotes(course);
    if (ui.quickEntry?.paused) {
      ui.quickEntry.paused = false;
      if (ui.capture) paintQuickEntry();
      else closeQuickEntry();
    }
    return;
  }
  if (action === "remove-photo" && ui.capture) {
    ui.capture.photo = "";
    render();
    return;
  }
  if (action === "pick-expectation" && ui.capture) {
    ui.capture.expectationId = target.dataset.expectation;
    render();
    return;
  }
  if (action === "pick-level" && ui.capture) {
    const level = levelById(target.dataset.level);
    ui.capture.level = level.id;
    ui.capture.percent = level.midpoint;
    ui.capture.touched = true;
    const customField = document.getElementById("custom-expectation");
    if (customField) ui.capture.customText = customField.value;
    if (course && ui.capture.expectationId === "custom" && ui.capture.saveCustom && expectationReady(course, ui.capture)) {
      saveCapture(course);
      return;
    }
    render();
    return;
  }
  if (action === "undo-delete-entry") {
    undoDeletedEntry();
    return;
  }
  if (action === "delete-entry") {
    const ok = await confirmAction("Delete this entry?");
    if (!ok) return;
    const entry = course.entries.find((item) => item.id === target.dataset.entry);
    if (!entry) return;
    offerUndo(course, [entry], "Entry deleted.");
    return;
  }
  if (action === "clear-student-entries") {
    const student = studentById(course, target.dataset.student);
    const name = student ? studentName(student) : "this student";
    const count = course.entries.filter((entry) => entry.studentId === target.dataset.student).length;
    if (!count) {
      showToast("No entries to clear.");
      return;
    }
    const ok = await confirmAction(`Clear all ${count} ${count === 1 ? "entry" : "entries"} for ${name}? The student stays.`, "Clear All Entries");
    if (!ok) return;
    offerUndo(course, course.entries.filter((entry) => entry.studentId === target.dataset.student), "Entries cleared.");
    return;
  }
  if (action === "clear-class-entries") {
    const count = course.entries.length;
    if (!count) {
      showToast("No entries to erase.");
      return;
    }
    const label = course.code || course.name;
    const ok = await confirmAction(`Erase all ${count} ${count === 1 ? "entry" : "entries"} in ${label}? Students stay.`, "Erase All Entries");
    if (!ok) return;
    offerUndo(course, course.entries, "Class entries erased.");
    return;
  }
  if (action === "delete-course") {
    const name = course.code || course.name;
    const ok = await confirmDetails({
      body: `<p>${esc(t("Delete {name}? The class and all of its data that is temporarily in the app will be deleted. The class folder stays in the sync folder unless you check the box below.", { name }))}</p><label class="check"><input id="delete-drive-csv" type="checkbox" /> ${esc(t("Also delete the class folder from the sync folder."))}</label>`,
    });
    const removeFile = document.getElementById("delete-drive-csv")?.checked;
    if (!ok) return;
    if (removeFile) await trashSyncedClass(course);
    db.courses = db.courses.filter((item) => item.id !== course.id);
    db.lastCourseId = db.courses[0]?.id || null;
    db.ready = true;
    persist();
    location.hash = db.lastCourseId ? hrefFor(db.lastCourseId, keptTab) : "#/setup";
    showToast(course.sample ? "Sample class deleted." : "Course deleted.");
    return;
  }
  if (action === "delete-student") {
    const student = studentById(course, target.dataset.student);
    const ok = await confirmAction(`Remove ${student ? studentName(student) : "this student"} and their entries?`);
    if (!ok) return;
    const studentId = target.dataset.student;
    forgetStudents(course, [studentId]);
    forgetEntries(course, course.entries.filter((item) => item.studentId === studentId));
    persist();
    syncNow();
    showToast("Student removed.");
    render();
    return;
  }
  if (action === "delete-expectation") {
    const item = course.expectations.find((expectation) => expectation.id === target.dataset.expectation);
    const ok = await confirmAction(`Remove the “${item?.label || "expectation"}” button? Entries already saved will keep their wording.`);
    if (!ok) return;
    course.expectations = course.expectations.filter((expectation) => expectation.id !== target.dataset.expectation);
    if (ui.focus[course.id] === target.dataset.expectation) ui.focus[course.id] = "";
    persist();
    render();
    return;
  }
  if (action === "set-mark") {
    const record = ensureMark(course, target.dataset.student);
    const level = levelById(target.dataset.level);
    record.level = level.id;
    record.percent = level.midpoint;
    record.levelValue = Number(level.id);
    persist();
    render();
    return;
  }
  if (action === "use-average") {
    const record = ensureMark(course, target.dataset.student);
    delete record.levelValue;
    record.level = null;
    record.percent = null;
    persist();
    render();
    return;
  }
  if (action === "save-checkpoint") {
    const studentId = target.dataset.student;
    const picked = document.getElementById("checkpoint-name")?.value || "";
    const custom = document.getElementById("checkpoint-custom")?.value.trim() || "";
    const name = picked === "custom" ? custom : picked;
    if (!name) {
      showToast(picked === "custom" ? "Name the checkpoint." : "Choose a checkpoint.");
      return;
    }
    const record = ensureMark(course, studentId);
    const entries = course.entries.filter((entry) => entry.studentId === studentId && !isBehaviourEntry(entry));
    const average = averageLevel(entries);
    const chosen = chosenMark(record, average);
    if (!record.checkpoints) record.checkpoints = [];
    record.checkpoints.unshift({
      id: uid("chk"),
      name,
      date: todayISO(),
      average,
      levelValue: chosen.level ? Number(chosen.level.id) : average,
      percent: chosen.percent,
      note: record.comment || "",
      count: entries.length,
      createdAt: new Date().toISOString(),
    });
    delete ui.checkpointDraft[studentId];
    persist();
    showToast(t("Checkpoint saved: {name}.", { name }));
    warnIfGoogleMissing();
    render();
    return;
  }
  if (action === "delete-checkpoint") {
    const studentId = route.studentId;
    const record = studentId ? course.marks?.[studentId] : null;
    if (!record?.checkpoints) return;
    const checkpoint = record.checkpoints.find((item) => item.id === target.dataset.checkpoint);
    const ok = await confirmAction(`Delete the “${checkpoint?.name || "checkpoint"}” snapshot?`);
    if (!ok) return;
    record.checkpoints = record.checkpoints.filter((item) => item.id !== target.dataset.checkpoint);
    persist();
    showToast("Checkpoint deleted.");
    render();
  }
}

function onSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || !appEl.contains(form)) return;
  event.preventDefault();
  const data = new FormData(form);
  const route = parseRoute();
  const course = courseById(route.courseId);
  const action = form.dataset.action;

  if (action === "save-form") {
    if (refuseReadOnly(course)) return;
    if (course) saveCapture(course);
    return;
  }
  if (action === "create-course") {
    if (classLimitReached()) {
      showUpgradeDialog(t("Another class needs Gather Plus."));
      return;
    }
    const code = catalogueCode(data.get("code")) || catalogueCode(document.getElementById("code-search")?.value);
    const catalogue = findOntarioCourse(code);
    const created = normalizeCourse({
      id: uid("course"),
      name: String(data.get("name") || catalogue?.title || ""),
      code,
      grade: Number(data.get("grade") || catalogue?.grade),
      gradeLabel: catalogue?.gradeLabel || "",
      semesterLabel: String(data.get("semester") || ""),
      period: periodValue(data.get("period")),
      students: [],
      expectations: [],
      expectationsManaged: true,
      behaviourExpectations: [],
      sessions: [],
      entries: [],
      marks: {},
    });
    db.courses.push(created);
    db.lastCourseId = created.id;
    persist();
    location.hash = hrefFor(created.id, keptTab);
    ui.draftCode = "";
    ui.codeQuery = "";
    showToast("Class created.");
    if (canSyncDriveNow()) announceClassFile = true;
    else remindToSyncNewClass();
    return;
  }
  if (!course) return;
  if (refuseReadOnly(course)) return;
  if (action === "save-course") {
    const nextCode = catalogueCode(data.get("code")) || catalogueCode(document.getElementById("code-search")?.value);
    const catalogue = findOntarioCourse(nextCode);
    course.name = String(data.get("name") || "").trim() || catalogue?.title || "Untitled course";
    course.code = nextCode;
    course.grade = Number(data.get("grade"));
    course.gradeLabel = catalogue?.gradeLabel || course.gradeLabel;
    course.semesterLabel = String(data.get("semester") || "").trim();
    course.period = periodValue(data.get("period"));
    ui.draftCode = "";
    ui.codeQuery = "";
    persist();
    showToast("Course saved.");
    warnIfGoogleMissing();
    render();
    return;
  }
}

function syncExpectationList(course, text, options = {}) {
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const current = loadedExpectations(course);
  if (lines.join("\n") === current.map((item) => item.label).join("\n")) return false;
  const used = new Set();
  const assigned = lines.map((line) => {
    const found = current.find((item) => !used.has(item.id) && item.label.toLowerCase() === line.toLowerCase());
    if (!found) return null;
    used.add(found.id);
    return found;
  });
  const openLines = assigned.flatMap((item, index) => (item ? [] : [index]));
  const openItems = current.filter((item) => !used.has(item.id));
  const pairCount = Math.min(openLines.length, openItems.length);
  for (let index = 0; index < pairCount; index += 1) {
    const item = openItems[index];
    item.label = lines[openLines[index]];
    assigned[openLines[index]] = item;
    used.add(item.id);
  }
  for (let index = pairCount; index < openLines.length; index += 1) {
    const label = lines[openLines[index]];
    assigned[openLines[index]] = { id: uid("exp"), label, detail: label, group: "" };
  }
  course.expectations = assigned.filter(Boolean).map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail || item.label,
    group: item.group || "",
  }));
  course.expectationsManaged = true;
  exclusiveFocus(course);
  persist();
  showToast("Expectation list saved.");
  warnIfGoogleMissing();
  if (options.render !== false) render();
  return true;
}

function syncSkillList(course, text, options = {}) {
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const current = course.learningSkills || [];
  if (lines.join("\n") === current.map((item) => item.label).join("\n")) return false;
  const used = new Set();
  const assigned = lines.map((line) => {
    const found = current.find((item) => !used.has(item.id) && item.label.toLowerCase() === line.toLowerCase());
    if (!found) return null;
    used.add(found.id);
    return found;
  });
  const openLines = assigned.flatMap((item, index) => (item ? [] : [index]));
  const openItems = current.filter((item) => !used.has(item.id));
  const pairCount = Math.min(openLines.length, openItems.length);
  for (let index = 0; index < pairCount; index += 1) {
    const item = openItems[index];
    item.label = lines[openLines[index]];
    item.detail = item.label;
    assigned[openLines[index]] = item;
    used.add(item.id);
  }
  for (let index = pairCount; index < openLines.length; index += 1) {
    const label = lines[openLines[index]];
    assigned[openLines[index]] = { id: uid("skl"), label, detail: label, group: "" };
  }
  course.learningSkills = assigned.filter(Boolean).map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail || item.label,
    group: item.group || "",
  }));
  exclusiveFocus(course);
  persist();
  showToast("Learning skills saved.");
  warnIfGoogleMissing();
  if (options.render !== false) render();
  return true;
}

function syncBehaviourList(course, text, options = {}) {
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const current = course.behaviourExpectations || [];
  if (lines.join("\n") === current.map((item) => item.label).join("\n")) return false;
  const used = new Set();
  const assigned = lines.map((line) => {
    const found = current.find((item) => !used.has(item.id) && item.label.toLowerCase() === line.toLowerCase());
    if (!found) return null;
    used.add(found.id);
    return found;
  });
  const openLines = assigned.flatMap((item, index) => (item ? [] : [index]));
  const openItems = current.filter((item) => !used.has(item.id));
  const pairCount = Math.min(openLines.length, openItems.length);
  for (let index = 0; index < pairCount; index += 1) {
    const item = openItems[index];
    item.label = lines[openLines[index]];
    item.detail = item.label;
    assigned[openLines[index]] = item;
    used.add(item.id);
  }
  for (let index = pairCount; index < openLines.length; index += 1) {
    const label = lines[openLines[index]];
    assigned[openLines[index]] = { id: uid("beh"), label, detail: label, group: "" };
  }
  course.behaviourExpectations = assigned.filter(Boolean).map((item) => ({
    id: item.id,
    label: item.label,
    detail: item.detail || item.label,
    group: item.group || "",
  }));
  if (ui.behaviourFocus[course.id] && !course.behaviourExpectations.some((item) => item.id === ui.behaviourFocus[course.id])) ui.behaviourFocus[course.id] = "";
  if (ui.stick.record === "behaviour" && ui.stick.expectationId && !course.behaviourExpectations.some((item) => item.id === ui.stick.expectationId)) ui.stick.expectationId = null;
  persist();
  showToast("Behaviour expectation list saved.");
  warnIfGoogleMissing();
  if (options.render !== false) render();
  return true;
}

async function syncStudentList(course, text, options = {}) {
  const lines = String(text || "")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const byId = new Map(course.students.map((student) => [student.id, student]));
  const previous = (ui.studentLineIds[course.id] || sortedStudents(course).map((student) => student.id))
    .map((id) => byId.get(id))
    .filter(Boolean);
  if (lines.join("\n") === previous.map((student) => studentName(student)).join("\n")) {
    delete ui.studentDraft[course.id];
    return false;
  }
  const used = new Set();
  const assigned = lines.map((line) => {
    const found = previous.find((student) => !used.has(student.id) && studentName(student).toLowerCase() === line.toLowerCase());
    if (!found) return null;
    used.add(found.id);
    return found;
  });
  lines.forEach((line, index) => {
    if (assigned[index]) return;
    const sameLine = previous[index];
    const parsed = sameLine && !used.has(sameLine.id) ? parseStudentLine(line) : null;
    if (!parsed) return;
    sameLine.firstName = parsed.firstName;
    sameLine.lastName = parsed.lastName;
    sameLine.preferredName = "";
    used.add(sameLine.id);
    assigned[index] = sameLine;
  });
  const openLines = assigned.flatMap((student, index) => (student ? [] : [index]));
  const openStudents = previous.filter((student) => !used.has(student.id));
  const pairCount = Math.min(openLines.length, openStudents.length);
  for (let index = 0; index < pairCount; index += 1) {
    const student = openStudents[index];
    const parsed = parseStudentLine(lines[openLines[index]]);
    student.firstName = parsed.firstName;
    student.lastName = parsed.lastName;
    student.preferredName = "";
    assigned[openLines[index]] = student;
    used.add(student.id);
  }
  let nextSeat = course.students.reduce((max, student) => Math.max(max, student.seat), -1) + 1;
  for (let index = pairCount; index < openLines.length; index += 1) {
    const parsed = parseStudentLine(lines[openLines[index]]);
    assigned[openLines[index]] = {
      id: uid("stu"),
      firstName: parsed.firstName,
      lastName: parsed.lastName,
      preferredName: "",
      seat: nextSeat,
    };
    nextSeat += 1;
  }
  const removed = previous.filter((student) => !used.has(student.id));
  if (removed.length) {
    const ok = await confirmAction(`Remove ${removed.map((student) => studentName(student)).join(", ")} and their entries?`);
    if (!ok) {
      delete ui.studentDraft[course.id];
      render();
      return null;
    }
    const removedIds = [...removed.map((student) => student.id)];
    forgetStudents(course, removedIds);
    forgetEntries(course, course.entries.filter((entry) => removedIds.includes(entry.studentId)));
  }
  course.students = assigned.filter(Boolean);
  ui.studentLineIds[course.id] = course.students.map((student) => student.id);
  delete ui.studentDraft[course.id];
  persist();
  if (removed.length) syncNow();
  showToast("Students saved.");
  warnIfGoogleMissing();
  if (options.render !== false) render();
  return true;
}

function onChange(event) {
  const target = event.target;
  if (target.id === "app-language") {
    setLang(target.value);
    if (modalEl.open && modalEl.classList.contains("guide-dialog")) showGuide(Number(modalEl.dataset.guideStep || 0));
    else render();
    return;
  }
  if (target.id === "show-tutorial") {
    if (target.checked) {
      localStorage.removeItem(GUIDE_KEY);
      showGuide(0);
    } else {
      localStorage.setItem(GUIDE_KEY, "1");
    }
    return;
  }
  if (target.id === "backup-remind" || target.id === "backup-remind-days") {
    const field = document.getElementById("backup-remind-days");
    const days = Math.min(365, Math.max(1, Number(field?.value) || 7));
    if (field) field.value = String(days);
    if (target.id === "backup-remind" && target.checked) {
      localStorage.setItem(BACKUP_REMIND_KEY, String(days));
      if (!localStorage.getItem(BACKUP_REMIND_LAST_KEY)) markBackupReminded();
    } else if (target.id === "backup-remind") {
      localStorage.removeItem(BACKUP_REMIND_KEY);
    } else if (document.getElementById("backup-remind")?.checked) {
      localStorage.setItem(BACKUP_REMIND_KEY, String(days));
    }
    if (target.id === "backup-remind") render();
    return;
  }
  const route = parseRoute();
  const course = courseById(route.courseId);
  if (courseReadOnly(course) && !["class-switch", "app-language", "show-tutorial", "backup-remind", "backup-remind-days", "sort-fewest", "student-list-pick", "licence-key-entry", "licence-email", "licence-key-copy", "upgrade-licence-key"].includes(target.id) && target.name !== "group-mode") {
    refuseReadOnly(course);
    render();
    return;
  }
  if (target.id === "entry-photo" && ui.capture) {
    const file = target.files?.[0];
    target.value = "";
    if (!file) return;
    readPhotoFile(file).then((photo) => {
      if (!ui.capture) return;
      ui.capture.photo = photo;
      render();
    }).catch(() => showToast("That photo could not be added."));
    return;
  }
  if (target.name === "group-mode") {
    tools.groupMode = target.value === "size" ? "size" : "groups";
    render();
    return;
  }
  if (target.id === "since-snapshot") {
    const studentId = target.dataset.student;
    if (course && studentId) {
      const record = ensureMark(course, studentId);
      record.sinceSnapshot = target.checked;
      if (target.checked && !record.sinceCheckpointId) {
        const latest = latestCheckpoint(record);
        if (latest?.id) record.sinceCheckpointId = latest.id;
      }
      persist();
      render();
    }
    return;
  }
  if (target.id === "since-checkpoint") {
    const studentId = target.dataset.student;
    if (course && studentId && target.value) {
      const record = ensureMark(course, studentId);
      record.sinceSnapshot = true;
      record.sinceCheckpointId = target.value;
      persist();
      render();
    }
    return;
  }
  if (target.id === "sort-fewest") {
    ui.sortFewest = target.checked;
    render();
    return;
  }
  if (target.id === "group-same-size") {
    tools.groupSameSize = target.checked;
    return;
  }
  if (target.id === "student-list-pick" && course && target.value) {
    const student = studentById(course, target.value);
    target.value = "";
    if (student) openQuickEntry(course, student);
    return;
  }
  if (target.id === "focus-expectation" && course) {
    const kind = expectKind(course);
    ui.focus[course.id] = kind === "curriculum" ? target.value : "";
    ui.skillFocus[course.id] = kind === "skill" ? target.value : "";
    ui.behaviourFocus[course.id] = kind === "behaviour" ? target.value : "";
    if (target.value) scrollEntryDetails = true;
    render();
    return;
  }
  if (target.id === "focus-skill" && course) {
    ui.skillFocus[course.id] = target.value;
    if (target.value) {
      ui.focus[course.id] = "";
      ui.behaviourFocus[course.id] = "";
    }
    if (target.value) scrollEntryDetails = true;
    render();
    return;
  }
  if (target.id === "focus-behaviour" && course) {
    ui.behaviourFocus[course.id] = target.value;
    if (target.value) {
      ui.focus[course.id] = "";
      ui.skillFocus[course.id] = "";
    }
    if (target.value) scrollEntryDetails = true;
    render();
    return;
  }
  if (target.id === "capture-expectation" && ui.capture) {
    const kind = ui.capture.record === "behaviour" ? "behaviour" : ui.capture.record === "skill" ? "skill" : "curriculum";
    if (!target.value) {
      ui.capture.expectationId = null;
    } else if (kind === "behaviour") {
      ui.capture.record = "behaviour";
      ui.capture.expectationId = target.value;
      ui.capture.customText = "";
    } else if (kind === "skill") {
      ui.capture.record = "skill";
      ui.capture.expectationId = target.value;
      ui.capture.customText = "";
    } else {
      ui.capture.record = "assessment";
      ui.capture.expectationId = target.value;
      const found = knownExpectation(course, target.value);
      if (isUserExpectation(found)) ui.capture.customText = found.detail || found.label;
    }
    render();
    return;
  }
  if (target.id === "expectation-select" && ui.capture) {
    if (target.value) {
      ui.capture.record = "assessment";
      ui.capture.expectationId = target.value;
      const found = knownExpectation(course, target.value);
      if (isUserExpectation(found)) ui.capture.customText = found.detail || found.label;
    } else if (ui.capture.record === "assessment") ui.capture.expectationId = null;
    render();
    return;
  }
  if (target.id === "skill-select" && ui.capture) {
    if (target.value) {
      ui.capture.record = "skill";
      ui.capture.expectationId = target.value;
      ui.capture.customText = "";
    } else if (ui.capture.record === "skill") ui.capture.expectationId = null;
    render();
    return;
  }
  if (target.id === "behaviour-select" && ui.capture) {
    if (target.value) {
      ui.capture.record = "behaviour";
      ui.capture.expectationId = target.value;
      ui.capture.customText = "";
    } else if (ui.capture.record === "behaviour") ui.capture.expectationId = null;
    render();
    return;
  }
  if (target.id === "seat-columns" && course && !course.seatLocked) {
    const columns = Number(target.value);
    if (columns >= 2 && columns <= 8) {
      course.seatColumns = columns;
      course.seatColumnsSet = true;
      persist();
      render();
    }
    return;
  }
  if (target.id === "seat-rows" && course && !course.seatLocked) {
    const rows = Number(target.value);
    if (rows >= 1 && rows <= 8) {
      course.seatRows = rows;
      course.seatColumnsSet = true;
      persist();
      render();
    }
    return;
  }
  if (target.id === "week-start" && course) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(target.value)) {
      course.weekStart = target.value;
      course.weekStartManual = true;
      course.weekStartAnchor = mondayOnOrBefore(todayISO());
      persist();
      render();
    }
    return;
  }
  if (target.id === "weekly-target" && course) {
    const count = Number(target.value);
    if (count >= 0 && count <= 5) {
      course.weeklyTarget = count;
      persist();
      render();
    }
    return;
  }
  if (target.id === "class-date") {
    ui.date = target.value || todayISO();
    render();
    return;
  }
  if (target.id === "expectation-list" && course) {
    if (loadingExpectations || !target.isConnected) return;
    syncExpectationList(course, target.value, { render: true });
    return;
  }
  if (target.id === "behaviour-list" && course) {
    if (!target.isConnected) return;
    syncBehaviourList(course, target.value, { render: true });
    return;
  }
  if (target.id === "class-topic" && course) {
    const session = ensureSession(course, ui.date);
    session.topic = target.value.trim();
    persist();
    warnIfGoogleMissing();
    render();
    return;
  }
  if (target.id === "save-custom" && ui.capture) {
    ui.capture.saveCustom = target.checked;
    return;
  }
  if (target.id === "class-save-custom" && course) {
    classDraft(course.id).saveCustom = target.checked;
    return;
  }
  if (!course) return;
  if (target.dataset.action === "rename") {
    const student = studentById(course, target.dataset.student);
    if (!student) return;
    student[target.dataset.field] = target.value.trim();
    persist();
    return;
  }
  if (target.dataset.action === "edit-expectation") {
    const item = course.expectations.find((expectation) => expectation.id === target.dataset.expectation);
    if (!item) return;
    item[target.dataset.field] = target.value.trim() || item[target.dataset.field];
    persist();
    return;
  }
  if (target.id === "percent-slider") {
    const record = ensureMark(course, target.dataset.student);
    const level = levelById(record.level) || levelFromPercent(record.percent);
    const value = Math.round(Number(target.value));
    const percent = level ? Math.min(level.max, Math.max(level.min, value)) : value;
    record.percent = percent;
    if (level) {
      record.level = level.id;
      record.levelValue = Number(level.id);
    }
    const readout = document.getElementById("percent-readout");
    if (readout) readout.textContent = `${percent}%`;
    persist();
    render();
    return;
  }
  if (target.id === "mark-percent") {
    const parsed = parsePercent(target.value);
    if (!parsed.ok) {
      showToast("Enter a percent from 0 to 100.");
      render();
      return;
    }
    const record = ensureMark(course, target.dataset.student);
    record.percent = parsed.value;
    if (parsed.value != null) record.level = levelFromPercent(parsed.value).id;
    persist();
    render();
    return;
  }
  if (target.id === "checkpoint-name") {
    checkpointDraft(target.dataset.student).choice = target.value;
    render();
    return;
  }
  if (target.id === "mark-comment") {
    ensureMark(course, target.dataset.student).comment = target.value;
    persist();
    warnIfGoogleMissing();
  }
}

function onStudentPaste(event) {
  const target = event.target;
  if (target?.id !== "student-list") return;
  const course = courseById(parseRoute().courseId);
  if (refuseReadOnly(course)) {
    event.preventDefault();
    return;
  }
  const raw = event.clipboardData?.getData("text/plain");
  if (raw == null) return;
  event.preventDefault();
  const start = target.selectionStart ?? target.value.length;
  const end = target.selectionEnd ?? start;
  const head = normalizeStudentPaste(target.value.slice(0, start));
  const body = normalizeStudentPaste(raw);
  const tail = normalizeStudentPaste(target.value.slice(end));
  const lines = [head, body, tail].flatMap((part) => (part ? part.split("\n") : [])).filter(Boolean);
  target.value = lines.join("\n");
  const cursor = [head, body].flatMap((part) => (part ? part.split("\n") : [])).filter(Boolean).join("\n").length;
  target.setSelectionRange(cursor, cursor);
  target.dispatchEvent(new Event("input", { bubbles: true }));
}

function onInput(event) {
  const target = event.target;
  const course = courseById(parseRoute().courseId);
  if (courseReadOnly(course) && ["student-list", "expectation-list", "skill-list", "behaviour-list", "mark-comment", "week-start", "seat-columns", "seat-rows", "daily-target", "weekly-target", "entry-note", "custom-expectation", "code-search"].includes(target.id) && !["licence-key-entry", "licence-email", "licence-key-copy", "upgrade-licence-key"].includes(target.id)) {
    refuseReadOnly(course);
    render();
    return;
  }
  if (target.id === "group-count") {
    const count = Math.round(Number(target.value));
    if (Number.isFinite(count)) {
      if (tools.groupMode === "size") tools.groupSize = count;
      else tools.groupCount = count;
    }
    return;
  }
  if (target.id === "number-min" || target.id === "number-max") {
    const value = Math.round(Number(target.value));
    if (!Number.isFinite(value)) return;
    if (target.id === "number-min") tools.numberMin = value;
    else tools.numberMax = value;
    return;
  }
  if (target.id === "word-topic") {
    tools.wordTopic = target.value;
    return;
  }
  if (target.id === "checkpoint-custom") {
    const studentId = document.getElementById("checkpoint-name")?.dataset.student;
    if (studentId) checkpointDraft(studentId).custom = target.value;
    return;
  }
  if (target.id === "percent-slider") {
    const readout = document.getElementById("percent-readout");
    if (readout) readout.textContent = `${Math.round(Number(target.value))}%`;
    return;
  }
  if (target.id === "weekly-target") {
    const readout = document.getElementById("weekly-target-value");
    if (readout) readout.textContent = String(Math.round(Number(target.value)));
    return;
  }
  if (target.id === "code-search") {
    ui.codeQuery = target.value;
    const hidden = document.getElementById("course-code");
    const picked = courseChoiceLabel(hidden?.value);
    if (hidden && target.value.trim() !== picked) {
      hidden.value = "";
      ui.draftCode = "";
    }
    showCourseResults(target.value);
    return;
  }
  if (target.id === "student-list") {
    const courseId = parseRoute().courseId;
    if (courseId) ui.studentDraft[courseId] = target.value;
    return;
  }
  if (target.id === "roster-search") {
    ui.search = target.value;
    render();
    return;
  }
  if (target.id === "class-custom-expectation") {
    const courseId = parseRoute().courseId;
    if (courseId) classDraft(courseId).text = target.value;
    return;
  }
  if (target.id === "multi-percent" && ui.multi) {
    const level = levelById(ui.multi.level);
    let value = Math.round(Number(target.value));
    if (level) value = Math.min(level.max, Math.max(level.min, value));
    ui.multi.percent = value;
    const readout = document.getElementById("multi-percent-readout");
    if (readout) readout.textContent = `${value}%`;
    return;
  }
  if (!ui.capture) return;
  if (target.id === "entry-percent" && ui.capture) {
    const level = levelById(ui.capture.level);
    let value = Math.round(Number(target.value));
    if (level) value = Math.min(level.max, Math.max(level.min, value));
    ui.capture.percent = value;
    const readout = document.getElementById("entry-percent-readout");
    if (readout) readout.textContent = `${value}%`;
    return;
  }
  if (target.id === "entry-note") ui.capture.note = target.value;
  if (target.id === "custom-expectation") {
    ui.capture.customText = target.value;
    syncSlider();
  }
}

async function onImport(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const zip = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    let incoming;
    if (zip) {
      incoming = normalizeState({ courses: await coursesFromZip(bytes) }).courses;
    } else {
      const text = new TextDecoder().decode(bytes).trim();
      const parsed = text.startsWith("{") ? JSON.parse(text) : stateFromCsv(text);
      if (!parsed || !Array.isArray(parsed.courses) || !parsed.courses.length) throw new Error("missing");
      incoming = normalizeState(parsed).courses;
    }
    if (!incoming.length) throw new Error("missing");
    const limited = allowedIncomingCourses(incoming);
    const writable = limited.allowed.filter((course) => {
      const local = db.courses.find((item) => item.id === course.id);
      return !local || !courseReadOnly(local);
    });
    const label = incoming.length === 1 ? (incoming[0].code || incoming[0].name || "this class") : `${incoming.length} classes`;
    const ok = await confirmAction(`Update ${label} from this file? Other classes on this device stay.`, "Import");
    if (!ok) return;
    if (!writable.length) {
      showUpgradeDialog(t("This backup has more than 1 class. The file is unchanged. Subscribe to Gather Plus to import every class."));
      return;
    }
    limited.allowed = writable;
    const order = db.courses.map((course) => course.id);
    const merged = new Map(db.courses.map((course) => [course.id, course]));
    for (const course of limited.allowed) {
      merged.set(course.id, course);
      if (!order.includes(course.id)) order.push(course.id);
    }
    const email = db.backupEmail;
    db = normalizeState({ ...db, courses: order.map((id) => merged.get(id)) });
    if (!db.backupEmail) db.backupEmail = email;
    persist();
    location.hash = db.lastCourseId ? hrefFor(db.lastCourseId, keptTab) : "#/";
    showToast("Backup imported.");
    render();
    if (limited.held.length) {
      showUpgradeDialog(t("Imported the classes this free copy can keep. {count} more classes are still in the zip file. Subscribe to Gather Plus, then import the file again.", { count: limited.held.length }));
    }
  } catch {
    showToast("That file is not a Gather class zip.");
  }
}

function onClassSwitchKey(event) {
  const wheel = event.target?.closest?.(".wheel");
  if (wheel) {
    const horizontal = wheel.classList.contains("is-horizontal");
    const forward = event.key === "ArrowDown" || (horizontal && event.key === "ArrowRight");
    const back = event.key === "ArrowUp" || (horizontal && event.key === "ArrowLeft");
    if (forward || back) {
      event.preventDefault();
      nudgeWheel(wheel, forward ? 1 : -1);
      return;
    }
  }
  if (onCourseSearchKey(event)) return;
  const target = event.target;
  const inClassMenu = Boolean(target?.closest?.(".class-pick"));
  if (!inClassMenu) return;
  const options = [...document.querySelectorAll("#class-menu [data-course]")];
  const current = target.closest("[data-course]") || options.find((option) => option.classList.contains("is-active")) || options.find((option) => option.getAttribute("aria-selected") === "true");
  const index = Math.max(0, options.indexOf(current));
  if (event.key === "Escape") {
    event.preventDefault();
    closeClassMenu({ focusButton: true });
    return;
  }
  if (target.id === "class-switch" && (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    openClassMenu();
    return;
  }
  if (!classMenuOpen() || !options.length) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    highlightClassOption(options[Math.min(options.length - 1, index + 1)]);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    highlightClassOption(options[Math.max(0, index - 1)]);
    return;
  }
  if (event.key === "Home") {
    event.preventDefault();
    highlightClassOption(options[0]);
    return;
  }
  if (event.key === "End") {
    event.preventDefault();
    highlightClassOption(options[options.length - 1]);
    return;
  }
  if ((event.key === "Enter" || event.key === " ") && current) {
    event.preventDefault();
    chooseClass(current.dataset.course);
  }
}

function clearNameHold() {
  if (nameHold?.timer) clearTimeout(nameHold.timer);
  nameHold = null;
}

function hideTileName() {
  document.querySelector(".tile-name-pop")?.remove();
  document.querySelectorAll(".tile.is-named").forEach((node) => node.classList.remove("is-named"));
}

function showTileName(tile) {
  hideTileName();
  const name = tile.querySelector(".tile-tip")?.textContent || "";
  const pop = document.createElement("div");
  pop.className = "tile-name-pop";
  pop.textContent = name;
  document.body.appendChild(pop);
  const rect = tile.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left + rect.width / 2 - popRect.width / 2, window.innerWidth - popRect.width - 8));
  let top = rect.top - popRect.height - 8;
  const bar = document.querySelector(".appbar");
  const minTop = (bar ? bar.getBoundingClientRect().bottom : 0) + 8;
  if (top < minTop) top = Math.min(rect.bottom + 8, window.innerHeight - popRect.height - 8);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  tile.classList.add("is-named");
}

function startNameHold(tile, event) {
  clearNameHold();
  hideTileName();
  const pointerId = event.pointerId;
  const timer = setTimeout(() => {
    if (!nameHold || nameHold.pointerId !== pointerId || drag?.moved) return;
    drag = null;
    nameHold.shown = true;
    showTileName(tile);
  }, 500);
  nameHold = { id: tile.dataset.student, pointerId, x: event.clientX, y: event.clientY, timer, shown: false };
}

let orderDrag = null;

function onPointerDown(event) {
  if (event.button != null && event.button !== 0) return;
  const orderItem = event.target.closest?.(".order-list [data-order]");
  if (orderItem) {
    orderDrag = { row: orderItem, pointerId: event.pointerId };
    orderItem.classList.add("is-dragging");
    return;
  }
  const load = event.target.closest?.("[data-action='reload-expectations'], [data-action='load-learning-skills']");
  if (load) {
    loadingExpectations = true;
    loadCourseCode = codeFromCourseSelect();
    return;
  }
  loadingExpectations = false;
  const tile = event.target.closest(".floor .tile[data-student]");
  if (!tile) return;
  startNameHold(tile, event);
  const course = courseById(parseRoute().courseId);
  if (course?.seatLocked || courseReadOnly(course)) return;
  drag = { id: tile.dataset.student, pointerId: event.pointerId, moved: false, x: event.clientX, y: event.clientY };
}

function onSeatDragScroll() {
  if (!drag?.moved) return;
  scrollStudentListToTop();
}

function placeDraggedTile(event) {
  const tile = drag?.tile;
  const floor = drag?.floor;
  if (!tile || !floor) return;
  const floorRect = floor.getBoundingClientRect();
  const scale = floor.offsetWidth ? floorRect.width / floor.offsetWidth : 1;
  tile.style.left = `${(event.clientX - floorRect.left) / scale - drag.offsetX}px`;
  tile.style.top = `${(event.clientY - floorRect.top) / scale - drag.offsetY}px`;
}

function swapNodes(a, b) {
  if (!a || !b || a === b || a.parentElement !== b.parentElement) return;
  const parent = a.parentElement;
  const aNext = a.nextSibling;
  const bNext = b.nextSibling;
  if (aNext === b) parent.insertBefore(b, a);
  else if (bNext === a) parent.insertBefore(a, b);
  else {
    parent.insertBefore(a, bNext);
    parent.insertBefore(b, aNext);
  }
}

function moveDragPlaceholder(event) {
  const placeholder = drag?.placeholder;
  const floor = drag?.floor;
  if (!placeholder || !floor || !drag.restOrder) return;
  for (const node of drag.restOrder) floor.appendChild(node);
  const under = document.elementFromPoint(event.clientX, event.clientY)?.closest(".floor .tile");
  if (!under || under === placeholder || under === drag.tile || under.parentElement !== floor) return;
  swapNodes(placeholder, under);
}

function liftDragTile(event) {
  const tile = appEl.querySelector(`.floor .tile[data-student="${CSS.escape(drag.id)}"]`);
  const floor = tile?.parentElement;
  if (!tile || !floor) return;
  const rect = tile.getBoundingClientRect();
  const floorRect = floor.getBoundingClientRect();
  const scale = floor.offsetWidth ? floorRect.width / floor.offsetWidth : 1;
  drag.tile = tile;
  drag.floor = floor;
  drag.offsetX = (event.clientX - rect.left) / scale;
  drag.offsetY = (event.clientY - rect.top) / scale;
  const placeholder = document.createElement("div");
  placeholder.className = "tile is-placeholder";
  placeholder.setAttribute("aria-hidden", "true");
  tile.before(placeholder);
  drag.placeholder = placeholder;
  drag.restOrder = [...floor.children].filter((node) => node !== tile);
  tile.classList.add("is-dragging");
  try {
    tile.setPointerCapture(event.pointerId);
  } catch {
    /* The pointer is already active for a real drag. */
  }
  window.addEventListener("scroll", onSeatDragScroll, true);
  scrollStudentListToTop();
  placeDraggedTile(event);
}

function finishDrag() {
  window.removeEventListener("scroll", onSeatDragScroll, true);
  const tile = drag.tile;
  const placeholder = drag.placeholder;
  if (tile && placeholder?.parentElement) placeholder.replaceWith(tile);
  if (tile) {
    tile.classList.remove("is-dragging");
    tile.style.left = "";
    tile.style.top = "";
  }
  const floor = appEl.querySelector(".floor");
  const course = courseById(parseRoute().courseId);
  if (course && floor) {
    [...floor.children].forEach((item, index) => {
      const id = item.dataset.student;
      if (!id) return;
      const student = studentById(course, id);
      if (student) student.seat = index;
    });
    persist();
  }
  scrollStudentListToTop();
}

function onPointerMove(event) {
  if (orderDrag && event.pointerId === orderDrag.pointerId) {
    const under = document.elementFromPoint(event.clientX, event.clientY)?.closest(".order-list [data-order]");
    if (under && under !== orderDrag.row && under.parentElement === orderDrag.row.parentElement) {
      const rows = [...under.parentElement.children];
      if (rows.indexOf(orderDrag.row) < rows.indexOf(under)) under.after(orderDrag.row);
      else under.before(orderDrag.row);
      [...under.parentElement.children].forEach((item, index) => {
        const mark = item.querySelector(".order-index");
        if (mark) mark.textContent = String(index + 1);
      });
    }
    return;
  }
  if (nameHold && event.pointerId === nameHold.pointerId && !nameHold.shown) {
    if (Math.hypot(event.clientX - nameHold.x, event.clientY - nameHold.y) > 8) clearNameHold();
  }
  if (!drag || event.pointerId !== drag.pointerId) return;
  if (!drag.moved) {
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 8) return;
    drag.moved = true;
    event.preventDefault();
    liftDragTile(event);
    return;
  }
  event.preventDefault();
  scrollStudentListToTop();
  placeDraggedTile(event);
  moveDragPlaceholder(event);
}

function onPointerUp(event) {
  if (orderDrag && event.pointerId === orderDrag.pointerId) {
    const list = orderDrag.row.parentElement;
    orderDrag.row.classList.remove("is-dragging");
    if (list) tools.orderIds = [...list.children].map((item) => item.dataset.order).filter(Boolean);
    orderDrag = null;
    return;
  }
  if (nameHold && event.pointerId === nameHold.pointerId) {
    const shown = nameHold.shown;
    const id = nameHold.id;
    clearNameHold();
    if (shown) {
      suppressTileClick = true;
      setTimeout(() => { suppressTileClick = false; }, 700);
      setTimeout(hideTileName, 1400);
    }
  }
  if (!drag || event.pointerId !== drag.pointerId) return;
  const moved = drag.moved;
  if (moved) finishDrag();
  drag = null;
  if (!moved) return;
  ignoreClick = true;
  setTimeout(() => {
    ignoreClick = false;
  }, 0);
}

function onSetupFold(event) {
  const fold = event.target;
  if (!(fold instanceof HTMLDetailsElement)) return;
  if (fold.dataset.tool) {
    if (!fold.open) {
      if (tools.open === fold.dataset.tool) tools.open = "";
      return;
    }
    tools.open = fold.dataset.tool;
    stopToolSpin();
    fold.parentElement?.querySelectorAll(".tool-fold").forEach((other) => {
      if (other !== fold) other.open = false;
    });
    scrollOpenedPanel(fold);
    return;
  }
  if (fold.dataset.entries) {
    ui.entriesOpen[fold.dataset.entries] = fold.open;
    if (fold.open) scrollOpenedPanel(fold);
    return;
  }
  if (fold.dataset.hallLog) {
    ui.hallLogOpen[fold.dataset.hallLog] = fold.open;
    return;
  }
  if (!fold.dataset.fold) return;
  if (!fold.open) {
    ui.setupOpen[fold.dataset.fold] = false;
    if (fold.dataset.fold === "backup") keepBackupScroll();
    return;
  }
  ui.setupOpen = { [fold.dataset.fold]: true };
  fold.parentElement?.querySelectorAll(".setup-fold").forEach((other) => {
    if (other !== fold) other.open = false;
  });
  if (fold.dataset.fold === "google" || SETTINGS_FOLDS.includes(fold.dataset.fold)) {
    if (fold.dataset.fold === "backup") keepBackupScroll();
    return;
  }
  scrollOpenedPanel(fold);
}

function onFocusOut(event) {
  const target = event.target;
  // Safari and iOS do not focus buttons on tap, so relatedTarget is often null
  // while the user is choosing a class. Closing here hid the menu before click.
  if (target?.closest?.(".class-pick") && event.relatedTarget && !event.relatedTarget.closest?.(".class-pick")) closeClassMenu();
  if (target?.id !== "student-list") return;
  if (event.relatedTarget?.closest?.("[data-action='save-student-list']")) return;
  const course = courseById(parseRoute().courseId);
  if (!course) return;
  ui.studentDraft[course.id] = target.value;
  syncStudentList(course, target.value, { render: false });
}

function holdViewport() {
  const stopPinch = (event) => {
    if (event.touches && event.touches.length > 1) event.preventDefault();
  };
  document.addEventListener("touchmove", stopPinch, { passive: false });
  document.addEventListener("gesturestart", (event) => event.preventDefault(), { passive: false });
  document.addEventListener("gesturechange", (event) => event.preventDefault(), { passive: false });
  window.addEventListener("wheel", (event) => {
    if (event.ctrlKey) event.preventDefault();
  }, { passive: false });
  window.addEventListener("keydown", (event) => {
    const zoomKey = event.key === "+" || event.key === "-" || event.key === "=" || event.key === "0";
    if ((event.ctrlKey || event.metaKey) && zoomKey) event.preventDefault();
  });
}

function googleAuthReturning() {
  if (sessionStorage.getItem("class-record-google-pending") === "silent") return false;
  return Boolean(sessionStorage.getItem("class-record-google-pending") || sessionStorage.getItem("class-record-google-error"));
}

function rememberScroll() {
  sessionStorage.setItem("class-record-scroll", String(window.scrollY));
}

function restoreRememberedScroll() {
  const saved = sessionStorage.getItem("class-record-scroll");
  sessionStorage.removeItem("class-record-scroll");
  const y = Number(saved);
  if (!Number.isFinite(y)) return;
  requestAnimationFrame(() => window.scrollTo(0, y));
}

function restoreSetupTab() {
  const tab = sessionStorage.getItem("class-record-setup-tab");
  if (!SETUP_TABS.some(([id]) => id === tab)) return;
  sessionStorage.removeItem("class-record-setup-tab");
  ui.setupTab = tab;
  ui.setupOpen = { [tab]: true };
}

function showGoogleSetupAfterSignIn() {
  ui.setupTab = "google";
  ui.setupOpen = { google: true };
  render();
  restoreRememberedScroll();
}

function start() {
  const saved = loadState();
  db = saved || emptyState();
  const firstLaunch = !db.courses.length && !db.ready;
  if (firstLaunch) {
    openOnSetup = true;
    db.ready = true;
    persist();
  } else if (!saved) persist();
  holdViewport();
  appEl.addEventListener("click", (event) => {
    if (!suppressTileClick) return;
    suppressTileClick = false;
    if (event.target.closest(".floor .tile")) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  appEl.addEventListener("contextmenu", (event) => {
    if (event.target.closest(".floor .tile")) event.preventDefault();
  });
  modalEl.addEventListener("click", (event) => {
    const wheelItem = event.target.closest?.(".wheel-item");
    if (wheelItem && modalEl.contains(wheelItem)) {
      event.preventDefault();
      selectWheelItem(wheelItem);
      return;
    }
    if (!ui.quickEntry || !modalEl.contains(event.target)) return;
    if (!event.target.closest?.("[data-action]")) return;
    modalEl.classList.add("quick-entry");
    onClick(event);
  });
  modalEl.addEventListener("input", (event) => {
    if (!ui.quickEntry || !modalEl.contains(event.target)) return;
    onInput(event);
  });
  modalEl.addEventListener("change", (event) => {
    if (!ui.quickEntry || !modalEl.contains(event.target)) return;
    onChange(event);
  });
  modalEl.addEventListener("close", () => {
    if (!ui.quickEntry || ui.quickEntry.paused) return;
    if (!modalEl.classList.contains("quick-entry")) return;
    ui.quickEntry = null;
    ui.capture = null;
    modalEl.classList.remove("quick-entry");
  });
  modalEl.addEventListener("scroll", onWheelScroll, true);
  modalEl.addEventListener("keydown", onClassSwitchKey);
  modalEl.addEventListener("click", onGuideClick);
  modalEl.addEventListener("change", onGuideChange);
  toastEl.addEventListener("click", onClick);
  appEl.addEventListener("click", onClick);
  document.addEventListener("click", (event) => {
    if (!classMenuOpen()) return;
    if (event.target.closest?.(".class-pick")) return;
    closeClassMenu();
  });
  appEl.addEventListener("submit", onSubmit);
  appEl.addEventListener("change", onChange);
  appEl.addEventListener("input", onInput);
  appEl.addEventListener("paste", onStudentPaste);
  appEl.addEventListener("focusout", onFocusOut);
  appEl.addEventListener("keydown", onClassSwitchKey);
  appEl.addEventListener("scroll", onWheelScroll, true);
  appEl.addEventListener("toggle", onSetupFold, true);
  appEl.addEventListener("pointerdown", (event) => {
    if (event.target.closest?.("[data-fold='backup'] > summary")) backupScrollY = window.scrollY;
  }, true);
  appEl.addEventListener("pointerdown", onPointerDown);
  appEl.addEventListener("pointermove", onPointerMove);
  appEl.addEventListener("pointerup", onPointerUp);
  appEl.addEventListener("pointercancel", onPointerUp);
  importEl.addEventListener("change", onImport);
  window.addEventListener("google-access-ready", () => refreshGoogleFields());
  window.addEventListener("google-signin-refresh", () => showToast("Refreshing Google sign-in."));
  window.addEventListener("google-access-ended", () => {
    refreshGoogleFields();
    restoreGoogleSession({ redirect: document.visibilityState === "visible" }).finally(() => refreshGoogleFields());
  });
  window.addEventListener("online", () => {
    paintDeviceStatus();
    scheduleDriveSync();
  });
  window.addEventListener("offline", () => paintDeviceStatus());
  window.addEventListener("hashchange", () => render());
  window.addEventListener("resize", () => requestAnimationFrame(fitSeatTiles));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    refreshGoogleFields();
    checkGoogleAccess({ redirectNow: true });
    if (syncStatus === "pending") scheduleDriveSync();
    tickHallWatch();
  });
  setInterval(() => {
    refreshGoogleFields();
    checkGoogleAccess();
  }, 20000);
  const returningFromGoogle = googleAuthReturning();
  restoreSetupTab();
  render();
  const returningFromCheckout = new URLSearchParams(location.search).has("checkout");
  fetchLicenceConfig().then((config) => {
    licenceConfig = config;
    if (parseRoute().name === "setup") render();
  });
  const hadPlus = plusActive(storedLicence());
  refreshStoredLicence().then(async (record) => {
    if (hadPlus && !plusIsActive()) showFreePlanChangeToast();
    await loadLicenceDevices();
    if (parseRoute().name === "setup" || hadPlus) render();
  });
  finishCheckoutReturn();
  if (!guideHidden() && !returningFromGoogle && !returningFromCheckout) requestAnimationFrame(() => showGuide(0));
  else {
    guideSettled = true;
    maybeRemindBackup();
  }
  resumeGoogle();
}

async function resumeGoogle() {
  const picked = takePickedFolder();
  if (picked?.folder) rememberFolder(picked.folder);
  const result = await takeGoogleResult();
  const silent = result?.pending === "silent";
  if (silent && result?.token) showToast("Refreshing Google sign-in.");
  if (result?.email) rememberGoogleAccount(googleEmail(result.email) || result.email);
  if (result?.error && !silent) showToast(result.error);
  if (result && !silent) showGoogleSetupAfterSignIn();
  if (!storedGoogleToken()) await restoreGoogleSession({ redirect: true });
  refreshGoogleFields();
  const wantsImport = sessionStorage.getItem("class-record-google-import") === "1";
  if (wantsImport) sessionStorage.removeItem("class-record-google-import");
  const wantsPull = sessionStorage.getItem("class-record-google-pull") === "1" || sessionStorage.getItem("class-record-google-save") === "1";
  if (wantsPull) {
    sessionStorage.removeItem("class-record-google-pull");
    sessionStorage.removeItem("class-record-google-save");
  }
  const token = storedGoogleToken();
  const folder = storedFolder();
  if (wantsImport && !result?.error && folder && token?.token && canListDrive(token.scope)) {
    importClassesFromFolder();
  } else if (wantsPull && !result?.error && folder && token?.token && canListDrive(token.scope)) {
    drivePull();
  } else if (!result?.error && result?.pending === "gather-folder" && canListDrive(result.token?.scope)) {
    try {
      await useGatherFolder(result.token.token, { create: true });
    } catch (error) {
      showToast(error.message || "The Gather folder could not be created.");
    }
  } else if (!result?.error && result?.pending === "folder" && canListDrive(result.token?.scope)) {
    chooseDriveFolder(document.getElementById("google-folder-name"));
  } else if (!result?.error && !folder) {
    offerGatherFolder();
  } else if (!result?.error && folder && token?.token && canListDrive(token.scope)) {
    autoDriveSync();
  }
}

start();
