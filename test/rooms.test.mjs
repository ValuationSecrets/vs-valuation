import test from "node:test";
import assert from "node:assert/strict";
import * as W from "../worker.js";

test("avmRoomsApply adds room counts by sale address, null when unknown", () => {
  const rows = [{ address: "1, High Street, AB1 2CD", price: 1 }, { address: "2, High Street, AB1 2CD", price: 2 }];
  const { rows: out, withRooms } = W.avmRoomsApply(rows, { [W.avmSaleKey("1, High Street, AB1 2CD")]: 5 });
  assert.equal(out[0].rooms, 5);
  assert.equal(out[1].rooms, null);
  assert.equal(withRooms, 1);
});

test("roomsWeight is a tunable setting", () => {
  assert.equal(W.avmTuning({ AVM_RETUNE: "1", AVM_TUNE: '{"roomsWeight":0.6}' }).roomsWeight, 0.6);
  assert.equal(W.avmTuning({ AVM_RETUNE: "1" }).roomsWeight, undefined);
});

test("rooms matching pulls the value towards comparables with the same room count", () => {
  const sold = [];
  for (let i = 0; i < 12; i++) sold.push({ date: "2026-0" + (1 + (i % 8)) + "-15", address: `${i + 1}, Oak Road, AB1 2CD`, price: 200000, sqf: 900, type: "terraced_house", distance: "0.1 mi", rooms: 5 });
  for (let i = 0; i < 12; i++) sold.push({ date: "2026-0" + (1 + (i % 8)) + "-15", address: `${i + 40}, Oak Road, AB1 2CD`, price: 260000, sqf: 900, type: "terraced_house", distance: "0.1 mi", rooms: 7 });
  const base = { subject: { type: "terraced_house", sqft: 900, rooms: 5, address: "99, Oak Road, AB1 2CD" }, sold, asOf: "2026-11-01", growthRate: 0 };
  const off = W.avmValueV2(base), on = W.avmValueV2({ ...base, roomsWeight: 0.5 });
  assert.ok(off.ok && on.ok);
  assert.ok(on.value < off.value, `${on.value} < ${off.value}`);
  const none = W.avmValueV2({ ...base, subject: { ...base.subject, rooms: null }, roomsWeight: 0.5 });
  assert.equal(none.value, off.value);
});
