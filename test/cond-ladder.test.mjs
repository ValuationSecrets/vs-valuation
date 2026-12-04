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
test("low reasons are plain and capped at 3", () => {
  const r = avmLowReasons({ ok: true, confidence: "low", evidence: { disagreement: [{ check: "propertyData" }], spread: 0.5, effective: 2, gdvLimited: true, v2: {} } });
  assert.equal(r.reasons.length, 3);
  assert.ok(!r.reasons.join(" ").includes("PropertyData"));
  assert.deepEqual(avmLowReasons({ ok: true, confidence: "high", evidence: {} }).reasons, []);
});
