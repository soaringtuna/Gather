import { classFolderName, courseToCsv, stateFromCsv } from "./csv.js?v=25";
import { unzip, zipStore } from "./zip.js?v=1";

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
  return `${classFolderName(course)}.zip`;
}

export function courseZipBytes(course) {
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
  return { name: `${packed.folderName}.zip`, bytes: zipStore(files), folderName: packed.folderName };
}

function folderPrefix(csvPath) {
  const clean = csvPath.replaceAll("\\", "/");
  const slash = clean.lastIndexOf("/");
  return slash === -1 ? "" : clean.slice(0, slash + 1);
}

export async function coursesFromZip(buffer) {
  const files = await unzip(buffer);
  const classCsv = files.filter((file) => /(^|\/)class\.csv$/i.test(file.name));
  const csvFiles = classCsv.length ? classCsv : files.filter((file) => file.name.toLowerCase().endsWith(".csv"));
  const courses = [];
  const decoder = new TextDecoder();
  for (const csvFile of csvFiles) {
    const parsed = stateFromCsv(decoder.decode(csvFile.data));
    if (!parsed.courses?.length) continue;
    const prefix = folderPrefix(csvFile.name);
    const media = new Map();
    for (const file of files) {
      if (!file.name.startsWith(prefix)) continue;
      const relative = file.name.slice(prefix.length);
      const path = safeMediaPath(relative);
      if (path) media.set(path, file.data);
    }
    for (const course of parsed.courses) courses.push(inflateCourseMedia(course, media));
  }
  return courses;
}
