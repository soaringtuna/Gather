import { classDriveZipName, classFolderName, isDatedClassZipName, isLegacyClassZipName, mergeCourses, stateFromCsv } from "./csv.js?v=28";
import {
  classDriveZipBytes,
  courseMediaPaths,
  inflateCourseMedia,
  inspectClassZip,
  inspectLegacyCsv,
  mergeClassCopies,
  packCourse,
  zipBytesFromFolderTree,
} from "./classfolder.js?v=4";

const ZIP_MARK = { gather: "class-zip" };
const MIGRATION_KEY = "class-record-drive-migrated";

export function zipAppProperties(course) {
  return { ...ZIP_MARK, courseId: String(course?.id || "") };
}

export function isClassZipFile(file) {
  const name = String(file?.name || "").toLowerCase();
  return Boolean(file?.id) && (file.appProperties?.gather === "class-zip" || name.endsWith(".zip"));
}

export function isLegacyCsvFile(file) {
  const name = String(file?.name || "").toLowerCase();
  if (!file?.id || !name.endsWith(".csv")) return false;
  if (String(file.mimeType || "").startsWith("application/vnd.google-apps.")) return false;
  return true;
}

export function isFolder(file) {
  return file?.mimeType === "application/vnd.google-apps.folder";
}

function usedZipNames(files) {
  return new Set((files || []).filter(isClassZipFile).map((file) => file.name));
}

export function driveZipNameFor(course, files = [], existingName = "") {
  const used = usedZipNames(files);
  if (existingName) used.delete(existingName);
  return classDriveZipName(course, used, { existingName });
}

function syncUploadName(course, file, existingFiles) {
  const current = String(file?.name || "");
  if (isDatedClassZipName(current)) return current;
  if (current && !isLegacyClassZipName(current)) return current;
  return driveZipNameFor(course, existingFiles, current);
}

export async function courseFromZipBytes(bytes, fileName = "") {
  return inspectClassZip(bytes, fileName);
}

export async function readFolderTreeClass(drive, folder) {
  const children = await drive.listChildren(folder.id);
  const csvFile = children.find((file) => String(file.name || "").toLowerCase() === "class.csv");
  if (!csvFile) return null;
  const csv = await drive.downloadText(csvFile.id);
  const parsed = stateFromCsv(csv);
  if (!parsed.courses?.length) return null;
  const media = new Map();
  for (const child of children.filter(isFolder)) {
    const directory = child.name === "voice memos" ? "voice memos" : child.name === "images" ? "images" : "";
    if (!directory) continue;
    for (const file of await drive.listChildren(child.id)) {
      if (isFolder(file)) continue;
      media.set(`${directory}/${file.name}`, await drive.downloadBytes(file.id));
    }
  }
  const missing = courseMediaPaths(csv).filter((path) => !media.has(path));
  const courses = parsed.courses.map((course) => inflateCourseMedia(course, media));
  return { folder, csv, media, courses, missing };
}

export function migrationState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(MIGRATION_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function rememberMigration(folderId, patch) {
  const current = migrationState();
  current[folderId] = { ...(current[folderId] || {}), ...patch, updatedAt: Date.now() };
  localStorage.setItem(MIGRATION_KEY, JSON.stringify(current));
  return current[folderId];
}

export async function migrateFolderTree(drive, folderId) {
  const result = {
    converted: [],
    skipped: [],
    warnings: [],
    sourceFolders: [],
    inaccessible: false,
  };
  let children;
  try {
    children = await drive.listChildren(folderId);
  } catch (error) {
    const message = String(error.message || "");
    const denied = /403|404|not found|permission|could not be opened|forbidden/i.test(message);
    if (!denied) throw error;
    result.inaccessible = true;
    result.warnings.push({ code: "folder-access", message: message || "The Gather folder could not be opened." });
    return result;
  }
  const zipFiles = children.filter(isClassZipFile);
  const zipByCourse = new Map();
  for (const file of zipFiles) {
    try {
      const inspected = await inspectClassZip(await drive.downloadBytes(file.id), file.name);
      for (const course of inspected.courses) {
        if (course?.id) zipByCourse.set(course.id, file);
      }
    } catch {
      /* A zip that cannot be read is left in place. */
    }
  }
  for (const child of children.filter(isFolder)) {
    let tree;
    try {
      tree = await readFolderTreeClass(drive, child);
    } catch (error) {
      result.warnings.push({ code: "folder-read", message: error.message || "A class folder could not be read.", folderId: child.id });
      continue;
    }
    if (!tree) continue;
    result.sourceFolders.push(child.id);
    for (const course of tree.courses) {
      if (zipByCourse.has(course.id)) {
        result.skipped.push({ courseId: course.id, folderId: child.id, zipId: zipByCourse.get(course.id).id });
        continue;
      }
      const name = driveZipNameFor(course, zipFiles);
      const bytes = zipBytesFromFolderTree({
        folderName: classFolderName(course),
        csv: tree.csv,
        media: tree.media,
      });
      const saved = await drive.uploadBytes({
        folderId,
        name,
        bytes,
        mimeType: "application/zip",
        appProperties: zipAppProperties(course),
      });
      zipFiles.push({ id: saved.id, name, appProperties: zipAppProperties(course) });
      zipByCourse.set(course.id, saved);
      result.converted.push({ courseId: course.id, folderId: child.id, zipId: saved.id, name, missing: tree.missing });
      if (tree.missing.length) {
        result.warnings.push({
          code: "missing-media",
          message: "Some photos or voice notes were missing from an older class folder. The class zip was still saved.",
          courseId: course.id,
          paths: tree.missing,
        });
      }
    }
    const stillThere = drive.getFile ? await drive.getFile(child.id) : true;
    if (!stillThere) throw new Error("Migration must not delete the old class folder.");
  }
  rememberMigration(folderId, {
    done: result.converted.length + result.skipped.length > 0 || children.filter(isFolder).length === 0,
    converted: result.converted.map((item) => item.courseId),
    sourceFolders: result.sourceFolders,
  });
  return result;
}

export async function readClassZips(drive, folderId) {
  const courses = [];
  const files = [];
  const warnings = [];
  const children = await drive.listChildren(folderId);
  for (const file of children.filter(isClassZipFile)) {
    try {
      const inspected = await inspectClassZip(await drive.downloadBytes(file.id), file.name);
      warnings.push(...inspected.warnings);
      if (!inspected.courses.length) continue;
      files.push(file);
      for (const course of inspected.courses) courses.push({ course, file });
    } catch (error) {
      warnings.push({ code: "corrupt", message: error.message || "A class zip could not be opened.", fileName: file.name });
    }
  }
  return { courses, files, warnings, children };
}

export async function syncCourseZip(drive, folderId, course, { file = null, readOnly = false, existingFiles = [] } = {}) {
  const previousName = String(file?.name || "");
  let remoteCourse = null;
  if (file?.id) {
    const inspected = await inspectClassZip(await drive.downloadBytes(file.id), file.name);
    remoteCourse = inspected.courses.find((item) => item.id === course.id) || inspected.courses[0] || null;
    if (readOnly) {
      return {
        uploaded: false,
        file,
        course: remoteCourse ? mergeClassCopies(course, remoteCourse) : course,
        warnings: inspected.warnings,
      };
    }
  } else if (readOnly) {
    const packed = classDriveZipBytes(course, existingFiles.map((item) => item.name));
    const saved = await drive.uploadBytes({
      folderId,
      name: packed.name,
      bytes: packed.bytes,
      mimeType: "application/zip",
      appProperties: zipAppProperties(course),
    });
    return {
      uploaded: true,
      file: { id: saved.id, name: saved.name || packed.name, appProperties: zipAppProperties(course), writable: saved.writable !== false },
      course,
      warnings: [],
    };
  }
  const merged = remoteCourse ? mergeClassCopies(course, remoteCourse) : course;
  const desiredName = syncUploadName(merged, file, existingFiles);
  const packed = classDriveZipBytes(merged, existingFiles.map((item) => item.name).filter((item) => item !== previousName && item !== desiredName));
  const upload = async (name) => drive.uploadBytes({
    fileId: file?.id || "",
    folderId,
    name,
    bytes: packed.bytes,
    mimeType: "application/zip",
    appProperties: zipAppProperties(merged),
  });
  let saved;
  try {
    saved = await upload(desiredName || packed.name);
  } catch (error) {
    if (!file?.id || !previousName || previousName === desiredName) throw error;
    saved = await upload(previousName);
  }
  return {
    uploaded: true,
    file: { id: saved.id, name: saved.name || desiredName || packed.name, appProperties: zipAppProperties(merged), writable: saved.writable !== false },
    course: merged,
    warnings: [],
  };
}

export async function importPickedFiles(drive, files) {
  const courses = [];
  const warnings = [];
  const keepSync = [];
  for (const file of files || []) {
    const meta = file.mimeType || file.name ? file : await drive.getFile(file.id);
    const name = meta?.name || file.name || "";
    try {
      if (String(name).toLowerCase().endsWith(".csv") || isLegacyCsvFile(meta || file)) {
        const inspected = inspectLegacyCsv(await drive.downloadText(file.id), name);
        warnings.push(...inspected.warnings);
        for (const course of inspected.courses) courses.push(course);
        continue;
      }
      const inspected = await inspectClassZip(await drive.downloadBytes(file.id), name);
      warnings.push(...inspected.warnings);
      for (const course of inspected.courses) courses.push(course);
      if (inspected.ok && meta?.writable !== false && meta?.ownedByApp !== false) {
        keepSync.push({ file: meta, courseId: inspected.courses[0]?.id || "" });
      }
    } catch (error) {
      warnings.push({ code: "corrupt", message: error.message || "That file could not be opened.", fileName: name });
    }
  }
  return { courses, warnings, keepSync };
}

export function mergeImportedCourses(localCourses, incoming) {
  return mergeCourses(localCourses, incoming, { includeNew: true });
}

export { packCourse, classDriveZipName };
