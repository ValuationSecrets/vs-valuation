import test from "node:test";
import assert from "node:assert/strict";
import { avmAreaAsking } from "../worker.js";
const rows = [
  { type: "terraced_house", sqf: 1000, price_per_sqf: 300 },
  { type: "terraced_house", sqf: 900, price_per_sqf: 280 },
  { type: "terraced_house", sqf: 1100, price_per_sqf: 320 },
  { type: "terraced_house", sqf: 950, price_per_sqf: 260 },
  { type: "terraced_house", sqf: 2000, price_per_sqf: 500 },
  { type: "flat", sqf: 1000, price_per_sqf: 900 },
];
test("area asking uses like-for-like listings only", () => {
  const a = avmAreaAsking(rows, { type: "terraced_house", sqft: 1000 }, { ratio: 1 });
  assert.equal(a.n, 4);
  assert.equal(a.ppsf, 290);
});
test("area asking can leave out the home itself and needs 4 listings", () => {
  assert.equal(avmAreaAsking(rows, { type: "terraced_house", sqft: 1000 }, { exclude: true }), null);
  assert.equal(avmAreaAsking(rows, { type: "flat", sqft: 1000 }), null);
});
import { avmAreaAskingBlend } from "../worker.js";
const a = { ok: true, asIsValue: 200000, low: 190000, high: 210000, refinanceValue: 220000, refinanceRange: [210000, 230000], resaleValue: 230000, resaleRange: [220000, 240000], confidence: "medium", evidence: {} };
test("area asking blend moves 35% of the way and scales every figure", () => {
  const b = avmAreaAskingBlend(a, { value: 240000, n: 6 });
  assert.equal(b.asIsValue, 214000);
  assert.equal(b.refinanceValue, 235000);
  assert.equal(b.confidence, "medium");
  assert.equal(b.evidence.areaAsking.used, true);
});
test("area asking far from our figure is not used", () => {
  const b = avmAreaAskingBlend(a, { value: 300000, n: 6 });
  assert.equal(b.asIsValue, 200000);
  assert.equal(b.evidence.areaAsking.used, false);
  assert.equal(avmAreaAskingBlend(a, null), a);
});
