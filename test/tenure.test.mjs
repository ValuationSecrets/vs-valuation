import test from "node:test";
import assert from "node:assert/strict";
import { leaseRelativity, leaseExtension, applyTenure } from "../worker.js";

test("relativity curve", () => {
  assert.equal(leaseRelativity(125), 1);
  assert.equal(leaseRelativity(80), 0.925);
  assert.ok(Math.abs(leaseRelativity(72) - 0.882) < 0.001);
  assert.ok(leaseRelativity(60) < leaseRelativity(70));
});
test("70-year flat worth 250k with a long lease", () => {
  const L = leaseExtension({ longValue: 250000, years: 70, groundRent: 0, flat: true });
  // freehold 252,525; reversion 252,525 x 1.05^-70 = 8,299; short lease 219,697; marriage value half of
  // (250,000 + 103) - (219,697 + 8,299) = 11,053 -> premium about 19,250
  assert.equal(L.parts.marriageValue, 11100);
  assert.ok(L.premium >= 19000 && L.premium <= 19500, String(L.premium));
  assert.equal(L.valueWithLease, 220000);
});
test("90 years: no marriage value, small premium", () => {
  const L = leaseExtension({ longValue: 250000, years: 90, groundRent: 250, flat: true });
  assert.equal(L.parts.marriageValue, 0);
  assert.ok(L.premium > 3000 && L.premium < 8000, String(L.premium));
});
test("applyTenure: end terrace and short lease", () => {
  const o = applyTenure({ saleValue: 200000, low: 180000, high: 220000, refinanceValue: 220000, resaleValue: 230000 }, { tenure: "freehold", endTerrace: true, type: "terraced_house" });
  assert.equal(o.saleValue, 206000); assert.equal(o.refinanceValue, 227000);
  const f = applyTenure({ saleValue: 250000, low: 230000, high: 270000, refinanceValue: 260000, resaleValue: 270000 }, { tenure: "leasehold", leaseYears: 70, type: "flat" });
  assert.equal(f.saleValue, 220000); assert.equal(f.refinanceValue, 260000);
  assert.ok(f.tenure.lease.premium > 0); assert.equal(f.tenure.notes.length, 2);
  assert.ok(!f.tenure.notes.join(" ").includes("—"));
});
