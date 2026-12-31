import assert from "node:assert/strict";

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

if (!globalThis.navigator) {
  globalThis.navigator = { onLine: true, userAgent: "Node Test" };
} else {
  try {
    globalThis.navigator.onLine = true;
  } catch {
    /* jsdom-style navigator */
  }
}

const {
  activateLicence,
  canCreateClass,
  clearLicence,
  courseIsReadOnly,
  decodeLicenceKey,
  entitlementState,
  extraClassSlots,
  licenceBoundToDevice,
  licenceCheckDue,
  lockedClassCount,
  plusActive,
  refreshStoredLicence,
  resetLicenceCheckClock,
  saveLicence,
  storedLicence,
  GRACE_MS,
  LICENCE_CHECK_MIN_MS,
} = await import("../js/licence.js");

function fakeKey(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `GTHR1.${body}.sig`;
}

const DEVICE = "device-aaa-111";
const OTHER = "device-bbb-222";
const future = Math.floor(Date.now() / 1000) + 86400;
const recent = Math.floor((Date.now() - 2 * 24 * 3600 * 1000) / 1000);
const stale = Math.floor((Date.now() - GRACE_MS - 86400000) / 1000);

const plus = decodeLicenceKey(fakeKey({ v: 1, plan: "plus", exp: future, email: "a@b.ca", device: DEVICE }));
const grace = decodeLicenceKey(fakeKey({ v: 1, plan: "plus", exp: recent, email: "a@b.ca", device: DEVICE }));
const expired = decodeLicenceKey(fakeKey({ v: 1, plan: "plus", exp: stale, email: "a@b.ca", device: DEVICE }));
const unbound = decodeLicenceKey(fakeKey({ v: 1, plan: "plus", exp: future, email: "a@b.ca" }));

assert.equal(plusActive(null, Date.now(), DEVICE), false);
assert.equal(canCreateClass(0, null, Date.now(), DEVICE), true);
assert.equal(canCreateClass(1, null, Date.now(), DEVICE), false);
assert.equal(canCreateClass(3, null, Date.now(), DEVICE), false);
assert.equal(extraClassSlots(0, null, Date.now(), DEVICE), 1);
assert.equal(extraClassSlots(1, null, Date.now(), DEVICE), 0);
assert.equal(extraClassSlots(3, null, Date.now(), DEVICE), 0);

assert.equal(entitlementState(plus.payload), "plus");
assert.equal(licenceBoundToDevice(plus.payload, DEVICE), true);
assert.equal(licenceBoundToDevice(plus.payload, OTHER), false);
assert.equal(plusActive(plus, Date.now(), DEVICE), true);
assert.equal(plusActive(plus, Date.now(), OTHER), false);
assert.equal(plusActive(unbound, Date.now(), DEVICE), false);
assert.equal(canCreateClass(4, plus, Date.now(), DEVICE), true);
assert.equal(canCreateClass(1, plus, Date.now(), OTHER), false);

assert.equal(entitlementState(grace.payload), "grace");
assert.equal(plusActive(grace, Date.now(), DEVICE), true);
assert.equal(canCreateClass(2, grace, Date.now(), DEVICE), true);

assert.equal(entitlementState(expired.payload), "expired");
assert.equal(plusActive(expired, Date.now(), DEVICE), false);
assert.equal(canCreateClass(1, expired, Date.now(), DEVICE), false);
assert.equal(canCreateClass(3, expired, Date.now(), DEVICE), false);
assert.equal(canCreateClass(0, expired, Date.now(), DEVICE), true);

const courses = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
assert.equal(courseIsReadOnly("c1", courses, null, Date.now(), DEVICE), false);
assert.equal(courseIsReadOnly("c2", courses, null, Date.now(), DEVICE), true);
assert.equal(courseIsReadOnly("c3", courses, null, Date.now(), DEVICE), true);
assert.equal(courseIsReadOnly("c2", courses, plus, Date.now(), DEVICE), false);
assert.equal(courseIsReadOnly("c2", courses, plus, Date.now(), OTHER), true);
assert.equal(courseIsReadOnly("c2", courses, grace, Date.now(), DEVICE), false);
assert.equal(courseIsReadOnly("c2", courses, expired, Date.now(), DEVICE), true);
assert.equal(courseIsReadOnly("c1", [{ id: "c1" }], expired, Date.now(), DEVICE), false);
assert.equal(courseIsReadOnly("c2", [{ id: "c2" }], expired, Date.now(), DEVICE), false);

assert.equal(lockedClassCount([], null, Date.now(), DEVICE), 0);
assert.equal(lockedClassCount([{ id: "c1" }], null, Date.now(), DEVICE), 0);
assert.equal(lockedClassCount(courses, null, Date.now(), DEVICE), 2);
assert.equal(lockedClassCount(courses, plus, Date.now(), DEVICE), 0);
assert.equal(lockedClassCount(courses, plus, Date.now(), OTHER), 2);
assert.equal(lockedClassCount(courses, grace, Date.now(), DEVICE), 0);
assert.equal(lockedClassCount(courses, expired, Date.now(), DEVICE), 2);
assert.equal(lockedClassCount(4, null, Date.now(), DEVICE), 3);

assert.equal(licenceCheckDue(0), true);
assert.equal(licenceCheckDue(Date.now(), Date.now(), LICENCE_CHECK_MIN_MS), false);
assert.equal(licenceCheckDue(Date.now() - LICENCE_CHECK_MIN_MS - 1, Date.now(), LICENCE_CHECK_MIN_MS), true);

localStorage.setItem("gather-device-v1", JSON.stringify({ id: DEVICE, label: "Linux · Chrome" }));

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

function installFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    const body = options.body ? JSON.parse(options.body) : {};
    calls.push({ path, body });
    return handler(path, body, calls);
  };
  return calls;
}

const oldKey = fakeKey({ v: 1, plan: "plus", exp: future, email: "a@b.ca", device: DEVICE, subscription: "sub_old" });
const newKey = fakeKey({ v: 1, plan: "plus", exp: future + 100, email: "a@b.ca", device: DEVICE, subscription: "sub_new" });

saveLicence({ key: oldKey });
resetLicenceCheckClock();
let activateCalls = 0;
installFetch((path) => {
  if (path.includes("/api/licence/config")) return jsonResponse({ publicKey: "", checkout: true });
  if (path.includes("/api/licence/activate")) {
    activateCalls += 1;
    return jsonResponse({
      key: oldKey,
      plus: false,
      revoked: true,
      reason: "canceled",
      message: "This Gather Plus subscription has ended. You're on the Free plan. Extra classes stay readable and exportable, and are read-only until you subscribe again.",
    });
  }
  throw new Error(`unexpected ${path}`);
});
await refreshStoredLicence({ force: true });
assert.equal(storedLicence(), null);
assert.equal(plusActive(storedLicence(), Date.now(), DEVICE), false);
assert.equal(activateCalls, 1);

saveLicence({ key: oldKey });
resetLicenceCheckClock();
navigator.onLine = true;
installFetch((path) => {
  if (path.includes("/api/licence/config")) return jsonResponse({ publicKey: "", checkout: true });
  if (path.includes("/api/licence/activate")) throw new TypeError("Failed to fetch");
  throw new Error(`unexpected ${path}`);
});
const kept = await refreshStoredLicence({ force: true });
assert.equal(storedLicence()?.key, oldKey);
assert.equal(plusActive(storedLicence(), Date.now(), DEVICE), true);
assert.equal(kept?.key || storedLicence()?.key, oldKey);

saveLicence({ key: oldKey });
resetLicenceCheckClock();
installFetch((path, body) => {
  if (path.includes("/api/licence/config")) return jsonResponse({ publicKey: "", checkout: true });
  if (path.includes("/api/licence/activate")) {
    assert.equal(body.key, newKey);
    return jsonResponse({ key: newKey, plus: true, exp: future + 100, email: "a@b.ca", device: DEVICE, subscription: "sub_new" });
  }
  if (path.includes("/api/licence/deactivate")) {
    assert.equal(body.key, oldKey);
    return jsonResponse({ devices: [], removed: DEVICE });
  }
  throw new Error(`unexpected ${path}`);
});
const replaced = await activateLicence(newKey);
assert.equal(replaced.key, newKey);
assert.equal(storedLicence()?.key, newKey);
assert.equal(plusActive(storedLicence(), Date.now(), DEVICE), true);

saveLicence({ key: oldKey });
resetLicenceCheckClock();
let checks = 0;
installFetch((path) => {
  if (path.includes("/api/licence/config")) return jsonResponse({ publicKey: "", checkout: true });
  if (path.includes("/api/licence/activate")) {
    checks += 1;
    return jsonResponse({ key: oldKey, plus: true, exp: future, email: "a@b.ca", device: DEVICE });
  }
  throw new Error(`unexpected ${path}`);
});
await refreshStoredLicence({ force: true });
await refreshStoredLicence();
assert.equal(checks, 1);
assert.equal(storedLicence()?.key, oldKey);

clearLicence();
installFetch((path) => {
  if (path.includes("/api/licence/config")) return jsonResponse({ publicKey: "", checkout: true });
  if (path.includes("/api/licence/activate")) {
    return jsonResponse({
      error: "missing",
      message: "This licence key is from Stripe test mode or its subscription no longer exists. Subscribe again on this site, or use Find Licence with your checkout email.",
    }, 200);
  }
  throw new Error(`unexpected ${path}`);
});
saveLicence({ key: oldKey });
installFetch((path) => {
  if (path.includes("/api/licence/config")) return jsonResponse({ publicKey: "", checkout: true });
  if (path.includes("/api/licence/activate")) {
    return jsonResponse({
      key: oldKey,
      plus: false,
      revoked: true,
      reason: "missing",
      message: "This licence key is from Stripe test mode or its subscription no longer exists. Subscribe again on this site, or use Find Licence with your checkout email.",
    });
  }
  throw new Error(`unexpected ${path}`);
});
await refreshStoredLicence({ force: true });
assert.equal(storedLicence(), null);

console.log("licence client gating ok");
