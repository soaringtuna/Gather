import { classDriveZipName, classFolderName, courseToCsv, mergeCourses, stateFromCsv } from "./csv.js?v=28";
import { unzip, zipStore } from "./zip.js?v=2";

const IMAGE_DIR = "images";
const VOICE_DIR = "voice memos";

function bytesFromBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function base64FromBytes(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function dataUrlParts(value) {
  const match = String(value || "").match(/^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return null;
  return { mime: match[1], bytes: bytesFromBase64(match[2].replace(/\s+/g, "")) };
}

function extensionFor(mime, kind) {
  const type = String(mime || "").toLowerCase();
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  if (type.includes("jpeg") || type.includes("jpg")) return "jpg";
  if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
  if (type.includes("mp4") || type.includes("m4a")) return "m4a";
  if (type.includes("ogg")) return "ogg";
  if (type.includes("wav")) return "wav";
  if (type.includes("webm")) return kind === "image" ? "webp" : "webm";
  return kind === "image" ? "jpg" : "webm";
}

function mimeForPath(path, kind) {
  const lower = String(path || "").toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".webm")) return kind === "image" ? "video/webm" : "audio/webm";
  return kind === "image" ? "image/jpeg" : "audio/webm";
}

export function safeMediaPath(path) {
  const clean = String(path || "").replaceAll("\\", "/").replace(/^\/+/, "");
  if (!clean || clean.includes("..")) return "";
  if (clean.startsWith(`${IMAGE_DIR}/`) || clean.startsWith(`${VOICE_DIR}/`)) return clean;
  return "";
}

function mediaName(entryId, mime, kind) {
  const id = String(entryId || "entry").replace(/[^A-Za-z0-9._-]+/g, "-");
  return `${kind === "image" ? IMAGE_DIR : VOICE_DIR}/${id}.${extensionFor(mime, kind)}`;
}

export function packCourse(course) {
  const files = [];
  const packed = {
    ...course,
    entries: (course.entries || []).map((entry) => {
      const next = { ...entry };
      const photo = dataUrlParts(entry.photo);
      if (photo) {
        const path = mediaName(entry.id, photo.mime, "image");
        files.push({ path, mime: photo.mime, bytes: photo.bytes });
        next.photo = path;
      } else if (!safeMediaPath(entry.photo)) next.photo = "";
      const audio = dataUrlParts(entry.audio);
      if (audio) {
        const path = mediaName(entry.id, audio.mime, "voice");
        files.push({ path, mime: audio.mime, bytes: audio.bytes });
        next.audio = path;
      } else if (!safeMediaPath(entry.audio)) next.audio = "";
      return next;
    }),
  };
  return {
    folderName: classFolderName(course),
    csv: courseToCsv(packed),
    files,
  };
}

export function courseMediaPaths(csv) {
  const parsed = stateFromCsv(csv);
  const paths = new Set();
  for (const course of parsed.courses || []) {
    for (const entry of course.entries || []) {
      const photo = safeMediaPath(entry.photo);
      const audio = safeMediaPath(entry.audio);
      if (photo) paths.add(photo);
      if (audio) paths.add(audio);
    }
  }
  return [...paths];
}

export function inflateCourseMedia(course, files) {
  const byPath = files instanceof Map ? files : new Map(Object.entries(files || {}));
  return {
    ...course,
    entries: (course.entries || []).map((entry) => {
      const next = { ...entry };
      const photoPath = safeMediaPath(entry.photo);
      if (photoPath && byPath.has(photoPath)) {
        const bytes = byPath.get(photoPath);
        next.photo = `data:${mimeForPath(photoPath, "image")};base64,${base64FromBytes(bytes)}`;
      }
      const audioPath = safeMediaPath(entry.audio);
      if (audioPath && byPath.has(audioPath)) {
        const bytes = byPath.get(audioPath);
        next.audio = `data:${mimeForPath(audioPath, "voice")};base64,${base64FromBytes(bytes)}`;
      }
      return next;
    }),
  };
}

export function courseZipName(course) {
  return classDriveZipName(course);
}

function zipFilesForCourse(course) {
  const packed = packCourse(course);
  const encoder = new TextEncoder();
  const files = [
    { name: `${packed.folderName}/class.csv`, data: encoder.encode(packed.csv) },
    ...packed.files.map((file) => ({ name: `${packed.folderName}/${file.path}`, data: file.bytes })),
  ];
  if (!packed.files.some((file) => file.path.startsWith(`${IMAGE_DIR}/`))) {
    files.push({ name: `${packed.folderName}/${IMAGE_DIR}/`, data: new Uint8Array() });
  }
  if (!packed.files.some((file) => file.path.startsWith(`${VOICE_DIR}/`))) {
    files.push({ name: `${packed.folderName}/${VOICE_DIR}/`, data: new Uint8Array() });
  }
  return { packed, files };
}

export function courseZipBytes(course) {
  const { packed, files } = zipFilesForCourse(course);
  return { name: classDriveZipName(course), bytes: zipStore(files), folderName: packed.folderName };
}

export function classDriveZipBytes(course, usedNames = []) {
  const { packed, files } = zipFilesForCourse(course);
  return {
    name: classDriveZipName(course, usedNames),
    bytes: zipStore(files),
    folderName: packed.folderName,
  };
}

export function mergeClassCopies(localCourse, remoteCourse) {
  if (!localCourse) return remoteCourse;
  if (!remoteCourse) return localCourse;
  return mergeCourses([localCourse], [remoteCourse], { includeNew: false })[0];
}

function folderPrefix(csvPath) {
  const clean = csvPath.replaceAll("\\", "/");
  const slash = clean.lastIndexOf("/");
  return slash === -1 ? "" : clean.slice(0, slash + 1);
}

function warning(code, message, extra = {}) {
  return { code, message, ...extra };
}

export function inspectLegacyCsv(text, fileName = "") {
  const warnings = [];
  try {
    const parsed = stateFromCsv(text);
    if (!parsed.courses?.length) {
      return { ok: false, courses: [], warnings: [warning("missing-csv", "That file is not a Gather class file.", { fileName })] };
    }
    warnings.push(warning("legacy-csv", "This older class file has no photos or voice notes. The class list and notes were imported.", { fileName }));
    return { ok: true, courses: parsed.courses, warnings };
  } catch {
    return { ok: false, courses: [], warnings: [warning("missing-csv", "That file is not a Gather class file.", { fileName })] };
  }
}

export async function inspectClassZip(buffer, fileName = "") {
  const warnings = [];
  let files;
  try {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
      return { ok: false, courses: [], warnings: [warning("corrupt", "That zip file could not be opened.", { fileName })], files: [] };
    }
    files = await unzip(bytes);
  } catch {
    return { ok: false, courses: [], warnings: [warning("corrupt", "That zip file could not be opened.", { fileName })], files: [] };
  }
  const classCsv = files.filter((file) => /(^|\/)class\.csv$/i.test(file.name));
  const looseCsv = files.filter((file) => file.name.toLowerCase().endsWith(".csv") && !/(^|\/)class\.csv$/i.test(file.name));
  if (!classCsv.length && !looseCsv.length) {
    return { ok: false, courses: [], warnings: [warning("missing-csv", "That zip file has no class.csv file.", { fileName })], files };
  }
  if (!classCsv.length && looseCsv.length) {
    warnings.push(warning("legacy-csv", "This zip has an older class file and no class.csv. Gather imported what it could read.", { fileName }));
  }
  const nested = classCsv.some((file) => file.name.replaceAll("\\", "/").split("/").filter(Boolean).length > 2);
  if (nested) {
    warnings.push(warning("nested-folder", "That zip file has an extra folder around the class. Gather still imported the class inside it.", { fileName }));
  }
  const csvFiles = classCsv.length ? classCsv : looseCsv;
  const courses = [];
  const decoder = new TextDecoder();
  const missingMedia = [];
  for (const csvFile of csvFiles) {
    let parsed;
    try {
      parsed = stateFromCsv(decoder.decode(csvFile.data));
    } catch {
      warnings.push(warning("missing-csv", "A class file in that zip could not be read.", { fileName, path: csvFile.name }));
      continue;
    }
    if (!parsed.courses?.length) continue;
    const prefix = folderPrefix(csvFile.name);
    const media = new Map();
    for (const file of files) {
      if (prefix && !file.name.startsWith(prefix)) continue;
      const relative = prefix ? file.name.slice(prefix.length) : file.name;
      const path = safeMediaPath(relative);
      if (path) media.set(path, file.data);
    }
    for (const path of courseMediaPaths(decoder.decode(csvFile.data))) {
      if (!media.has(path)) missingMedia.push(path);
    }
    for (const course of parsed.courses) courses.push(inflateCourseMedia(course, media));
  }
  if (missingMedia.length) {
    warnings.push(warning("missing-media", "Some photos or voice notes named in the class file are missing from the zip. The class was imported, and those entries stay without that media.", { fileName, paths: missingMedia }));
  }
  if (!courses.length) {
    return { ok: false, courses: [], warnings: [...warnings, warning("missing-csv", "That zip file has no Gather class data.", { fileName })], files };
  }
  return { ok: true, courses, warnings, files };
}

export async function coursesFromZip(buffer) {
  const inspected = await inspectClassZip(buffer);
  if (!inspected.ok) throw new Error(inspected.warnings[0]?.message || "That file is not a Gather class zip.");
  return inspected.courses;
}

export function zipBytesFromFolderTree({ folderName, csv, media }) {
  const encoder = new TextEncoder();
  const files = [{ name: `${folderName}/class.csv`, data: encoder.encode(csv) }];
  const mediaMap = media instanceof Map ? media : new Map(Object.entries(media || {}));
  for (const [path, bytes] of mediaMap) {
    const clean = safeMediaPath(path);
    if (!clean) continue;
    files.push({ name: `${folderName}/${clean}`, data: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes) });
  }
  if (![...mediaMap.keys()].some((path) => String(path).startsWith(`${IMAGE_DIR}/`))) {
    files.push({ name: `${folderName}/${IMAGE_DIR}/`, data: new Uint8Array() });
  }
  if (![...mediaMap.keys()].some((path) => String(path).startsWith(`${VOICE_DIR}/`))) {
    files.push({ name: `${folderName}/${VOICE_DIR}/`, data: new Uint8Array() });
  }
  return zipStore(files);
}
