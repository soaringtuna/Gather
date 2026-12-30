const COLUMNS = [
  "type",
  "courseId",
  "code",
  "name",
  "grade",
  "gradeLabel",
  "semester",
  "period",
  "sample",
  "seatColumns",
  "seatRows",
  "dailyTarget",
  "weeklyTarget",
  "weekStart",
  "studentId",
  "firstName",
  "lastName",
  "preferredName",
  "seat",
  "expectationId",
  "expectationLabel",
  "expectationDetail",
  "sessionId",
  "date",
  "topic",
  "entryId",
  "kind",
  "level",
  "percent",
  "note",
  "photo",
  "createdAt",
  "markLevel",
  "markPercent",
  "markComment",
  "markLevelValue",
  "checkpointId",
  "checkpointName",
  "checkpointDate",
  "checkpointAverage",
  "checkpointLevel",
  "checkpointPercent",
  "checkpointNote",
  "checkpointCount",
  "expectationsManaged",
  "expectationGroup",
  "curriculumCitation",
  "record",
  "audio",
  "weekStartManual",
  "weekStartAnchor",
  "seatLocked",
  "sinceSnapshot",
  "sinceCheckpointId",
  "seatColumnsSet",
  "passReason",
  "outAt",
  "inAt",
  "passEstimate",
];

function cell(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

function row(record) {
  return COLUMNS.map((key) => cell(record[key])).join(",");
}

function filePart(value) {
  return String(value || "")
    .replace(/[–—]/g, "-")
    .replace(/[,]/g, "")
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function classCsvName(course) {
  const code = filePart(course?.code) || "Class";
  const semester = filePart(course?.semesterLabel) || "Semester not set";
  const period = course?.period ? `Period ${filePart(course.period)}` : "Period not set";
  return `${code} ${semester} ${period}.csv`.slice(0, 180);
}

export function classFolderName(course) {
  const code = filePart(course?.code) || "Class";
  const title = filePart(course?.name);
  const semester = filePart(course?.semesterLabel);
  const yearMatch = semester.match(/\b(20\d{2}(?:\s*-\s*20\d{2})?)\b/);
  const year = yearMatch ? yearMatch[1].replace(/\s+/g, "") : String(new Date().getFullYear());
  const period = course?.period ? `Period ${filePart(course.period)}` : "Period not set";
  const parts = [code];
  if (title && title.toLowerCase() !== code.toLowerCase()) parts.push(title);
  if (semester) parts.push(semester);
  if (!semester.includes(year)) parts.push(year);
  parts.push(period);
  return parts.join(" ").slice(0, 120);
}

const DATED_ZIP_NAME = / – (Sem 1|Sem 2|Summer|Été) – \d{4}-\d{2}-\d{2}(?: [^–]+)? – Gather\.zip$/i;
const LEGACY_ZIP_NAME = / – Gather\.zip$/i;

function currentZipLang() {
  try {
    if (typeof localStorage !== "undefined" && localStorage.getItem("class-record-language") === "fr") return "fr";
  } catch {
    /* Node tests and private mode still get English names. */
  }
  return "en";
}

function ymdFromValue(value) {
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function localToday(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function collectCourseDates(course) {
  const dates = [];
  const push = (value) => {
    const date = ymdFromValue(value);
    if (date) dates.push(date);
  };
  for (const entry of course?.entries || []) {
    push(entry?.date);
    push(entry?.createdAt);
  }
  for (const session of course?.sessions || []) push(session?.date);
  for (const pass of course?.passes || []) {
    push(pass?.date);
    push(pass?.outAt);
  }
  push(course?.weekStart);
  return dates;
}

export function classCreatedDate(course, now = new Date()) {
  const stored = ymdFromValue(course?.createdAt);
  if (stored) return stored;
  const dates = collectCourseDates(course).sort();
  if (dates.length) return dates[0];
  return localToday(now);
}

export function stampCourseCreatedAt(course, now = new Date()) {
  if (!course || typeof course !== "object") return course;
  if (ymdFromValue(course.createdAt)) {
    course.createdAt = ymdFromValue(course.createdAt);
    return course;
  }
  course.createdAt = classCreatedDate(course, now);
  return course;
}

function semesterKindFromLabel(label) {
  const text = String(label || "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  if (!text) return "";
  if (/\b(summer|ete|summertime)\b/.test(text) && !/\b(sem(ester|estre)?\s*[12]|[12]\s*(sem(ester|estre)?))\b/.test(text)) return "summer";
  if (/\b(sem(ester|estre)?\s*2|2(nd|e|eme)?\s*(sem(ester|estre)?))\b/.test(text)) return "2";
  if (/\b(sem(ester|estre)?\s*1|1(st|er|re)?\s*(sem(ester|estre)?))\b/.test(text)) return "1";
  return "";
}

function semesterKindFromDate(date) {
  const month = Number(String(date || "").slice(5, 7));
  if (month === 7 || month === 8) return "summer";
  if (month >= 2 && month <= 6) return "2";
  return "1";
}

export function classSemesterKind(course, date = classCreatedDate(course)) {
  return semesterKindFromLabel(course?.semesterLabel) || semesterKindFromDate(date);
}

export function classSemesterToken(course, lang = currentZipLang(), date = classCreatedDate(course)) {
  const kind = classSemesterKind(course, date);
  if (kind === "summer") return lang === "fr" ? "Été" : "Summer";
  if (kind === "2") return "Sem 2";
  return "Sem 1";
}

export function isDatedClassZipName(name) {
  return DATED_ZIP_NAME.test(String(name || ""));
}

export function isLegacyClassZipName(name) {
  const value = String(name || "");
  return LEGACY_ZIP_NAME.test(value) && !isDatedClassZipName(value);
}

export function classDriveZipName(course, usedNames = [], options = {}) {
  const existingName = String(options.existingName || "");
  if (isDatedClassZipName(existingName)) return existingName.slice(0, 180);
  const lang = options.lang === "fr" || options.lang === "en" ? options.lang : currentZipLang();
  const code = filePart(course?.code) || "Class";
  const period = course?.period ? `P${filePart(course.period)}` : "P";
  const date = classCreatedDate(course, options.now);
  const semester = classSemesterToken(course, lang, date);
  const used = usedNames instanceof Set ? usedNames : new Set(usedNames);
  let name = `${code} ${period} – ${semester} – ${date} – Gather.zip`;
  if (used.has(name)) name = `${code} ${period} – ${semester} – ${date} ${String(course?.id || "").slice(-4)} – Gather.zip`;
  return name.slice(0, 180);
}

export function courseToCsv(course) {
  return stateToCsv({ courses: [course] });
}

export function stateToCsv(state) {
  const lines = [COLUMNS.join(",")];
  for (const course of state.courses || []) {
    lines.push(row({
      type: "course",
      courseId: course.id,
      code: course.code,
      name: course.name,
      grade: course.grade,
      gradeLabel: course.gradeLabel || "",
      semester: course.semesterLabel || "",
      period: course.period || "",
      sample: course.sample ? "1" : "",
      seatColumns: course.seatColumns || 6,
      seatColumnsSet: course.seatColumnsSet ? "1" : "",
      seatRows: course.seatRows || "",
      dailyTarget: course.dailyTarget || "",
      weeklyTarget: course.weeklyTarget || "",
      weekStart: course.weekStart || "",
      createdAt: course.createdAt || "",
      weekStartManual: course.weekStartManual ? "1" : "",
      weekStartAnchor: course.weekStartAnchor || "",
      seatLocked: course.seatLocked ? "1" : "",
      expectationsManaged: course.expectationsManaged ? "1" : "",
      curriculumCitation: course.curriculumCitation || "",
    }));
    for (const student of course.students || []) {
      lines.push(row({
        type: "student",
        courseId: course.id,
        studentId: student.id,
        firstName: student.firstName,
        lastName: student.lastName,
        preferredName: student.preferredName,
        seat: student.seat,
      }));
    }
    for (const item of course.expectations || []) {
      lines.push(row({
        type: "expectation",
        courseId: course.id,
        expectationId: item.id,
        expectationLabel: item.label,
        expectationDetail: item.detail,
        expectationGroup: item.group || "",
      }));
    }
    for (const item of course.learningSkills || []) {
      lines.push(row({
        type: "skill",
        courseId: course.id,
        expectationId: item.id,
        expectationLabel: item.label,
        expectationDetail: item.detail,
        expectationGroup: item.group || "",
      }));
    }
    for (const item of course.behaviourExpectations || []) {
      lines.push(row({
        type: "behaviour",
        courseId: course.id,
        expectationId: item.id,
        expectationLabel: item.label,
        expectationDetail: item.detail,
        expectationGroup: item.group || "",
      }));
    }
    for (const session of course.sessions || []) {
      lines.push(row({
        type: "session",
        courseId: course.id,
        sessionId: session.id,
        date: session.date,
        topic: session.topic || "",
      }));
    }
    for (const entry of course.entries || []) {
      lines.push(row({
        type: "entry",
        courseId: course.id,
        sessionId: entry.sessionId,
        date: entry.date,
        studentId: entry.studentId,
        expectationId: entry.expectationId || "",
        expectationLabel: entry.expectationLabel,
        entryId: entry.id,
        kind: entry.kind,
        record: entry.record === "behaviour" ? "behaviour" : "assessment",
        level: entry.level,
        percent: entry.percent,
        note: entry.note || "",
        photo: entry.photo || "",
        audio: entry.audio || "",
        createdAt: entry.createdAt || "",
      }));
    }
    for (const pass of course.passes || []) {
      lines.push(row({
        type: "pass",
        courseId: course.id,
        studentId: pass.studentId,
        entryId: pass.id,
        date: pass.date,
        passReason: pass.reason,
        outAt: pass.outAt,
        inAt: pass.inAt || "",
        passEstimate: pass.estimate || "",
      }));
    }
    for (const passId of course.deletedPassIds || []) {
      lines.push(row({
        type: "removed-pass",
        courseId: course.id,
        entryId: passId,
      }));
    }
    for (const entryId of course.deletedEntryIds || []) {
      lines.push(row({
        type: "removed-entry",
        courseId: course.id,
        entryId,
      }));
    }
    for (const studentId of course.deletedStudentIds || []) {
      lines.push(row({
        type: "removed-student",
        courseId: course.id,
        studentId,
      }));
    }
    for (const [studentId, mark] of Object.entries(course.marks || {})) {
      lines.push(row({
        type: "mark",
        courseId: course.id,
        studentId,
        markLevel: mark?.level || "",
        markPercent: mark?.percent ?? "",
        markComment: mark?.comment || "",
        markLevelValue: mark?.levelValue ?? "",
        sinceSnapshot: mark?.sinceSnapshot ? "1" : "",
        sinceCheckpointId: mark?.sinceCheckpointId || "",
      }));
      for (const checkpoint of mark?.checkpoints || []) {
        lines.push(row({
          type: "checkpoint",
          courseId: course.id,
          studentId,
          checkpointId: checkpoint.id,
          checkpointName: checkpoint.name,
          checkpointDate: checkpoint.date,
          checkpointAverage: checkpoint.average ?? "",
          checkpointLevel: checkpoint.levelValue ?? "",
          checkpointPercent: checkpoint.percent ?? "",
          checkpointNote: checkpoint.note || "",
          checkpointCount: checkpoint.count ?? "",
          createdAt: checkpoint.createdAt || "",
        }));
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  const source = String(text || "").replace(/^\uFEFF/, "");
  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (char !== "\r") cell += char;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((item) => item.some((value) => value !== ""));
}

export function stateFromCsv(text) {
  const rows = parseCsv(text);
  if (!rows.length) throw new Error("empty");
  const header = rows[0].map((item) => item.trim());
  if (header[0] !== "type" || !header.includes("courseId")) throw new Error("header");
  const index = new Map(header.map((key, position) => [key, position]));
  const value = (record, key) => {
    const position = index.get(key);
    return position == null ? "" : record[position] || "";
  };
  const courses = new Map();
  const ensure = (courseId) => {
    if (!courses.has(courseId)) {
      courses.set(courseId, {
        id: courseId,
        name: "Untitled course",
        code: "",
        grade: 10,
        semesterLabel: "",
        period: "",
        createdAt: "",
        sample: false,
        seatColumns: 6,
        seatRows: "",
        dailyTarget: "",
        weeklyTarget: "",
        weekStart: "",
        students: [],
        expectations: [],
        learningSkills: [],
        behaviourExpectations: [],
        sessions: [],
        entries: [],
        passes: [],
        deletedPassIds: [],
        deletedEntryIds: [],
        deletedStudentIds: [],
        marks: {},
      });
    }
    return courses.get(courseId);
  };
  for (const record of rows.slice(1)) {
    const type = value(record, "type");
    const courseId = value(record, "courseId");
    if (!courseId) continue;
    const course = ensure(courseId);
    if (type === "course") {
      course.name = value(record, "name") || course.name;
      course.code = value(record, "code");
      course.grade = Number(value(record, "grade")) || 10;
      course.gradeLabel = value(record, "gradeLabel");
      course.semesterLabel = value(record, "semester");
      course.period = value(record, "period");
      course.createdAt = value(record, "createdAt");
      course.sample = value(record, "sample") === "1";
      course.seatColumns = Number(value(record, "seatColumns")) || 6;
      course.seatRows = Number(value(record, "seatRows")) || "";
      course.seatColumnsSet = value(record, "seatColumnsSet") === "1";
      course.dailyTarget = Number(value(record, "dailyTarget")) || 0;
      course.weeklyTarget = Number(value(record, "weeklyTarget")) || 0;
      course.weekStart = value(record, "weekStart");
      course.weekStartManual = value(record, "weekStartManual") === "1";
      course.weekStartAnchor = value(record, "weekStartAnchor");
      course.seatLocked = value(record, "seatLocked") === "1";
      course.expectationsManaged = value(record, "expectationsManaged") === "1";
      course.curriculumCitation = value(record, "curriculumCitation");
    } else if (type === "student") {
      course.students.push({
        id: value(record, "studentId"),
        firstName: value(record, "firstName"),
        lastName: value(record, "lastName"),
        preferredName: value(record, "preferredName"),
        seat: Number(value(record, "seat")),
      });
    } else if (type === "expectation" || type === "skill") {
      const item = {
        id: value(record, "expectationId"),
        label: value(record, "expectationLabel"),
        detail: value(record, "expectationDetail"),
        group: value(record, "expectationGroup"),
      };
      if (type === "skill" || String(item.id).startsWith("ls-")) course.learningSkills.push(item);
      else course.expectations.push(item);
    } else if (type === "behaviour") {
      course.behaviourExpectations.push({
        id: value(record, "expectationId"),
        label: value(record, "expectationLabel"),
        detail: value(record, "expectationDetail"),
        group: value(record, "expectationGroup"),
      });
    } else if (type === "session") {
      course.sessions.push({
        id: value(record, "sessionId"),
        date: value(record, "date"),
        topic: value(record, "topic"),
      });
    } else if (type === "entry") {
      course.entries.push({
        id: value(record, "entryId"),
        sessionId: value(record, "sessionId"),
        date: value(record, "date"),
        studentId: value(record, "studentId"),
        kind: value(record, "kind"),
        record: value(record, "record") === "behaviour" ? "behaviour" : "assessment",
        expectationId: value(record, "expectationId") || null,
        expectationLabel: value(record, "expectationLabel"),
        level: value(record, "level"),
        percent: Number(value(record, "percent")),
        note: value(record, "note"),
        photo: value(record, "photo"),
        audio: value(record, "audio"),
        createdAt: value(record, "createdAt"),
      });
    } else if (type === "pass") {
      course.passes.push({
        id: value(record, "entryId"),
        studentId: value(record, "studentId"),
        reason: value(record, "passReason"),
        date: value(record, "date"),
        outAt: value(record, "outAt"),
        inAt: value(record, "inAt"),
        estimate: value(record, "passEstimate"),
      });
    } else if (type === "removed-pass") {
      const passId = value(record, "entryId");
      if (passId) course.deletedPassIds.push(passId);
    } else if (type === "removed-entry") {
      const entryId = value(record, "entryId");
      if (entryId) course.deletedEntryIds.push(entryId);
    } else if (type === "removed-student") {
      const studentId = value(record, "studentId");
      if (studentId) course.deletedStudentIds.push(studentId);
    } else if (type === "mark") {
      const studentId = value(record, "studentId");
      const percent = value(record, "markPercent");
      const levelValue = value(record, "markLevelValue");
      const existing = course.marks[studentId]?.checkpoints || [];
      course.marks[studentId] = {
        level: value(record, "markLevel") || null,
        percent: percent === "" ? null : Number(percent),
        comment: value(record, "markComment"),
        levelValue: levelValue === "" ? undefined : Number(levelValue),
        sinceSnapshot: value(record, "sinceSnapshot") === "1",
        sinceCheckpointId: value(record, "sinceCheckpointId"),
        checkpoints: existing,
      };
    } else if (type === "checkpoint") {
      const studentId = value(record, "studentId");
      if (!course.marks[studentId]) course.marks[studentId] = { level: null, percent: null, comment: "", checkpoints: [] };
      if (!course.marks[studentId].checkpoints) course.marks[studentId].checkpoints = [];
      const average = value(record, "checkpointAverage");
      const levelValue = value(record, "checkpointLevel");
      const percent = value(record, "checkpointPercent");
      course.marks[studentId].checkpoints.push({
        id: value(record, "checkpointId"),
        name: value(record, "checkpointName"),
        date: value(record, "checkpointDate"),
        average: average === "" ? null : Number(average),
        levelValue: levelValue === "" ? null : Number(levelValue),
        percent: percent === "" ? null : Number(percent),
        note: value(record, "checkpointNote"),
        count: Number(value(record, "checkpointCount")) || 0,
        createdAt: value(record, "createdAt"),
      });
    }
  }
  for (const course of courses.values()) {
    const removedStudents = new Set(course.deletedStudentIds);
    course.deletedStudentIds = [...removedStudents];
    course.students = course.students.filter((student) => student.id && !removedStudents.has(student.id));
    for (const entry of course.entries) {
      if (entry.id && removedStudents.has(entry.studentId)) course.deletedEntryIds.push(entry.id);
    }
    const removed = new Set(course.deletedEntryIds);
    course.deletedEntryIds = [...removed];
    course.entries = course.entries.filter((entry) => entry.id && !removed.has(entry.id) && !removedStudents.has(entry.studentId));
    const removedPasses = new Set(course.deletedPassIds || []);
    course.deletedPassIds = [...removedPasses];
    course.passes = (course.passes || []).filter((pass) => pass.id && pass.studentId && !removedStudents.has(pass.studentId) && !removedPasses.has(pass.id));
  }
  return { courses: [...courses.values()].map((course) => stampCourseCreatedAt(course)) };
}

function earlierCreatedAt(left, right) {
  const a = ymdFromValue(left);
  const b = ymdFromValue(right);
  if (a && b) return a <= b ? a : b;
  return a || b || "";
}

function textKey(value) {
  return String(value || "").trim().toLowerCase();
}

function classKey(course) {
  const code = textKey(course?.code);
  if (!code) return "";
  return `${code}|${textKey(course.period)}|${textKey(course.semesterLabel)}`;
}

function studentKey(student) {
  return textKey(`${student?.firstName || ""} ${student?.lastName || ""}`);
}

function copyList(list) {
  return (Array.isArray(list) ? list : []).map((item) => ({ ...item }));
}

function remap(value, map) {
  if (!value) return value || "";
  return map.get(value) || value;
}

function mergeStudents(localStudents, remoteStudents) {
  const students = copyList(localStudents);
  const idMap = new Map();
  for (const remote of remoteStudents || []) {
    const key = studentKey(remote);
    const existing = students.find((student) => remote.id && student.id === remote.id)
      || (key ? students.find((student) => studentKey(student) === key) : null);
    if (existing) {
      if (remote.id) idMap.set(remote.id, existing.id);
      if (!existing.preferredName && remote.preferredName) existing.preferredName = remote.preferredName;
      continue;
    }
    const added = { ...remote };
    students.push(added);
    if (remote.id || added.id) idMap.set(remote.id || added.id, added.id || remote.id);
  }
  return { students, idMap };
}

function mergeNamedItems(localItems, remoteItems) {
  const items = copyList(localItems);
  const idMap = new Map();
  for (const remote of remoteItems || []) {
    const label = textKey(remote.label);
    const existing = items.find((item) => remote.id && item.id === remote.id)
      || (label ? items.find((item) => textKey(item.label) === label) : null);
    if (existing) {
      if (remote.id) idMap.set(remote.id, existing.id);
      if (!existing.detail && remote.detail) existing.detail = remote.detail;
      if (!existing.group && remote.group) existing.group = remote.group;
      continue;
    }
    items.push({ ...remote });
    if (remote.id) idMap.set(remote.id, remote.id);
  }
  return { items, idMap };
}

function mergeSessions(localSessions, remoteSessions) {
  const sessions = copyList(localSessions);
  const idMap = new Map();
  for (const remote of remoteSessions || []) {
    const key = `${remote.date || ""}|${textKey(remote.topic)}`;
    const existing = sessions.find((session) => remote.id && session.id === remote.id)
      || (key !== "|" ? sessions.find((session) => `${session.date || ""}|${textKey(session.topic)}` === key) : null);
    if (existing) {
      if (remote.id) idMap.set(remote.id, existing.id);
      if (!existing.topic && remote.topic) existing.topic = remote.topic;
      continue;
    }
    sessions.push({ ...remote });
    if (remote.id) idMap.set(remote.id, remote.id);
  }
  return { sessions, idMap };
}

function entryScore(entry) {
  return String(entry?.note || "").length + (entry?.photo ? 100000 : 0) + (entry?.audio ? 100000 : 0);
}

function mergeEntry(local, remote) {
  const primary = entryScore(remote) > entryScore(local) ? remote : local;
  const other = primary === remote ? local : remote;
  return {
    ...primary,
    note: primary.note || other.note || "",
    photo: primary.photo || other.photo || "",
    audio: primary.audio || other.audio || "",
  };
}

function mergePasses(localPasses, remotePasses, studentMap, removed) {
  const passes = copyList(localPasses)
    .filter((pass) => pass.id && !removed.has(pass.id))
    .map((pass) => ({ ...pass, studentId: remap(pass.studentId, studentMap) }));
  const seen = new Map(passes.map((pass) => [pass.id, pass]));
  for (const remote of remotePasses || []) {
    const pass = { ...remote, studentId: remap(remote.studentId, studentMap) };
    if (!pass.id || removed.has(pass.id)) continue;
    const existing = seen.get(pass.id);
    if (!existing) {
      passes.push(pass);
      seen.set(pass.id, pass);
      continue;
    }
    if (!existing.inAt && pass.inAt) existing.inAt = pass.inAt;
    if (!existing.estimate && pass.estimate) existing.estimate = pass.estimate;
  }
  return passes;
}

function mergeMarks(localMarks, remoteMarks, studentMap) {
  const marks = {};
  for (const [studentId, mark] of Object.entries(localMarks || {})) {
    marks[studentId] = { ...mark, checkpoints: copyList(mark?.checkpoints) };
  }
  for (const [studentId, mark] of Object.entries(remoteMarks || {})) {
    const id = remap(studentId, studentMap);
    const local = marks[id];
    if (!local) {
      marks[id] = { ...mark, checkpoints: copyList(mark?.checkpoints) };
      continue;
    }
    if (!local.level && mark?.level) local.level = mark.level;
    if ((local.percent == null || local.percent === "") && mark?.percent != null && mark.percent !== "") local.percent = mark.percent;
    if (!local.comment && mark?.comment) local.comment = mark.comment;
    if (local.levelValue == null && mark?.levelValue != null) local.levelValue = mark.levelValue;
    const seen = new Set((local.checkpoints || []).map((item) => item.id).filter(Boolean));
    for (const checkpoint of mark?.checkpoints || []) {
      if (checkpoint.id && seen.has(checkpoint.id)) {
        const existing = local.checkpoints.find((item) => item.id === checkpoint.id);
        if (existing && !existing.note && checkpoint.note) existing.note = checkpoint.note;
        continue;
      }
      local.checkpoints.push({ ...checkpoint });
      if (checkpoint.id) seen.add(checkpoint.id);
    }
  }
  return marks;
}

function mergeCourse(local, remote) {
  const removedStudents = new Set([...(local.deletedStudentIds || []), ...(remote.deletedStudentIds || [])]);
  const students = mergeStudents(
    (local.students || []).filter((student) => !removedStudents.has(student.id)),
    (remote.students || []).filter((student) => !removedStudents.has(student.id)),
  );
  const expectations = mergeNamedItems(local.expectations, remote.expectations);
  const skills = mergeNamedItems(local.learningSkills, remote.learningSkills);
  const behaviour = mergeNamedItems(local.behaviourExpectations, remote.behaviourExpectations);
  const sessions = mergeSessions(local.sessions, remote.sessions);
  const expectationMap = new Map([...expectations.idMap, ...skills.idMap, ...behaviour.idMap]);
  const removed = new Set([...(local.deletedEntryIds || []), ...(remote.deletedEntryIds || [])]);
  const removedPasses = new Set([...(local.deletedPassIds || []), ...(remote.deletedPassIds || [])]);
  for (const entry of [...(local.entries || []), ...(remote.entries || [])]) {
    if (entry?.id && removedStudents.has(remap(entry.studentId, students.idMap))) removed.add(entry.id);
  }
  const entries = copyList(local.entries).filter((entry) => entry.id && !removed.has(entry.id) && !removedStudents.has(entry.studentId));
  const seen = new Map(entries.map((entry) => [entry.id, entry]));
  for (const remoteEntry of remote.entries || []) {
    if (!remoteEntry.id || removed.has(remoteEntry.id)) continue;
    const entry = {
      ...remoteEntry,
      studentId: remap(remoteEntry.studentId, students.idMap),
      expectationId: remap(remoteEntry.expectationId, expectationMap) || null,
      sessionId: remap(remoteEntry.sessionId, sessions.idMap),
    };
    const existing = seen.get(entry.id);
    if (!existing) {
      entries.push(entry);
      seen.set(entry.id, entry);
      continue;
    }
    const merged = mergeEntry(existing, entry);
    merged.studentId = existing.studentId || entry.studentId;
    Object.assign(existing, merged);
  }
  return {
    ...local,
    createdAt: earlierCreatedAt(local.createdAt, remote.createdAt),
    gradeLabel: local.gradeLabel || remote.gradeLabel || "",
    curriculumCitation: local.curriculumCitation || remote.curriculumCitation || "",
    expectationsManaged: Boolean(local.expectationsManaged || remote.expectationsManaged),
    students: students.students,
    expectations: expectations.items,
    learningSkills: skills.items,
    behaviourExpectations: behaviour.items,
    sessions: sessions.sessions,
    entries,
    passes: mergePasses(local.passes, remote.passes, students.idMap, removedPasses),
    deletedEntryIds: [...removed],
    deletedPassIds: [...removedPasses],
    deletedStudentIds: [...removedStudents],
    marks: mergeMarks(local.marks, remote.marks, students.idMap),
  };
}

function pairedRemote(localCourses, remoteCourses) {
  const used = new Set();
  const pairs = (localCourses || []).map((course) => {
    const remote = (remoteCourses || []).find((item) => item.id && item.id === course.id && !used.has(item))
      || (remoteCourses || []).find((item) => {
        const key = classKey(item);
        return key && key === classKey(course) && !used.has(item);
      });
    if (remote) used.add(remote);
    return { course, remote };
  });
  const extra = (remoteCourses || []).filter((item) => !used.has(item));
  return { pairs, extra };
}

export function coursesOnlyInFolder(localCourses, remoteCourses) {
  return pairedRemote(localCourses, remoteCourses).extra;
}

export function mergeCourses(localCourses, remoteCourses, { includeNew = true, newCourses = null } = {}) {
  const { pairs, extra } = pairedRemote(localCourses, remoteCourses);
  const merged = pairs.map(({ course, remote }) => (remote ? mergeCourse(course, remote) : course));
  if (includeNew) merged.push(...(newCourses || extra));
  return merged;
}
