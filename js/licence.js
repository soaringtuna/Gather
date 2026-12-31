const KEY = "gather-licence-v1";
const CONFIG_KEY = "gather-licence-config-v1";
const DEVICE_KEY = "gather-device-v1";
const CHECK_KEY = "gather-licence-check-v1";
export const FREE_CLASS_LIMIT = 1;
export const DEVICE_LIMIT = 5;
export const GRACE_MS = 30 * 24 * 3600 * 1000;
export const LICENCE_CHECK_MIN_MS = 60 * 1000;
export const LICENCE_CHECK_INTERVAL_MS = 20 * 60 * 1000;
const KEY_PREFIX = "GTHR1";
const DEFINITIVE_ERRORS = new Set(["device_limit", "revoked", "canceled", "cancelled", "unpaid", "past_due", "missing", "test_mode", "inactive", "invalid", "incomplete"]);

let licenceEpoch = 0;
let refreshInFlight = null;

function headers() {
  return { "Content-Type": "application/json", "X-Requested-With": "gather" };
}

function b64urlToBytes(text) {
  const padded = String(text || "").replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (String(text || "").length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function decodeLicenceKey(key) {
  const text = String(key || "").trim().replace(/\s+/g, "");
  const parts = text.split(".");
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX) return null;
  try {
    const json = new TextDecoder().decode(b64urlToBytes(parts[1]));
    const payload = JSON.parse(json);
    if (!payload || payload.v !== 1 || payload.plan !== "plus" || !Number.isFinite(Number(payload.exp))) return null;
    return { key: text, payload, body: parts[1], signature: parts[2] };
  } catch {
    return null;
  }
}

export function entitlementState(payload, now = Date.now()) {
  const exp = Number(payload?.exp) * 1000;
  if (!Number.isFinite(exp) || exp <= 0) return "expired";
  if (now <= exp) return "plus";
  if (now <= exp + GRACE_MS) return "grace";
  return "expired";
}

export function deviceLabelFromAgent(agent = globalThis.navigator?.userAgent || "") {
  const ua = String(agent || "");
  const os = /iPad/.test(ua) ? "iPad"
    : /iPhone/.test(ua) ? "iPhone"
    : /Android/.test(ua) ? "Android"
    : /Mac OS X|Macintosh/.test(ua) ? "Mac"
    : /Windows/.test(ua) ? "Windows"
    : /Linux/.test(ua) ? "Linux"
    : "Device";
  const browser = /Edg\//.test(ua) ? "Edge"
    : /Chrome\//.test(ua) && !/Edg\//.test(ua) ? "Chrome"
    : /Firefox\//.test(ua) ? "Firefox"
    : /Safari\//.test(ua) && !/Chrome\//.test(ua) ? "Safari"
    : "Browser";
  return `${os} · ${browser}`;
}

function randomDeviceId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export function ensureDevice() {
  try {
    const raw = JSON.parse(localStorage.getItem(DEVICE_KEY) || "null");
    if (raw?.id && /^[A-Za-z0-9_-]{8,64}$/.test(raw.id)) {
      const label = String(raw.label || deviceLabelFromAgent()).slice(0, 40);
      const device = { id: raw.id, label };
      localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
      return device;
    }
  } catch {
    /* create a new device record */
  }
  const device = { id: randomDeviceId(), label: deviceLabelFromAgent() };
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
  } catch {
    /* private mode */
  }
  return device;
}

export function localDeviceId() {
  return ensureDevice().id;
}

export function licenceBoundToDevice(payload, deviceId = localDeviceId()) {
  return Boolean(payload?.device) && payload.device === deviceId;
}

export function plusActive(record = storedLicence(), now = Date.now(), deviceId = localDeviceId()) {
  if (!record?.payload) return false;
  if (!licenceBoundToDevice(record.payload, deviceId)) return false;
  return ["plus", "grace"].includes(entitlementState(record.payload, now));
}

export function canCreateClass(classCount, record = storedLicence(), now = Date.now(), deviceId = localDeviceId()) {
  if (plusActive(record, now, deviceId)) return true;
  return Number(classCount) < FREE_CLASS_LIMIT;
}

export function extraClassSlots(classCount, record = storedLicence(), now = Date.now(), deviceId = localDeviceId()) {
  if (plusActive(record, now, deviceId)) return Infinity;
  return Math.max(0, FREE_CLASS_LIMIT - Number(classCount || 0));
}

export function courseIsReadOnly(courseId, courses, record = storedLicence(), now = Date.now(), deviceId = localDeviceId()) {
  if (!courseId || plusActive(record, now, deviceId)) return false;
  const list = Array.isArray(courses) ? courses : [];
  if (list.length <= FREE_CLASS_LIMIT) return false;
  return list[0]?.id !== courseId;
}

export function lockedClassCount(courses, record = storedLicence(), now = Date.now(), deviceId = localDeviceId()) {
  if (plusActive(record, now, deviceId)) return 0;
  const count = Array.isArray(courses) ? courses.length : Number(courses) || 0;
  return Math.max(0, count - FREE_CLASS_LIMIT);
}

export function storedLicence() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || "null");
    if (!raw?.key) return null;
    const decoded = decodeLicenceKey(raw.key);
    if (!decoded) return null;
    return { ...decoded, savedAt: raw.savedAt || 0, publicKey: raw.publicKey || "" };
  } catch {
    return null;
  }
}

export function saveLicence(result) {
  const decoded = decodeLicenceKey(result?.key);
  if (!decoded) return null;
  const record = {
    key: decoded.key,
    savedAt: Date.now(),
    publicKey: result.publicKey || storedConfig()?.publicKey || "",
  };
  localStorage.setItem(KEY, JSON.stringify(record));
  licenceEpoch += 1;
  return storedLicence();
}

export function clearLicence() {
  localStorage.removeItem(KEY);
  licenceEpoch += 1;
}

export function licenceCheckDue(lastAt, now = Date.now(), minMs = LICENCE_CHECK_MIN_MS) {
  const previous = Number(lastAt) || 0;
  return !previous || now - previous >= minMs;
}

function lastLicenceCheckAt() {
  try {
    return Number(JSON.parse(localStorage.getItem(CHECK_KEY) || "null")?.at) || 0;
  } catch {
    return 0;
  }
}

function markLicenceChecked(now = Date.now()) {
  try {
    localStorage.setItem(CHECK_KEY, JSON.stringify({ at: now }));
  } catch {
    /* private mode */
  }
}

export function resetLicenceCheckClock() {
  try {
    localStorage.removeItem(CHECK_KEY);
  } catch {
    /* private mode */
  }
}

export function storedConfig() {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY) || "null");
  } catch {
    return null;
  }
}

function saveConfig(config) {
  if (!config) return;
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function fail(payload, fallback) {
  const error = new Error(payload?.message || fallback);
  error.code = payload?.error || "";
  error.devices = payload?.devices || [];
  error.deviceLimit = payload?.deviceLimit || DEVICE_LIMIT;
  throw error;
}

function deviceFields() {
  const device = ensureDevice();
  return { deviceId: device.id, deviceLabel: device.label };
}

export async function fetchLicenceConfig() {
  try {
    const response = await fetch("/api/licence/config", { cache: "no-store" });
    const payload = await readJson(response);
    if (response.ok) {
      saveConfig(payload);
      return payload;
    }
  } catch {
    /* offline PWA */
  }
  return storedConfig() || { checkout: false, portal: false, signing: false, publicKey: "", graceDays: 30, freeClasses: 1 };
}

async function verifyWithPublicKey(decoded, publicKeyB64) {
  if (!decoded || !publicKeyB64 || !globalThis.crypto?.subtle) return false;
  try {
    const key = await crypto.subtle.importKey("raw", b64urlToBytes(publicKeyB64), { name: "Ed25519" }, false, ["verify"]);
    const signed = b64urlToBytes(decoded.body);
    return crypto.subtle.verify({ name: "Ed25519" }, key, b64urlToBytes(decoded.signature), signed);
  } catch {
    return false;
  }
}

export async function verifyLicenceKey(key, publicKeyB64 = storedConfig()?.publicKey || storedLicence()?.publicKey || "") {
  const decoded = decodeLicenceKey(key);
  if (!decoded) return null;
  if (publicKeyB64) {
    const ok = await verifyWithPublicKey(decoded, publicKeyB64);
    if (!ok) return null;
  }
  return decoded;
}

async function releasePreviousLicence(previous, nextKey) {
  if (!previous?.key || previous.key === nextKey) return;
  try {
    await fetch("/api/licence/deactivate", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ key: previous.key, deviceId: localDeviceId() }),
    });
  } catch {
    /* the old subscription may already be cancelled or unreachable */
  }
}

export async function activateLicence(key, options = {}) {
  const config = await fetchLicenceConfig();
  const trimmed = String(key || "").trim().replace(/\s+/g, "");
  const previous = storedLicence();
  const checking = Boolean(options.check);
  try {
    const response = await fetch("/api/licence/activate", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ key: trimmed, check: checking, ...deviceFields() }),
    });
    const payload = await readJson(response);
    if (!response.ok) fail(payload, "That licence key could not be activated.");
    if (payload.revoked) {
      if (checking || !previous?.key || previous.key === trimmed) clearLicence();
      if (!checking) fail(payload, payload.message || "This Gather Plus subscription has ended. You're on the Free plan. Extra classes stay readable and exportable, and are read-only until you subscribe again.");
      return payload;
    }
    if (!checking && previous?.key && previous.key !== trimmed) {
      await releasePreviousLicence(previous, trimmed);
    }
    saveLicence({ ...payload, publicKey: config.publicKey });
    markLicenceChecked();
    return payload;
  } catch (error) {
    if (DEFINITIVE_ERRORS.has(error.code)) throw error;
    const decoded = await verifyLicenceKey(trimmed, config.publicKey);
    if (decoded && licenceBoundToDevice(decoded.payload) && (!navigator.onLine || error.code === "unconfigured" || error.name === "TypeError")) {
      if (!checking || !previous?.key || previous.key === trimmed || previous.key === decoded.key) {
        saveLicence({ key: decoded.key, publicKey: config.publicKey });
      }
      return {
        key: decoded.key,
        email: decoded.payload.email || "",
        exp: decoded.payload.exp,
        state: entitlementState(decoded.payload),
        plus: plusActive({ payload: decoded.payload }),
        offline: true,
      };
    }
    throw error;
  }
}

export async function startCheckout() {
  const response = await fetch("/api/licence/checkout", { method: "POST", headers: headers(), body: "{}" });
  const payload = await readJson(response);
  if (!response.ok) fail(payload, "Gather Plus checkout is not available yet.");
  return payload;
}

export async function completeCheckout(sessionId) {
  const config = await fetchLicenceConfig();
  const response = await fetch("/api/licence/session", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ session_id: sessionId, ...deviceFields() }),
  });
  const payload = await readJson(response);
  if (!response.ok) fail(payload, "Gather Plus could not be activated from checkout.");
  const previous = storedLicence();
  if (previous?.key && previous.key !== payload.key) await releasePreviousLicence(previous, payload.key);
  saveLicence({ ...payload, publicKey: config.publicKey });
  markLicenceChecked();
  return payload;
}

export async function openBillingPortal() {
  const record = storedLicence();
  if (!record?.key) fail({ message: "Enter a licence key first." }, "Enter a licence key first.");
  const response = await fetch("/api/licence/portal", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ key: record.key }),
  });
  const payload = await readJson(response);
  if (!response.ok) fail(payload, "The subscription page could not be opened.");
  return payload;
}

export async function recoverLicence(email) {
  const config = await fetchLicenceConfig();
  const response = await fetch("/api/licence/recover", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ email, ...deviceFields() }),
  });
  const payload = await readJson(response);
  if (!response.ok) fail(payload, "No Gather Plus licence was found for that email.");
  const previous = storedLicence();
  if (previous?.key && previous.key !== payload.key) await releasePreviousLicence(previous, payload.key);
  saveLicence({ ...payload, publicKey: config.publicKey });
  markLicenceChecked();
  return payload;
}

export async function listLicenceDevices(email = "") {
  const record = storedLicence();
  const response = await fetch("/api/licence/devices", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ key: record?.key || "", email }),
  });
  const payload = await readJson(response);
  if (!response.ok) fail(payload, "The device list could not be loaded.");
  return payload;
}

export async function deactivateLicenceDevice(deviceId, email = "") {
  const record = storedLicence();
  const response = await fetch("/api/licence/deactivate", {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ key: record?.key || "", email, deviceId }),
  });
  const payload = await readJson(response);
  if (!response.ok) {
    if (payload?.error === "unconfigured" && deviceId === localDeviceId()) {
      clearLicence();
      return { devices: [], deviceLimit: DEVICE_LIMIT, removed: deviceId };
    }
    fail(payload, "That device could not be deactivated.");
  }
  if (deviceId === localDeviceId()) clearLicence();
  return payload;
}

export async function refreshStoredLicence(options = {}) {
  const record = storedLicence();
  if (!record?.key || !navigator.onLine) return record;
  const force = Boolean(options.force);
  if (!force && !licenceCheckDue(lastLicenceCheckAt())) return record;
  if (refreshInFlight) return refreshInFlight;
  const epoch = licenceEpoch;
  const key = record.key;
  refreshInFlight = (async () => {
    try {
      const payload = await activateLicence(key, { check: true });
      if (payload?.revoked) {
        if (!storedLicence() || storedLicence()?.key === key) clearLicence();
        return payload;
      }
      if (licenceEpoch !== epoch && storedLicence()?.key !== payload?.key) return storedLicence();
      return storedLicence() || payload;
    } catch (error) {
      if (licenceEpoch !== epoch) return storedLicence();
      if (DEFINITIVE_ERRORS.has(error.code) && error.code !== "device_limit") {
        if (!storedLicence() || storedLicence()?.key === key) clearLicence();
        return storedLicence();
      }
      return storedLicence() || record;
    } finally {
      markLicenceChecked();
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export function formatLicenceDate(exp) {
  const date = new Date(Number(exp) * 1000);
  if (Number.isNaN(date.getTime())) return "";
  const locale = localStorage.getItem("class-record-language") === "fr" ? "fr-CA" : "en-CA";
  return date.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" });
}
