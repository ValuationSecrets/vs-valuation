import test from "node:test";
import assert from "node:assert/strict";
import { avmConfidenceV2, avmApplyV2 } from "../worker.js";
test("retuned confidence levels", () => {
  assert.equal(avmConfidenceV2({ spread: 0.2, nEff: 40 }, "terraced_house"), "high");
  assert.equal(avmConfidenceV2({ spread: 0.2, nEff: 40 }, "detached_house"), "medium");
  assert.equal(avmConfidenceV2({ spread: 0.3, nEff: 40 }, "detached_house"), "low");
  assert.equal(avmConfidenceV2({ spread: 0.3, nEff: 40 }, "flat"), "medium");
  assert.equal(avmConfidenceV2({ spread: 0.2, nEff: 40, floorAdj: true }, "flat"), "low");
  assert.equal(avmConfidenceV2({ spread: 0.4, nEff: 40 }, "flat"), "low");
});
test("apply v2 sets the retuned label, drops a level when PropertyData disagrees, caps GDV and resale", () => {
  const a = { ok: true, asIsValue: 200000, low: 180000, high: 220000, refinanceValue: 210000, refinanceRange: [200000, 220000], resaleValue: 230000, resaleRange: [220000, 240000], confidence: "medium", refinanceConfidence: "medium", resaleConfidence: "low", evidence: { effective: 40, spread: 0.2, refiOwn: "high", resaleOwn: "medium", crossCheckDiff: 0.05 } };
  const w = { ok: true, value: 200000, parts: { floorArea: {} } };
  const o = avmApplyV2(a, 200000, w, "terraced_house");
  assert.equal(o.confidence, "high");
  assert.equal(o.refinanceConfidence, "high");
  assert.equal(o.resaleConfidence, "medium");
  const o2 = avmApplyV2({ ...a, evidence: { ...a.evidence, crossCheckDiff: 0.2 } }, 200000, w, "terraced_house");
  assert.equal(o2.confidence, "medium");
  assert.equal(o2.refinanceConfidence, "medium");
});
