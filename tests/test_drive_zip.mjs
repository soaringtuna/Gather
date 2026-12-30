import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { classDriveZipName, mergeCourses } from "../js/csv.js";
import {
  classDriveZipBytes,
  courseZipBytes,
  inspectClassZip,
  inspectLegacyCsv,
  mergeClassCopies,
} from "../js/classfolder.js";
import { zipStore } from "../js/zip.js";
import { createMockDrive, seedLegacyClassFolder } from "../js/mockdrive.js";
import { migrateFolderTree, syncCourseZip, importPickedFiles } from "../js/drivesync.js";
import { courseIsReadOnly, lockedClassCount, plusActive } from "../js/licence.js";
import { hasDriveAccess, DRIVE_FILE_SCOPE } from "../js/scopes.js";
import { packCourse } from "../js/classfolder.js";

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

const PHOTO = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x00, 0x01, 0x02, 0x03]).toString("base64")}`;
const AUDIO = `data:audio/webm;base64,${Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04]).toString("base64")}`;

function course(id, code, period, extra = {}) {
  return {
    id,
    name: extra.name || `${code} class`,
    code,
    grade: 10,
    semesterLabel: extra.semesterLabel ?? "Semester 1, 2026-27",
    period,
    createdAt: extra.createdAt || "",
    students: [{ id: `${id}-s1`, firstName: "Ava", lastName: "Chen", seat: 0 }],
    expectations: [{ id: `${id}-e1`, label: "A1.1", detail: "A1.1" }],
    entries: extra.entries || [],
    deletedEntryIds: extra.deletedEntryIds || [],
    deletedStudentIds: [],
    marks: {},
    sessions: [],
    passes: [],
  };
}

function entry(id, note, media = {}) {
  return {
    id,
    studentId: "c1-s1",
    kind: "observation",
    record: "assessment",
    expectationId: "c1-e1",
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

const sample = course("c1", "MPM2D", "1", {
  entries: [entry("e1", "Talked through the equation", { photo: PHOTO, audio: AUDIO })],
});

assert.equal(classDriveZipName(sample), "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip");
assert.equal(classDriveZipName(sample, ["MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip"]), "MPM2D P1 – Sem 1 – 2026-09-01 c1 – Gather.zip");

const packed = classDriveZipBytes(sample);
assert.equal(packed.name, "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip");
const roundTrip = await inspectClassZip(packed.bytes, packed.name);
assert.equal(roundTrip.ok, true);
assert.equal(roundTrip.courses[0].id, "c1");
assert.equal(roundTrip.courses[0].entries[0].id, "e1");
assert.match(roundTrip.courses[0].entries[0].photo, /^data:image\/jpeg;base64,/);
assert.match(roundTrip.courses[0].entries[0].audio, /^data:audio\/webm;base64,/);

const deviceZip = courseZipBytes(sample);
assert.equal(deviceZip.name, packed.name);
const deviceRound = await inspectClassZip(deviceZip.bytes, deviceZip.name);
assert.equal(deviceRound.courses[0].entries[0].note, "Talked through the equation");

function namedCourse(createdAt, semesterLabel = "") {
  return course("c-bound", "MPM2D", "1", { createdAt, semesterLabel, entries: [] });
}
assert.equal(classDriveZipName(namedCourse("2026-01-31")), "MPM2D P1 – Sem 1 – 2026-01-31 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-02-01")), "MPM2D P1 – Sem 2 – 2026-02-01 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-06-30")), "MPM2D P1 – Sem 2 – 2026-06-30 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-07-01")), "MPM2D P1 – Summer – 2026-07-01 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-08-31")), "MPM2D P1 – Summer – 2026-08-31 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-09-01")), "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-09-03", "Semester 2, 2026-27")), "MPM2D P1 – Sem 2 – 2026-09-03 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-07-15"), [], { lang: "fr" }), "MPM2D P1 – Été – 2026-07-15 – Gather.zip");
assert.equal(classDriveZipName(namedCourse("2026-09-03"), [], { lang: "fr" }), "MPM2D P1 – Sem 1 – 2026-09-03 – Gather.zip");

const stable = namedCourse("2026-09-03", "Semester 1");
const firstName = classDriveZipName(stable, [], { lang: "en", now: new Date("2026-09-03T12:00:00") });
const laterName = classDriveZipName(stable, [], { lang: "en", now: new Date("2026-12-30T12:00:00") });
assert.equal(firstName, laterName);
assert.equal(firstName, "MPM2D P1 – Sem 1 – 2026-09-03 – Gather.zip");
assert.equal(classDriveZipName(stable, [], { lang: "fr", existingName: firstName }), firstName);
assert.equal(classDriveZipName(namedCourse("2026-07-15"), [], { lang: "en", existingName: "MPM2D P1 – Été – 2026-07-15 – Gather.zip" }), "MPM2D P1 – Été – 2026-07-15 – Gather.zip");

const left = course("c1", "MPM2D", "1", {
  entries: [entry("e1", "Device A note", { photo: PHOTO })],
});
const right = course("c1", "MPM2D", "1", {
  entries: [entry("e2", "Device B note", { audio: AUDIO })],
});
const merged = mergeClassCopies(left, right);
assert.deepEqual(merged.entries.map((item) => item.id).sort(), ["e1", "e2"]);
assert.equal(merged.entries.find((item) => item.id === "e1").photo.startsWith("data:image/"), true);
assert.equal(merged.entries.find((item) => item.id === "e2").audio.startsWith("data:audio/"), true);

const edited = mergeClassCopies(
  course("c1", "MPM2D", "1", { entries: [entry("e1", "Newer note")] }),
  course("c1", "MPM2D", "1", { entries: [entry("e1", "Old")] }),
);
assert.equal(edited.entries[0].note, "Newer note");

const deleted = mergeCourses(
  [course("c1", "MPM2D", "1", { entries: [], deletedEntryIds: ["e1"] })],
  [course("c1", "MPM2D", "1", { entries: [entry("e1", "Still on the other device")] })],
)[0];
assert.equal(deleted.entries.length, 0);
assert.equal(deleted.deletedEntryIds.includes("e1"), true);

const corrupt = await inspectClassZip(new Uint8Array([1, 2, 3, 4]), "bad.zip");
assert.equal(corrupt.ok, false);
assert.equal(corrupt.warnings[0].code, "corrupt");

const missingCsv = await inspectClassZip(zipStore([{ name: "readme.txt", data: new TextEncoder().encode("hello") }]), "empty.zip");
assert.equal(missingCsv.ok, false);
assert.equal(missingCsv.warnings.some((item) => item.code === "missing-csv"), true);

const nestedBytes = zipStore([
  { name: "extra/MPM2D class/class.csv", data: new TextEncoder().encode(packCourse(sample).csv) },
]);
const nested = await inspectClassZip(nestedBytes, "nested.zip");
assert.equal(nested.ok, true);
assert.equal(nested.warnings.some((item) => item.code === "nested-folder"), true);
assert.equal(nested.courses[0].id, "c1");

const missingMediaBytes = zipStore([
  { name: `${packed.folderName}/class.csv`, data: new TextEncoder().encode(packCourse(sample).csv) },
]);
const missingMedia = await inspectClassZip(missingMediaBytes, "missing-media.zip");
assert.equal(missingMedia.ok, true);
assert.equal(missingMedia.warnings.some((item) => item.code === "missing-media"), true);
assert.equal(missingMedia.courses[0].entries[0].id, "e1");

const legacy = inspectLegacyCsv(packCourse(course("c9", "CHC2D", "2")).csv, "old.csv");
assert.equal(legacy.ok, true);
assert.equal(legacy.warnings[0].code, "legacy-csv");
assert.equal(legacy.courses[0].id, "c9");

const drive = createMockDrive();
const packedSample = packCourse(sample);
const photoBytes = packedSample.files.find((file) => file.path.startsWith("images/")).bytes;
const audioBytes = packedSample.files.find((file) => file.path.startsWith("voice memos/")).bytes;
const seeded = seedLegacyClassFolder(drive, {
  className: "MPM2D class folder",
  course: sample,
  csv: packedSample.csv,
  media: {
    [`images/${sample.entries[0].id}.jpg`]: photoBytes,
    [`voice memos/${sample.entries[0].id}.webm`]: audioBytes,
  },
});
const firstMigration = await migrateFolderTree(drive, seeded.gather.id);
assert.equal(firstMigration.converted.length, 1);
assert.equal(drive.folderTreeIntact(seeded.classFolder.id), true);
assert.equal(drive.folderTreeIntact(seeded.images.id), true);
const zipFiles = (await drive.listChildren(seeded.gather.id)).filter((file) => file.name.endsWith(".zip"));
assert.equal(zipFiles.length, 1);
assert.equal(zipFiles[0].name, "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip");
const migrated = await inspectClassZip(await drive.downloadBytes(zipFiles[0].id), zipFiles[0].name);
assert.equal(migrated.courses[0].entries[0].photo.startsWith("data:image/"), true);
assert.equal(migrated.courses[0].entries[0].audio.startsWith("data:audio/"), true);

const secondMigration = await migrateFolderTree(drive, seeded.gather.id);
assert.equal(secondMigration.converted.length, 0);
assert.equal(secondMigration.skipped.length, 1);
assert.equal((await drive.listChildren(seeded.gather.id)).filter((file) => file.name.endsWith(".zip")).length, 1);
assert.equal(drive.folderTreeIntact(seeded.classFolder.id), true);
assert.equal(drive.state.deleted.length, 0);

const extra = course("c2", "CHC2D", "2", { entries: [entry("e9", "Second class")] });
extra.entries[0].studentId = "c2-s1";
const extraPacked = packCourse(extra);
seedLegacyClassFolder;
const class2 = drive.createFolder("CHC2D class folder", seeded.gather.id, { gather: "class-folder", courseId: extra.id });
drive.createFolder("images", class2.id);
drive.createFolder("voice memos", class2.id);
drive.createFile({
  name: "class.csv",
  parentId: class2.id,
  bytes: new TextEncoder().encode(extraPacked.csv),
  mimeType: "text/csv",
});
const allMigrated = await migrateFolderTree(drive, seeded.gather.id);
assert.equal(allMigrated.converted.some((item) => item.courseId === "c2"), true);
assert.equal(drive.folderTreeIntact(class2.id), true);

const freeCourses = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
assert.equal(courseIsReadOnly("c1", freeCourses, null, Date.now(), "device"), false);
assert.equal(courseIsReadOnly("c2", freeCourses, null, Date.now(), "device"), true);
assert.equal(lockedClassCount(freeCourses, null, Date.now(), "device"), 2);

const zipBefore = await drive.downloadBytes(zipFiles[0].id);
const readOnlySync = await syncCourseZip(drive, seeded.gather.id, {
  ...migrated.courses[0],
  entries: [...migrated.courses[0].entries, entry("e-local", "Should not overwrite Drive")],
}, { file: zipFiles[0], readOnly: true, existingFiles: zipFiles });
assert.equal(readOnlySync.uploaded, false);
const zipAfter = await drive.downloadBytes(zipFiles[0].id);
assert.equal(Buffer.from(zipAfter).equals(Buffer.from(zipBefore)), true);

const plusRecord = { payload: { plan: "plus", exp: Math.floor(Date.now() / 1000) + 86400, device: "device" } };
assert.equal(plusActive(plusRecord, Date.now(), "device"), true);
assert.equal(courseIsReadOnly("c2", freeCourses, plusRecord, Date.now(), "device"), false);

const renameDrive = createMockDrive();
const renameFolder = renameDrive.createFolder("Gather", "root");
const oldNamed = renameDrive.createFile({
  name: "MPM2D P1 – Gather.zip",
  parentId: renameFolder.id,
  bytes: packed.bytes,
  mimeType: "application/zip",
  appProperties: { gather: "class-zip", courseId: "c1" },
});
const renamed = await syncCourseZip(renameDrive, renameFolder.id, sample, {
  file: oldNamed,
  existingFiles: [oldNamed],
});
assert.equal(renamed.file.id, oldNamed.id);
assert.equal(renamed.file.name, "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip");
assert.equal((await renameDrive.listChildren(renameFolder.id)).filter((file) => file.name.endsWith(".zip")).length, 1);
const kept = await syncCourseZip(renameDrive, renameFolder.id, sample, {
  file: { ...renamed.file, name: renamed.file.name },
  existingFiles: await renameDrive.listChildren(renameFolder.id),
});
assert.equal(kept.file.id, oldNamed.id);
assert.equal(kept.file.name, renamed.file.name);
assert.equal((await renameDrive.listChildren(renameFolder.id)).filter((file) => file.name.endsWith(".zip")).length, 1);

localStorage.setItem("class-record-language", "fr");
const frenchKept = await syncCourseZip(renameDrive, renameFolder.id, sample, {
  file: { id: oldNamed.id, name: "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip" },
  existingFiles: await renameDrive.listChildren(renameFolder.id),
});
assert.equal(frenchKept.file.id, oldNamed.id);
assert.equal(frenchKept.file.name, "MPM2D P1 – Sem 1 – 2026-09-01 – Gather.zip");
localStorage.setItem("class-record-language", "en");

const renameFailFile = renameDrive.createFile({
  name: "CHC2D P2 – Gather.zip",
  parentId: renameFolder.id,
  bytes: classDriveZipBytes(extra).bytes,
  mimeType: "application/zip",
  appProperties: { gather: "class-zip", courseId: extra.id },
});
const originalUpload = renameDrive.uploadBytes.bind(renameDrive);
renameDrive.uploadBytes = async (options) => {
  if (options.fileId === renameFailFile.id && options.name !== renameFailFile.name) {
    throw new Error("The class file could not be saved.");
  }
  return originalUpload(options);
};
const failedRename = await syncCourseZip(renameDrive, renameFolder.id, extra, {
  file: renameFailFile,
  existingFiles: [renameFailFile],
});
renameDrive.uploadBytes = originalUpload;
assert.equal(failedRename.uploaded, true);
assert.equal(failedRename.file.id, renameFailFile.id);
assert.equal(failedRename.file.name, "CHC2D P2 – Gather.zip");
assert.equal((await inspectClassZip(await renameDrive.downloadBytes(renameFailFile.id), failedRename.file.name)).courses[0].id, "c2");
assert.equal((await renameDrive.listChildren(renameFolder.id)).filter((file) => file.appProperties?.courseId === extra.id).length, 1);

const oldReadOnlyBytes = await renameDrive.downloadBytes(renameFailFile.id);
const oldReadOnly = await syncCourseZip(renameDrive, renameFolder.id, {
  ...extra,
  entries: [...extra.entries, entry("e-locked", "Should not overwrite Drive")],
}, { file: renameFailFile, readOnly: true, existingFiles: [renameFailFile] });
assert.equal(oldReadOnly.uploaded, false);
assert.equal(oldReadOnly.file.name, "CHC2D P2 – Gather.zip");
assert.equal(Buffer.from(await renameDrive.downloadBytes(renameFailFile.id)).equals(Buffer.from(oldReadOnlyBytes)), true);

const oldImportDrive = createMockDrive();
const oldShared = oldImportDrive.createFile({
  name: "Shared MPM2D P1 – Gather.zip",
  parentId: "root",
  bytes: packed.bytes,
  mimeType: "application/zip",
  writable: false,
  ownedByApp: false,
});
oldImportDrive.setPicked([{ id: oldShared.id, name: oldShared.name, mimeType: "application/zip", writable: false }]);
const imported = await importPickedFiles(oldImportDrive, await oldImportDrive.pickClassFiles());
assert.equal(imported.courses[0].id, "c1");
assert.equal(imported.keepSync.length, 0);

const legacyFolder = createMockDrive();
const legacySeed = seedLegacyClassFolder(legacyFolder, {
  className: "MPM2D class folder",
  course: sample,
  csv: packedSample.csv,
  media: {
    [`images/${sample.entries[0].id}.jpg`]: photoBytes,
    [`voice memos/${sample.entries[0].id}.webm`]: audioBytes,
  },
});
legacyFolder.createFile({
  name: "MPM2D P1 – Gather.zip",
  parentId: legacySeed.gather.id,
  bytes: packed.bytes,
  mimeType: "application/zip",
  appProperties: { gather: "class-zip", courseId: "c1" },
});
const skippedOld = await migrateFolderTree(legacyFolder, legacySeed.gather.id);
assert.equal(skippedOld.converted.length, 0);
assert.equal(skippedOld.skipped.length, 1);
assert.equal((await legacyFolder.listChildren(legacySeed.gather.id)).filter((file) => file.name.endsWith(".zip")).length, 1);
assert.equal(legacyFolder.folderTreeIntact(legacySeed.classFolder.id), true);

assert.equal(hasDriveAccess(`openid email profile ${DRIVE_FILE_SCOPE}`), true);
assert.equal(hasDriveAccess("openid email profile https://www.googleapis.com/auth/drive"), true);

const ROOT = new URL("..", import.meta.url).pathname;
function walk(dir, files = []) {
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules" || name === "tests") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, files);
    else files.push(path);
  }
  return files;
}
const offenders = [];
for (const file of walk(ROOT)) {
  if (!/\.(js|py|html|json|webmanifest)$/.test(file)) continue;
  const text = readFileSync(file, "utf8");
  const matches = text.match(/https:\/\/www\.googleapis\.com\/auth\/drive(?!\.file)/g);
  if (matches) offenders.push(`${file}: ${matches.join(", ")}`);
}
assert.deepEqual(offenders, [], `full drive scope must not be requested:\n${offenders.join("\n")}`);

console.log("drive zip sync, migration, licence, and scope guard ok");
