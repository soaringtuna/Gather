import { DRIVE_ACCESS_SCOPE, DRIVE_FILE_SCOPE, IDENTITY_SCOPE, hasDriveAccess } from "./scopes.js?v=1";

if (typeof localStorage !== "undefined" && localStorage.getItem("gather-drive-mock") === "1") {
  const { createMockDrive } = await import("./mockdrive.js?v=1");
  let seed = {};
  try {
    seed = JSON.parse(localStorage.getItem("gather-drive-mock-state") || "{}");
  } catch {
    seed = {};
  }
  globalThis.__gatherDriveMock = globalThis.__gatherDriveMock || createMockDrive(seed);
}

const CLIENT_ID = "648436035100-aicrildqc4nhu4sopsb51j2mcsiueb2m.apps.googleusercontent.com";
const API_KEY = "AIzaSyDpSdju5nqiZhFg55rTYfR-eTBlP9ZaZ0o";
const APP_ID = "648436035100";
const IDENTITY = IDENTITY_SCOPE;
const FOLDER_SCOPE = DRIVE_ACCESS_SCOPE;
const RETURN_PAGE = "/google-return.html";
const PENDING_KEY = "class-record-google-pending";
const RETURN_KEY = "class-record-google-return";
const ACCESS_KEY = "class-record-google-access";
const ACCOUNT_KEY = "class-record-google-account";
const ERROR_KEY = "class-record-google-error";
const ID_KEY = "class-record-google-id";
const SILENT_KEY = "class-record-google-silent";
const QUIET_GOOGLE_ERRORS = new Set(["login_required", "interaction_required", "consent_required", "immediate_failed"]);
const SERVER_HEADERS = { "X-Requested-With": "gather" };
let refreshTimer = 0;
let restorePromise = null;
let serverMode = null;
let serverModePromise = null;

function serverAuthEnabled() {
  if (!serverModePromise) {
    serverModePromise = fetch("/api/google/config", { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : { enabled: false }))
      .catch(() => ({ enabled: false }))
      .then((config) => {
        serverMode = Boolean(config.enabled);
        return serverMode;
      });
  }
  return serverModePromise;
}

serverAuthEnabled();

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function serverToken() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch("/api/google/token", {
        method: "POST",
        headers: SERVER_HEADERS,
        credentials: "same-origin",
        cache: "no-store",
      });
      if (response.ok) {
        const body = await response.json();
        if (!body.access_token) return null;
        const saved = {
          token: body.access_token,
          scope: body.scope || IDENTITY,
          expires: Date.now() + (Number(body.expires_in) || 3600) * 1000,
        };
        writeAccess(saved);
        return saved;
      }
      if (response.status < 500) return null;
    } catch {
      /* offline or server restarting: try once more */
    }
    if (attempt === 0) await pause(1500);
  }
  return null;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing?.dataset.loaded === "1") {
      resolve();
      return;
    }
    const script = existing || document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = "1";
      resolve();
    };
    script.onerror = () => reject(new Error("Google Drive could not be loaded."));
    if (!existing) document.head.append(script);
  });
}

export function prepareGoogle() {
  return loadScript("https://apis.google.com/js/api.js").then(() => new Promise((resolve, reject) => {
    if (!window.gapi) {
      reject(new Error("Google Drive could not be loaded."));
      return;
    }
    if (window.google?.picker) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = () => {
      if (settled) return;
      settled = true;
      reject(new Error("Google Drive could not be loaded."));
    };
    window.gapi.load("picker", { callback: done, onerror: fail });
    setTimeout(fail, 12000);
  }));
}

async function redirectFor(scope, pending, prompt, incremental = true) {
  const server = await serverAuthEnabled();
  sessionStorage.setItem(PENDING_KEY, pending);
  sessionStorage.setItem(RETURN_KEY, `${location.pathname}${location.search}${location.hash}`);
  const url = server
    ? new URL("/api/google/start", location.origin)
    : new URL("https://accounts.google.com/o/oauth2/v2/auth");
  if (!server) {
    url.searchParams.set("client_id", CLIENT_ID);
    url.searchParams.set("redirect_uri", location.origin + RETURN_PAGE);
    url.searchParams.set("response_type", "token");
  }
  url.searchParams.set("scope", scope);
  if (server) url.searchParams.set("incremental", incremental ? "1" : "0");
  else url.searchParams.set("include_granted_scopes", incremental ? "true" : "false");
  const email = googleAccountEmail();
  if (email) url.searchParams.set("login_hint", email);
  if (prompt) url.searchParams.set("prompt", prompt);
  location.assign(url);
}

export function beginGoogleSignIn() {
  if (googleAccountEmail() && storedGoogleToken()?.token) return Promise.resolve(false);
  const prompt = googleAccountEmail() ? "" : "select_account";
  return redirectFor(IDENTITY, "email", prompt).then(() => true);
}

export function signOutGoogle() {
  const saved = readAccessRecord();
  clearTimeout(refreshTimer);
  fetch("/api/google/logout", { method: "POST", headers: SERVER_HEADERS, credentials: "same-origin", keepalive: true }).catch(() => {});
  localStorage.removeItem(ACCESS_KEY);
  sessionStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(ACCOUNT_KEY);
  sessionStorage.removeItem(ACCOUNT_KEY);
  window.dispatchEvent(new Event("google-access-ended"));
  if (!saved?.token) return;
  fetch("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `token=${encodeURIComponent(saved.token)}`,
  }).catch(() => {});
}

function readStored(key) {
  return localStorage.getItem(key) || sessionStorage.getItem(key) || "";
}

export function googleAccountEmail() {
  if (driveMock()) return readStored(ACCOUNT_KEY) || "teacher@example.ca";
  const email = readStored(ACCOUNT_KEY);
  if (email && localStorage.getItem(ACCOUNT_KEY) !== email) localStorage.setItem(ACCOUNT_KEY, email);
  return email;
}

export function rememberGoogleAccount(email) {
  const clean = String(email || "").trim();
  if (!clean) return;
  localStorage.setItem(ACCOUNT_KEY, clean);
  sessionStorage.setItem(ACCOUNT_KEY, clean);
}

function readAccessRecord() {
  try {
    const raw = readStored(ACCESS_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (!saved?.token) return null;
    if (localStorage.getItem(ACCESS_KEY) !== raw) localStorage.setItem(ACCESS_KEY, raw);
    return saved;
  } catch {
    return null;
  }
}

function writeAccess(saved) {
  const raw = JSON.stringify(saved);
  localStorage.setItem(ACCESS_KEY, raw);
  sessionStorage.setItem(ACCESS_KEY, raw);
  scheduleRefresh(saved);
  window.dispatchEvent(new Event("google-access-ready"));
}

function markAccessExpired() {
  const saved = readAccessRecord();
  clearTimeout(refreshTimer);
  if (saved) {
    saved.expires = 0;
    const raw = JSON.stringify(saved);
    localStorage.setItem(ACCESS_KEY, raw);
    sessionStorage.setItem(ACCESS_KEY, raw);
  }
  window.dispatchEvent(new Event("google-access-ended"));
}

function noteGoogleRefresh() {
  if (serverMode) return;
  window.dispatchEvent(new Event("google-signin-refresh"));
}

function scheduleRefresh(saved) {
  clearTimeout(refreshTimer);
  if (!saved?.expires) return;
  const delay = Math.max(5000, saved.expires - Date.now() - 60000);
  refreshTimer = setTimeout(() => {
    noteGoogleRefresh();
    const email = googleAccountEmail();
    const previous = readAccessRecord();
    const scope = refreshScope(previous?.scope);
    silentToken(scope, email).then((saved) => {
      if (!saved && scope !== IDENTITY) return silentToken(IDENTITY, email);
      return saved;
    });
  }, delay);
}

export function storedGoogleToken() {
  if (driveMock()) {
    return { token: "mock-drive-token", scope: FOLDER_SCOPE, expires: Date.now() + 3600 * 1000 };
  }
  const saved = readAccessRecord();
  if (!saved?.token || saved.expires < Date.now() + 15000) return null;
  scheduleRefresh(saved);
  return saved;
}

export async function confirmGoogleAccess() {
  if (driveMock()) return true;
  const saved = storedGoogleToken();
  if (!saved?.token) {
    if (readAccessRecord()?.token) markAccessExpired();
    return false;
  }
  const response = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${saved.token}` },
  });
  if (response.status === 401) {
    markAccessExpired();
    return false;
  }
  return response.ok;
}

function loadGsi() {
  return loadScript("https://accounts.google.com/gsi/client");
}

async function silentToken(scope, email) {
  if (await serverAuthEnabled()) {
    const saved = await serverToken();
    if (saved) return saved;
  }
  return browserSilentToken(scope, email);
}

function browserSilentToken(scope, email) {
  return loadGsi().then(() => new Promise((resolve) => {
    if (!window.google?.accounts?.oauth2) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope,
      include_granted_scopes: true,
      hint: email || undefined,
      callback: (response) => {
        if (!response || response.error || !response.access_token) {
          finish(null);
          return;
        }
        const saved = {
          token: response.access_token,
          scope: response.scope || scope,
          expires: Date.now() + (Number(response.expires_in) || 3600) * 1000,
        };
        writeAccess(saved);
        finish(saved);
      },
      error_callback: () => finish(null),
    });
    setTimeout(() => finish(null), 8000);
    try {
      client.requestAccessToken({ prompt: "none" });
    } catch {
      finish(null);
    }
  }));
}

let restoreWantRedirect = false;
let restoreForce = false;

function silentRedirectAllowed(force) {
  if (sessionStorage.getItem(PENDING_KEY)) return false;
  if (document.visibilityState === "hidden") return false;
  if (document.querySelector("dialog[open]")) return false;
  if (force) return true;
  const at = Number(sessionStorage.getItem(SILENT_KEY) || 0);
  return !at || Date.now() - at > 10 * 60 * 1000;
}

export function restoreGoogleSession({ redirect = false, force = false } = {}) {
  const current = storedGoogleToken();
  if (current) return Promise.resolve(current);
  if (redirect) restoreWantRedirect = true;
  if (force) restoreForce = true;
  if (restorePromise) return restorePromise;
  const previous = readAccessRecord();
  const email = googleAccountEmail();
  if (!previous && !email) {
    restoreWantRedirect = false;
    restoreForce = false;
    return Promise.resolve(null);
  }
  const scope = refreshScope(previous?.scope);
  restorePromise = silentToken(scope, email).then((saved) => {
    if (saved || scope === IDENTITY) return saved;
    return silentToken(IDENTITY, email);
  }).then((saved) => {
    const redirectNow = restoreWantRedirect;
    const forceNow = restoreForce;
    restoreWantRedirect = false;
    restoreForce = false;
    if (saved || !redirectNow || !email || !silentRedirectAllowed(forceNow)) return saved;
    sessionStorage.setItem(SILENT_KEY, String(Date.now()));
    redirectFor(scope, "silent", "none");
    return null;
  }).finally(() => {
    restorePromise = null;
  });
  return restorePromise;
}

function refreshWhenBack() {
  if (!serverMode || document.visibilityState === "hidden") return;
  const saved = readAccessRecord();
  if (saved?.token && saved.expires < Date.now() + 15000) restoreGoogleSession();
}

document.addEventListener("visibilitychange", refreshWhenBack);
window.addEventListener("online", refreshWhenBack);

function refreshScope(scope) {
  return canListDrive(scope) ? FOLDER_SCOPE : IDENTITY;
}

export function canListDrive(scope = "") {
  return hasDriveAccess(scope);
}

export function beginDriveFolder(pending = "folder") {
  const saved = storedGoogleToken();
  if (canListDrive(saved?.scope || "")) return Promise.resolve(false);
  return redirectFor(FOLDER_SCOPE, pending, "consent", true).then(() => true);
}

function driveMock() {
  return globalThis.__gatherDriveMock || null;
}

function emailFromIdToken(idToken) {
  try {
    const payload = idToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(payload));
    return json.email || "";
  } catch {
    return "";
  }
}

async function accountEmail(token, idToken) {
  const fromToken = emailFromIdToken(idToken);
  if (fromToken) return fromToken;
  const response = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return "";
  const info = await response.json();
  return info.email || "";
}

export async function takeGoogleResult() {
  const pending = sessionStorage.getItem(PENDING_KEY);
  const error = sessionStorage.getItem(ERROR_KEY);
  if (!pending && !error) return null;
  sessionStorage.removeItem(PENDING_KEY);
  sessionStorage.removeItem(ERROR_KEY);
  if (error) {
    if ((pending === "silent") && QUIET_GOOGLE_ERRORS.has(error)) return { pending: "silent" };
    const closed = error === "access_denied" || error === "popup_closed_by_user";
    return { pending: pending || "email", error: closed ? "Google sign-in was closed." : "Google did not allow the folder." };
  }
  const saved = storedGoogleToken();
  if (saved && pending === "silent") sessionStorage.removeItem(SILENT_KEY);
  const idToken = sessionStorage.getItem(ID_KEY) || "";
  sessionStorage.removeItem(ID_KEY);
  if (!saved) return { pending: pending || "email", error: "Google sign-in did not finish." };
  try {
    const email = await accountEmail(saved.token, idToken);
    return { pending, email, token: saved };
  } catch {
    return { pending, error: "The Google account email could not be read.", token: saved };
  }
}

async function driveFailure(response, fallback) {
  if (response.status === 401) markAccessExpired();
  return new Error(await driveMessage(response, fallback));
}

async function driveMessage(response, fallback = "The backup could not be saved.") {
  try {
    const body = await response.json();
    return String(body.error?.message || fallback).slice(0, 140);
  } catch {
    return fallback;
  }
}

const PICKER_KEY = "class-record-google-picker";
const ZIP_KEY = "class-record-google-zip-files";
const CLASS_MARK = { gather: "class-zip" };

function folderParent(parentId) {
  return String(parentId || "root").replace(/'/g, "");
}

function driveQueryName(name) {
  return String(name).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function knownZipFiles() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ZIP_KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && item.id).map((item) => ({
      id: String(item.id),
      name: String(item.name || ""),
      courseId: String(item.courseId || ""),
    }));
  } catch {
    return [];
  }
}

export function rememberZipFiles(files) {
  const byId = new Map(knownZipFiles().map((item) => [item.id, item]));
  for (const file of files || []) {
    if (!file?.id) continue;
    const id = String(file.id);
    const previous = byId.get(id);
    byId.set(id, {
      id,
      name: String(file.name || previous?.name || ""),
      courseId: String(file.courseId || file.appProperties?.courseId || previous?.courseId || ""),
    });
  }
  localStorage.setItem(ZIP_KEY, JSON.stringify([...byId.values()].slice(-200)));
}

export function rememberedZipForCourse(courseId) {
  return knownZipFiles().find((item) => item.courseId && item.courseId === String(courseId)) || null;
}

async function listDriveFiles(token, q) {
  const files = [];
  let pageToken = "";
  do {
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("q", q);
    url.searchParams.set("fields", "nextPageToken,files(id,name,mimeType,trashed,parents,appProperties,capabilities/canEdit)");
    url.searchParams.set("pageSize", "100");
    url.searchParams.set("spaces", "drive");
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("includeItemsFromAllDrives", "true");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw await driveFailure(response, "The class files could not be read.");
    const body = await response.json();
    files.push(...(body.files || []));
    pageToken = body.nextPageToken || "";
  } while (pageToken);
  return files;
}

export async function getDriveFile(token, fileId) {
  const mock = driveMock();
  if (mock) return mock.getFile(fileId);
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,trashed,parents,appProperties,capabilities/canEdit&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (response.status === 404 || response.status === 403) return null;
  if (!response.ok) throw await driveFailure(response, "The class files could not be read.");
  const file = await response.json();
  if (file.trashed) return null;
  return {
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    parents: file.parents || [],
    appProperties: file.appProperties || {},
    writable: file.capabilities?.canEdit !== false,
  };
}

export async function listChildFiles(token, folderId) {
  const mock = driveMock();
  if (mock) return mock.listChildren(folderId);
  const parent = folderParent(folderId);
  const files = await listDriveFiles(token, `'${parent}' in parents and trashed = false`);
  return files.filter((file) => file?.id && !file.trashed).map((file) => ({
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    parents: file.parents || [],
    appProperties: file.appProperties || {},
    writable: file.capabilities?.canEdit !== false,
  }));
}

export async function findGatherFolder(token) {
  const mock = driveMock();
  if (mock) return mock.findFolderByName("Gather");
  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("q", `name = '${driveQueryName("Gather")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`);
  url.searchParams.set("fields", "files(id,name)");
  url.searchParams.set("pageSize", "10");
  url.searchParams.set("spaces", "drive");
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw await driveFailure(response, "The Gather folder could not be checked.");
  const file = (await response.json()).files?.[0];
  return file?.id ? { id: file.id, name: file.name || "Gather" } : null;
}

export async function createGatherFolder(token) {
  const mock = driveMock();
  if (mock) {
    const folder = mock.createFolder("Gather", "root");
    return { id: folder.id, name: folder.name };
  }
  const response = await fetch("https://www.googleapis.com/drive/v3/files", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name: "Gather",
      mimeType: "application/vnd.google-apps.folder",
      parents: ["root"],
    }),
  });
  if (!response.ok) throw await driveFailure(response, "The Gather folder could not be created.");
  const file = await response.json();
  if (!file?.id) throw new Error("The Gather folder could not be created.");
  return { id: file.id, name: file.name || "Gather" };
}

export async function downloadDriveBytes(token, fileId) {
  const mock = driveMock();
  if (mock) return mock.downloadBytes(fileId);
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw await driveFailure(response, "The class files could not be read.");
  return new Uint8Array(await response.arrayBuffer());
}

export async function downloadDriveFile(token, fileId) {
  const mock = driveMock();
  if (mock) return mock.downloadText(fileId);
  const headers = { Authorization: `Bearer ${token}` };
  const media = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, { headers });
  if (media.ok) return media.text();
  const exported = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text/csv&supportsAllDrives=true`, { headers });
  if (exported.ok) return exported.text();
  if (!media.ok) throw await driveFailure(media, "The class files could not be read.");
  throw await driveFailure(exported, "The class files could not be read.");
}

export async function uploadDriveBytes(token, folderId, name, bytes, mimeType, { fileId = "", appProperties = CLASS_MARK } = {}) {
  const mock = driveMock();
  if (mock) {
    const saved = await mock.uploadBytes({ fileId, folderId, name, bytes, mimeType, appProperties });
    rememberZipFiles([{ ...saved, courseId: appProperties.courseId || "" }]);
    return saved;
  }
  const boundary = `gather-file-${Date.now()}`;
  const meta = fileId ? { name, appProperties } : { name, parents: [folderId], appProperties };
  const head = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`;
  const tail = `\r\n--${boundary}--`;
  const body = new Blob([head, bytes, tail]);
  const url = fileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=multipart&fields=id,name,parents,capabilities/canEdit&supportsAllDrives=true`
    : "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,parents,capabilities/canEdit&supportsAllDrives=true";
  const response = await fetch(url, {
    method: fileId ? "PATCH" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": `multipart/related; boundary=${boundary}`,
    },
    body,
  });
  if (!response.ok) throw await driveFailure(response, "The class file could not be saved.");
  const saved = await response.json();
  rememberZipFiles([{ id: saved.id, name: saved.name || name, courseId: appProperties.courseId || "" }]);
  return { id: saved.id, name: saved.name || name, parents: saved.parents || [], writable: saved.capabilities?.canEdit !== false };
}

export async function trashDriveFile(token, fileId) {
  const mock = driveMock();
  if (mock) return mock.trashFile(fileId);
  const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ trashed: true }),
  });
  if (!response.ok) throw await driveFailure(response, "The class zip could not be deleted from the sync folder.");
  return true;
}

export function pickDriveFolder(token) {
  const mock = driveMock();
  if (mock) return mock.pickFolder();
  return prepareGoogle().then(() => new Promise((resolve, reject) => {
    const pickerApi = window.google?.picker;
    if (!pickerApi) {
      reject(new Error("Google Drive could not be loaded."));
      return;
    }
    let settled = false;
    const finish = (folder) => {
      if (settled) return;
      settled = true;
      resolve(folder);
    };
    const view = new pickerApi.DocsView(pickerApi.ViewId.FOLDERS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(true)
      .setMimeTypes("application/vnd.google-apps.folder")
      .setMode(pickerApi.DocsViewMode.LIST);
    const width = Math.min(1051, Math.max(320, window.innerWidth - 24));
    const height = Math.min(650, Math.max(360, window.innerHeight - 24));
    const picker = new pickerApi.PickerBuilder()
      .setAppId(APP_ID)
      .setOAuthToken(token)
      .setDeveloperKey(API_KEY)
      .setTitle("Select a folder")
      .setSelectableMimeTypes("application/vnd.google-apps.folder")
      .setSize(width, height)
      .addView(view)
      .setCallback((data) => {
        if (data?.action === pickerApi.Action.PICKED) {
          const doc = data.docs?.[0];
          finish(doc?.id ? { id: doc.id, name: doc.name || "Folder" } : null);
          return;
        }
        if (data?.action === pickerApi.Action.CANCEL) finish(null);
        if (data?.action === pickerApi.Action.ERROR) {
          if (settled) return;
          settled = true;
          reject(new Error("The Google folder window could not be opened."));
        }
      })
      .build();
    picker.setVisible(true);
  }));
}

export function pickClassFiles(token, title = "Choose class zip files") {
  const mock = driveMock();
  if (mock) return mock.pickClassFiles();
  return prepareGoogle().then(() => new Promise((resolve, reject) => {
    const pickerApi = window.google?.picker;
    if (!pickerApi) {
      reject(new Error("Google Drive could not be loaded."));
      return;
    }
    let settled = false;
    const finish = (files) => {
      if (settled) return;
      settled = true;
      resolve(files);
    };
    const zipView = new pickerApi.DocsView()
      .setIncludeFolders(true)
      .setSelectFolderEnabled(false)
      .setMimeTypes("application/zip,application/x-zip-compressed,text/csv,text/comma-separated-values")
      .setMode(pickerApi.DocsViewMode.LIST);
    const width = Math.min(1051, Math.max(320, window.innerWidth - 24));
    const height = Math.min(650, Math.max(360, window.innerHeight - 24));
    const picker = new pickerApi.PickerBuilder()
      .enableFeature(pickerApi.Feature.MULTISELECT_ENABLED)
      .setAppId(APP_ID)
      .setOAuthToken(token)
      .setDeveloperKey(API_KEY)
      .setTitle(title)
      .setSize(width, height)
      .addView(zipView)
      .setCallback((data) => {
        if (data?.action === pickerApi.Action.PICKED) {
          const files = (data.docs || [])
            .filter((doc) => doc?.id)
            .map((doc) => ({
              id: doc.id,
              name: doc.name || "",
              mimeType: doc.mimeType || "",
              writable: true,
            }));
          finish(files);
          return;
        }
        if (data?.action === pickerApi.Action.CANCEL) finish([]);
        if (data?.action === pickerApi.Action.ERROR) {
          if (settled) return;
          settled = true;
          reject(new Error("The class files could not be read."));
        }
      })
      .build();
    picker.setVisible(true);
  }));
}

export function pickClassCsvFiles(token, folderId = "", title = "Choose class zip files") {
  return pickClassFiles(token, title);
}

export function takePickedFolder() {
  const raw = sessionStorage.getItem(PICKER_KEY);
  if (!raw) return null;
  sessionStorage.removeItem(PICKER_KEY);
  if (raw === "cancel" || raw === "no-token" || raw === "error") return { cancelled: true, reason: raw };
  try {
    const folder = JSON.parse(raw);
    if (!folder?.id) return { cancelled: true };
    return { folder };
  } catch {
    return { cancelled: true };
  }
}

export function createDriveAdapter(token) {
  return {
    getFile: (id) => getDriveFile(token, id),
    listChildren: (folderId) => listChildFiles(token, folderId),
    downloadBytes: (id) => downloadDriveBytes(token, id),
    downloadText: (id) => downloadDriveFile(token, id),
    uploadBytes: (options) => uploadDriveBytes(token, options.folderId, options.name, options.bytes, options.mimeType, options),
    trashFile: (id) => trashDriveFile(token, id),
    pickClassFiles: () => pickClassFiles(token),
    folderTreeIntact: async (id) => Boolean(await getDriveFile(token, id)),
  };
}

export { DRIVE_FILE_SCOPE };

