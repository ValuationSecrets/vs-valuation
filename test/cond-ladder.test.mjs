import test from "node:test";
import assert from "node:assert/strict";
import { avmValue, avmLowReasons } from "../worker.js";

function sold(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ type: "semi-detached_house", sqf: 750, price: 180000 + (i % 10) * 6000, date: "2026-0" + (1 + (i % 8)) + "-15", distance: 0.2, address: i + " Test Road" });
  return out;
}
test("condition 1 is capped at 75% of the average-condition value", () => {
  const base = { subject: { type: "semi-detached_house", sqft: 614 }, sold: sold(30), asOf: "2026-12-04", growthRate: 0 };
  const avg = avmValue({ ...base, condition: 3 });
  const poor = avmValue({ ...base, condition: 1 });
  const tired = avmValue({ ...base, condition: 2 });
  assert.ok(avg.ok && poor.ok && tired.ok);
  assert.ok(poor.asIsValue <= Math.round(avg.asIsValue * 0.75 / 1000) * 1000 + 1000, `${poor.asIsValue} vs ${avg.asIsValue}`);
  assert.ok(tired.asIsValue <= Math.round(avg.asIsValue * 0.88 / 1000) * 1000 + 1000);
  assert.equal(poor.refinanceValue, avg.refinanceValue);
});
test("reasons on every confidence level", () => {
  const comps = [1,2,3,4,5].map((i) => ({ date: "2026-0" + i + "-01", miles: 0.1 * i, sqft: 700 + i * 20 }));
  const r = avmLowReasons({ ok: true, confidence: "low", comparables: comps, evidence: { comparables: 22, disagreement: [{ check: "propertyData" }], spread: 0.5, effective: 2, condCapped: true, v2: { floorArea: { sqft: 614, adjusted: false } } } }, "2026-12-04");
  assert.ok(r.reasons.length <= 4 && r.reasons.length >= 3);
  assert.match(r.reasons[0], /^22 similar sales nearby, most within 0\.4 miles, 5 of the closest in the last 12 months; prices vary widely\.$/);
  assert.ok(r.reasons.some((x) => /smaller than all/.test(x)));
  assert.ok(!r.reasons.join(" ").includes("PropertyData"));
  const h = avmLowReasons({ ok: true, confidence: "high", comparables: comps, evidence: { comparables: 30, spread: 0.18, effective: 12, v2: {} } }, "2026-12-04");
  assert.equal(h.reasons.length, 1);
  assert.match(h.reasons[0], /agree closely/);
});

import { avmCheckFloorArea as _fa } from "../worker.js";
test("small-for-area check uses every home of the type, not only same-bedroom ones (263 Albert Road)", () => {
  const big = Array.from({ length: 6 }, (_, i) => ({ type: "terraced_house", sqf: 1250 + i * 20, bedrooms: 3 }));
  const small = Array.from({ length: 8 }, (_, i) => ({ type: "terraced_house", sqf: 700 + i * 20, bedrooms: 2 }));
  const r = _fa({ type: "terraced_house", sqft: 721, bedrooms: 3 }, [...big, ...small]);
  assert.equal(r.adjusted, false);
  assert.equal(_fa({ type: "terraced_house", sqft: 300, bedrooms: 3 }, [...big, ...small]).adjusted, true);
});
