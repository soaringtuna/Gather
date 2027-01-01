import { defaultExpectations, uid } from "./model.js?v=65";
import { stampCourseCreatedAt } from "./csv.js?v=28";

const KEY = "participation-record-v1";
const DEFAULT_SEAT_COLUMNS = 6;

function automaticSeatRows(count, columns) {
  return Math.max(1, Math.min(8, Math.ceil(count / columns) || 1));
}

function normalizeStudent(raw, index) {
  const seat = Number(raw?.seat);
  return {
    id: String(raw?.id || uid("stu")),
    firstName: String(raw?.firstName || "").trim(),
    lastName: String(raw?.lastName || "").trim(),
    preferredName: String(raw?.preferredName || "").trim(),
    seat: Number.isInteger(seat) && seat >= 0 ? seat : index,
  };
}

function normalizeExpectation(raw) {
  const detail = String(raw?.detail || raw?.label || "").trim();
  const label = String(raw?.label || detail).trim();
  if (!label && !detail) return null;
  return { id: String(raw?.id || uid("exp")), label: label || detail, detail: detail || label, group: String(raw?.group || "") };
}

function audioSrc(value) {
  const text = String(value || "");
  if (text.startsWith("data:audio/")) return text;
  if (text.startsWith("data:video/webm")) return text;
  return "";
}

function localDateFromIso(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function normalizePass(raw) {
  const reason = ["bathroom", "administrative", "other"].includes(raw?.reason) ? raw.reason : "";
  const outAt = String(raw?.outAt || "");
  const started = Date.parse(outAt);
  if (!raw?.studentId || !reason || !Number.isFinite(started)) return null;
  const returned = Date.parse(raw?.inAt);
  const inAt = Number.isFinite(returned) && returned >= started ? new Date(returned).toISOString() : "";
  const estimate = ["under5", "about10", "about15", "over20"].includes(raw?.estimate) ? raw.estimate : "";
  return {
    id: String(raw.id || `out-${started}`),
    studentId: String(raw.studentId),
    reason,
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.date || "")) ? String(raw.date) : localDateFromIso(outAt),
    outAt: new Date(started).toISOString(),
    inAt,
    estimate,
  };
}

function normalizePasses(raw, studentIds, removedIds = new Set()) {
  const passes = (Array.isArray(raw) ? raw : [])
    .map(normalizePass)
    .filter((pass) => pass && studentIds.has(pass.studentId) && !removedIds.has(pass.id))
    .sort((a, b) => a.outAt.localeCompare(b.outAt) || a.id.localeCompare(b.id));
  const openByStudent = new Map();
  for (const pass of passes) {
    if (pass.inAt) continue;
    const previous = openByStudent.get(pass.studentId);
    if (previous && !previous.inAt) previous.inAt = pass.outAt;
    openByStudent.set(pass.studentId, pass);
  }
  return passes;
}

function normalizeEntry(raw) {
  const level = String(raw?.level ?? "");
  if (!raw?.studentId || !["conversation", "observation"].includes(raw.kind)) return null;
  if (!["4", "3", "2", "1", "0"].includes(level)) return null;
  const percent = Number(raw.percent);
  return {
    id: String(raw.id || uid("ev")),
    sessionId: String(raw.sessionId || ""),
    date: String(raw.date || ""),
    studentId: String(raw.studentId),
    kind: raw.kind,
    record: raw.record === "behaviour" ? "behaviour" : "assessment",
    expectationId: raw.expectationId ? String(raw.expectationId) : null,
    expectationLabel: String(raw.expectationLabel || "Expectation"),
    level,
    percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : 0,
    note: String(raw.note || ""),
    photo: String(raw.photo || "").startsWith("data:image/") ? String(raw.photo) : "",
    audio: audioSrc(raw.audio),
    createdAt: String(raw.createdAt || new Date().toISOString()),
  };
}

export function normalizeCourse(raw) {
  const grade = Number(raw?.grade);
  const hadExpectations = Array.isArray(raw?.expectations);
  const sourceExpectations = hadExpectations
    ? raw.expectations.map(normalizeExpectation).filter(Boolean)
    : defaultExpectations();
  const savedSkills = Array.isArray(raw?.learningSkills) ? raw.learningSkills.map(normalizeExpectation).filter(Boolean) : [];
  const expectations = [];
  const learningSkills = [...savedSkills];
  const skillIds = new Set(learningSkills.map((item) => item.id));
  for (const item of sourceExpectations) {
    if (hadExpectations && String(item.id).startsWith("ls-")) {
      if (!skillIds.has(item.id)) {
        learningSkills.push(item);
        skillIds.add(item.id);
      }
      continue;
    }
    expectations.push(item);
  }
  const deletedStudentIds = [...new Set((Array.isArray(raw?.deletedStudentIds) ? raw.deletedStudentIds : []).map((id) => String(id)).filter(Boolean))];
  const removedStudents = new Set(deletedStudentIds);
  const students = (Array.isArray(raw?.students) ? raw.students : [])
    .map((student, index) => normalizeStudent(student, index))
    .filter((student) => (student.firstName || student.lastName) && !removedStudents.has(student.id))
    .sort((a, b) => a.seat - b.seat || String(a.lastName).localeCompare(String(b.lastName)));
  const usedSeats = new Set();
  for (const student of students) {
    let seat = student.seat;
    if (!Number.isInteger(seat) || seat < 0 || usedSeats.has(seat)) {
      seat = 0;
      while (usedSeats.has(seat)) seat += 1;
    }
    student.seat = seat;
    usedSeats.add(seat);
  }
  const deletedEntryIds = [...new Set((Array.isArray(raw?.deletedEntryIds) ? raw.deletedEntryIds : []).map((id) => String(id)).filter(Boolean))];
  const normalizedEntries = (Array.isArray(raw?.entries) ? raw.entries : []).map(normalizeEntry).filter(Boolean);
  for (const entry of normalizedEntries) {
    if (removedStudents.has(entry.studentId)) deletedEntryIds.push(entry.id);
  }
  const removedEntries = new Set(deletedEntryIds);
  const deletedPassIds = [...new Set((Array.isArray(raw?.deletedPassIds) ? raw.deletedPassIds : []).map((id) => String(id)).filter(Boolean))];
  return stampCourseCreatedAt({
    id: String(raw?.id || uid("course")),
    name: String(raw?.name || "Untitled course").trim() || "Untitled course",
    code: String(raw?.code || "").trim().toUpperCase(),
    grade: [9, 10, 11, 12].includes(grade) ? grade : 10,
    gradeLabel: String(raw?.gradeLabel || "").trim(),
    semesterLabel: String(raw?.semesterLabel || "").trim(),
    period: ["1", "2", "3", "4", "5"].includes(String(raw?.period || "")) ? String(raw.period) : "",
    createdAt: String(raw?.createdAt || "").trim(),
    sample: Boolean(raw?.sample),
    ...seatGrid(raw, students.length),
    dailyTarget: Number.isInteger(Number(raw?.dailyTarget)) && Number(raw.dailyTarget) > 0 ? Math.min(5, Number(raw.dailyTarget)) : 0,
    weeklyTarget: Number.isInteger(Number(raw?.weeklyTarget)) && Number(raw.weeklyTarget) > 0 ? Math.min(5, Number(raw.weeklyTarget)) : 0,
    weekStart: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.weekStart || "")) ? String(raw.weekStart) : "",
    weekStartManual: Boolean(raw?.weekStartManual),
    weekStartAnchor: /^\d{4}-\d{2}-\d{2}$/.test(String(raw?.weekStartAnchor || "")) ? String(raw.weekStartAnchor) : "",
    seatLocked: Boolean(raw?.seatLocked),
    students,
    expectations,
    learningSkills,
    behaviourExpectations: Array.isArray(raw?.behaviourExpectations) ? raw.behaviourExpectations.map(normalizeExpectation).filter(Boolean) : [],
    expectationsManaged: Boolean(raw?.expectationsManaged),
    curriculumCitation: String(raw?.curriculumCitation || "").trim().slice(0, 400),
    sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
    deletedEntryIds: [...removedEntries],
    deletedPassIds,
    deletedStudentIds,
    entries: normalizedEntries.filter((entry) => entry && !removedEntries.has(entry.id) && !removedStudents.has(entry.studentId)),
    passes: normalizePasses(raw?.passes, new Set(students.map((student) => student.id)), new Set(deletedPassIds)),
    marks: raw?.marks && typeof raw.marks === "object" ? raw.marks : {},
  });
}

function seatGrid(raw, studentCount) {
  const storedColumns = Number(raw?.seatColumns);
  const storedRows = Number(raw?.seatRows);
  const columnsInRange = storedColumns >= 2 && storedColumns <= 8;
  const rowsInRange = storedRows >= 1 && storedRows <= 8;
  const columnsSet = Boolean(raw?.seatColumnsSet);
  const previousDefaultRows = automaticSeatRows(studentCount, 4);
  const stillInitialLayout = !columnsSet && !raw?.seatLocked && (!columnsInRange || storedColumns === 4) && (!rowsInRange || Math.round(storedRows) === previousDefaultRows);
  const columns = stillInitialLayout || !columnsInRange ? DEFAULT_SEAT_COLUMNS : storedColumns;
  return {
    seatColumns: columns,
    seatRows: stillInitialLayout || !rowsInRange ? automaticSeatRows(studentCount, columns) : Math.round(storedRows),
    seatColumnsSet: columnsSet || stillInitialLayout,
  };
}

export function normalizeState(raw) {
  const courses = (Array.isArray(raw?.courses) ? raw.courses : []).map(normalizeCourse).filter((course) => !course.sample);
  const lastCourseId = courses.some((course) => course.id === raw?.lastCourseId) ? raw.lastCourseId : courses[0]?.id || null;
  return { version: 3, lastCourseId, backupEmail: String(raw?.backupEmail || "").trim(), courses, ready: Boolean(raw?.ready) || courses.length > 0 };
}

export function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.courses)) return null;
    return normalizeState(parsed);
  } catch {
    return null;
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function emptyState() {
  return { version: 3, lastCourseId: null, backupEmail: "", courses: [], ready: false };
}
