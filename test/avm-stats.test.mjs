import { test } from "node:test";
import assert from "node:assert/strict";
import { avmForwardStats } from "../worker.js";
test("forward stats only score completed homes", () => {
  const s = avmForwardStats([{ ours: 110, propertyData: 95, soldPrice: 100 }, { ours: 200, soldPrice: null }, { ours: 90, oursWithAsking: 98, soldPrice: 100 }]);
  assert.equal(s.tracked, 3); assert.equal(s.completedMatched, 2);
  assert.equal(s.ours.n, 2); assert.equal(s.ours.medianAbsError, 10);
  assert.equal(s.oursWithAsking.n, 1); assert.equal(s.hometrack.n, 0);
});
