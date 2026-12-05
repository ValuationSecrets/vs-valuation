import test from "node:test";
import assert from "node:assert/strict";
const { avmApplyV2 } = await import("../worker.js");
test("Low confidence says why (price spread with the £/sq ft range)", () => {
  const comps = [{ address: "2, Daubeney Gate, MK5 6EH", date: "2026-01-16", price: 770000, sqft: 2207, psf: 349 }, { address: "3, Willets Rise, MK5 6JW", date: "2025-10-01", price: 1170000, sqft: 2131, psf: 549 }, { address: "13, Willets Rise, MK5 6JW", date: "2026-08-01", price: 1160000, sqft: 2960, psf: 392 }];
  const a = { ok: true, asIsValue: 900000, low: 800000, high: 1000000, refinanceValue: 950000, refinanceRange: [900000, 1000000], resaleValue: 980000, resaleRange: [900000, 1050000], confidence: "medium", comparables: comps, reasons: ["35 similar sales nearby, most within 0.4 miles; prices broadly agree."], evidence: { spread: 0.3, effective: 20, comparables: 35 } };
  const w = { ok: true, value: 900000, parts: { floorArea: { sqft: 2200 }, topComps: comps, streetList: [] } };
  const r = avmApplyV2(a, 900000, w, "detached_house", { streetConf: true });
  assert.equal(r.confidence, "low");
  assert.doesNotMatch(r.reasons[0], /broadly agree/);
  assert.match(r.reasons[1], /why confidence is Low.*£349 to £549 per sq ft/);
});
