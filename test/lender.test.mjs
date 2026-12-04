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
import { avmAskingBlend } from "../worker.js";
test("asking blend can touch value today only", () => {
  const a = { ok: true, asIsValue: 200000, low: 190000, high: 210000, refinanceValue: 220000, refinanceRange: [210000, 230000], resaleValue: 240000, resaleRange: [230000, 250000], confidence: "medium", refinanceConfidence: "medium", resaleConfidence: "low", evidence: {} };
  const r = avmAskingBlend(a, 240000, { all: false });
  assert.ok(r.asIsValue > 200000); assert.equal(r.refinanceValue, 220000); assert.equal(r.resaleValue, 240000);
});

test("AVM_COND1_SHARE changes the needs-work share of the average value", async () => {
  const W = await import("../worker.js");
  const sold = Array.from({ length: 40 }, (_, i) => ({ date: `2026-${String(1 + (i % 10)).padStart(2, "0")}-10`, address: `${i} B Road, AB1 2CD`, price: 150000 + (i % 9) * 6000, sqf: 800, type: "Terraced" }));
  const base = { subject: { type: "terraced_house", sqft: 800 }, sold, asOf: "2026-11-30", growthRate: 0 };
  const mid = W.avmValue({ ...base, condition: 3 }).asIsValue;
  const a = W.avmValue({ ...base, condition: 1 }).asIsValue, b = W.avmValue({ ...base, condition: 1, condLadder: { 1: 0.8, 2: 0.88 } }).asIsValue;
  assert.ok(b > a && Math.abs(b / mid - 0.8) < 0.03, `${a} ${b} ${mid}`);
});
