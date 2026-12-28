import assert from "node:assert/strict";

if (!globalThis.localStorage) {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

const {
  canCreateClass,
  courseIsReadOnly,
  decodeLicenceKey,
  entitlementState,
  extraClassSlots,
  licenceBoundToDevice,
  lockedClassCount,
  plusActive,
  GRACE_MS,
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

console.log("licence client gating ok");
