import test from "node:test";
import assert from "node:assert/strict";
import { avmLenderValue } from "../worker.js";
test("lender value: no risk rounds down only", () => {
  const r = avmLenderValue({ refinanceValue: 253400, refinanceConfidence: "high", avm: { evidence: { resaleMarket: { growth12m: 0.01 } } }, sales: [] });
  assert.equal(r.value, 250000); assert.equal(r.shade, 0);
});
test("lender value: falling market, low confidence, above street", () => {
  const r = avmLenderValue({ refinanceValue: 300000, refinanceConfidence: "low", avm: { evidence: { resaleMarket: { growth12m: -0.06, listings: 8, daysOnMarket: 150 } } }, sales: [{ sameStreet: true, price: 200000, date: new Date().toISOString().slice(0, 10) }] });
  assert.equal(r.shade, 0.06); assert.equal(r.value, 280000); assert.equal(r.reasons.length, 4);
});
import { avmAskingCap } from "../worker.js";
test("asking cap: value today not above asking", () => {
  const a = avmAskingCap({ ok: true, asIsValue: 260000, low: 240000, high: 280000, evidence: {} }, 250000);
  assert.equal(a.asIsValue, 250000); assert.ok(a.high <= 258000); assert.equal(a.evidence.asking.capped, true);
  const b = avmAskingCap({ ok: true, asIsValue: 240000, low: 220000, high: 260000, evidence: {} }, 250000);
  assert.equal(b.asIsValue, 240000);
});
