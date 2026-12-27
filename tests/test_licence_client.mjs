import assert from "node:assert/strict";
import {
  canCreateClass,
  courseIsReadOnly,
  decodeLicenceKey,
  entitlementState,
  extraClassSlots,
  plusActive,
  GRACE_MS,
} from "../js/licence.js";

function fakeKey(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `GTHR1.${body}.sig`;
}

const future = Math.floor(Date.now() / 1000) + 86400;
const recent = Math.floor((Date.now() - 2 * 24 * 3600 * 1000) / 1000);
const stale = Math.floor((Date.now() - GRACE_MS - 86400000) / 1000);

const plus = decodeLicenceKey(fakeKey({ v: 1, plan: "plus", exp: future, email: "a@b.ca" }));
const grace = decodeLicenceKey(fakeKey({ v: 1, plan: "plus", exp: recent, email: "a@b.ca" }));
const expired = decodeLicenceKey(fakeKey({ v: 1, plan: "plus", exp: stale, email: "a@b.ca" }));

assert.equal(plusActive(null), false);
assert.equal(canCreateClass(0, null), true);
assert.equal(canCreateClass(1, null), false);
assert.equal(canCreateClass(3, null), false);
assert.equal(extraClassSlots(0, null), 1);
assert.equal(extraClassSlots(1, null), 0);
assert.equal(extraClassSlots(3, null), 0);

assert.equal(entitlementState(plus.payload), "plus");
assert.equal(plusActive(plus), true);
assert.equal(canCreateClass(4, plus), true);

assert.equal(entitlementState(grace.payload), "grace");
assert.equal(plusActive(grace), true);
assert.equal(canCreateClass(2, grace), true);

assert.equal(entitlementState(expired.payload), "expired");
assert.equal(plusActive(expired), false);
assert.equal(canCreateClass(1, expired), false);
assert.equal(canCreateClass(3, expired), false);
assert.equal(canCreateClass(0, expired), true);

const courses = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
assert.equal(courseIsReadOnly("c1", courses, null), false);
assert.equal(courseIsReadOnly("c2", courses, null), true);
assert.equal(courseIsReadOnly("c3", courses, null), true);
assert.equal(courseIsReadOnly("c2", courses, plus), false);
assert.equal(courseIsReadOnly("c2", courses, grace), false);
assert.equal(courseIsReadOnly("c2", courses, expired), true);
assert.equal(courseIsReadOnly("c1", [{ id: "c1" }], expired), false);
assert.equal(courseIsReadOnly("c2", [{ id: "c2" }], expired), false);

console.log("licence client gating ok");
