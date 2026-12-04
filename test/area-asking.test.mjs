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
