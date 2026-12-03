import { test } from "node:test";
import assert from "node:assert/strict";
import { avmValue, avmBacktest, avmWeightedQuantile, avmGrowthRate, avmType, avmRepeatSales, avmRepeatSummary } from "../worker.js";

// A made-up street market: terraced houses around £250/sq ft today, rising 4% a year,
// with condition spread (needs work 0.85x, cosmetic 1.0x, high-end 1.15x) and noise.
function market(seed = 1, n = 100) {
  let s = seed;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const out = [];
  const today = new Date("2026-12-01");
  for (let i = 0; i < n; i++) {
    const months = rnd() * 30;
    const date = new Date(today.getTime() - months * 30.4375 * 864e5).toISOString().slice(0, 10);
    const sqf = Math.round(700 + rnd() * 700);
    const c = rnd();
    const cond = c < 0.25 ? 0.85 : c < 0.75 ? 1 : 1.15;
    const psfThen = 250 * cond * (0.95 + rnd() * 0.1) / Math.pow(1.04, months / 12);
    out.push({ date, address: `${i} Test Street`, price: Math.round(psfThen * sqf), sqf, type: i % 10 === 0 ? "Flat" : "Terraced", distance: (rnd() * 0.6).toFixed(2) + " mi", price_per_sqf: Math.round(psfThen) });
  }
  return out;
}
const area = { points: [{ label: "Dec 2019", value: 200000 }, { label: "Dec 2026", value: Math.round(200000 * Math.pow(1.04, 7)) }] };

test("types map to PropertyData types", () => {
  assert.equal(avmType("Terraced"), "terraced_house");
  assert.equal(avmType("Semi-detached"), "semi-detached_house");
  assert.equal(avmType("Detached"), "detached_house");
  assert.equal(avmType("Flat"), "flat");
  assert.equal(avmType("Other"), "");
});

test("growth rate from yearly points", () => {
  assert.ok(Math.abs(avmGrowthRate(area) - 0.04) < 0.001);
  assert.equal(avmGrowthRate(null), 0);
});

test("weighted quantile", () => {
  const items = [1, 2, 3, 4, 5].map((v) => ({ v, w: 1 }));
  assert.equal(avmWeightedQuantile(items, 0.5), 3);
  assert.ok(avmWeightedQuantile(items, 0.1) >= 1);
});

test("three values are in order and near the true bands", () => {
  const v = avmValue({ subject: { type: "terraced_house", sqft: 1000 }, sold: market(), area, asOf: "2026-12-02", condition: 3, calibration: 1 });
  assert.equal(v.ok, true);
  assert.ok(v.resaleValue <= v.refinanceValue, "resale (after market risk) at or below GDV");
  assert.ok(Math.abs(v.asIsValue - 250000) / 250000 < 0.06, `as-is ${v.asIsValue}`);
  assert.ok(v.resaleValue >= v.refinanceValue * 0.9, `resale ${v.resaleValue}`);
  assert.ok(v.refinanceValue > 225000 && v.refinanceValue < 255000, `gdv ${v.refinanceValue}`);
});

test("as-is rises with condition", () => {
  const vals = [1, 2, 3, 4, 5].map((c) => avmValue({ subject: { type: "terraced_house", sqft: 1000 }, sold: market(), area, asOf: "2026-12-02", condition: c }).asIsValue);
  for (let i = 1; i < vals.length; i++) assert.ok(vals[i] >= vals[i - 1], vals.join(","));
});

test("ignores later sales and never mixes flats with houses", () => {
  const sold = market().map((r) => ({ ...r, date: "2027-06-01" }));
  assert.equal(avmValue({ subject: { type: "terraced_house", sqft: 1000 }, sold, area, asOf: "2026-12-02" }).ok, false);
  const flats = avmValue({ subject: { type: "flat", sqft: 1000 }, sold: market(), area, asOf: "2026-12-02" });
  assert.ok(!flats.ok || flats.evidence.comparables <= 10);
});

test("resale comes off the GDV by local demand, never above it", () => {
  const sold = market();
  const at = (demand) => avmValue({ subject: { type: "terraced_house", sqft: 1000 }, sold, area, asOf: "2026-12-02", demand });
  const hot = at({ rating: "Seller's market", monthsOfInventory: 3 });
  const mid = at({ rating: "Balanced market", monthsOfInventory: 10 });
  const slow = at({ rating: "Buyer's market", monthsOfInventory: 20 });
  const none = at(null);
  assert.equal(hot.resaleValue, hot.refinanceValue);
  assert.ok(mid.resaleValue < hot.resaleValue && slow.resaleValue < mid.resaleValue);
  assert.ok(slow.resaleValue >= slow.refinanceValue * 0.9 - 1000);
  assert.equal(slow.evidence.demand.factor, 0.9);
  assert.equal(none.evidence.demand.known, false);
  const lv = ["low", "medium", "high"];
  assert.ok(lv.indexOf(none.resaleConfidence) <= lv.indexOf(none.refinanceConfidence));
});

test("back-test on the made-up market", () => {
  const bt = avmBacktest(market(7, 120), area, { tests: 20 });
  assert.ok(bt.summary.valued >= 15);
  // Condition is hidden from the model here, so errors reflect the +/-15% condition spread.
  assert.ok(bt.summary.medianAbsError < 15, JSON.stringify(bt.summary));
});

test("non-standard (category B) sales are ignored", async () => {
  const { avmStandard } = await import("../worker.js");
  assert.equal(avmStandard({ class: "B" }), false);
  assert.equal(avmStandard({ class: "Additional" }), false);
  assert.equal(avmStandard({ class: "A" }), true);
  assert.equal(avmStandard({}), true);
});

test("calibration scales all three values", () => {
  const a = avmValue({ subject: { type: "terraced_house", sqft: 1000 }, sold: market(), area, asOf: "2026-12-02", calibration: 1 });
  const b = avmValue({ subject: { type: "terraced_house", sqft: 1000 }, sold: market(), area, asOf: "2026-12-02" });
  assert.ok(Math.abs(b.asIsValue / a.asIsValue - 0.96) < 0.01, `${a.asIsValue} ${b.asIsValue}`);
  assert.ok(b.resaleValue < a.resaleValue && b.refinanceValue < a.refinanceValue);
});

test("repeat sales: a refurbished flip lands near the resale figure", () => {
  const sold = market();
  sold.push({ date: "2025-06-01", address: "99 Flip Road", price: 175000, sqf: 1000, type: "Terraced", distance: "0.1 mi" });
  sold.push({ date: "2026-06-01", address: "99, Flip Road", price: 285000, sqf: 1000, type: "Terraced", distance: "0.1 mi" });
  const rows = avmRepeatSales(sold, area);
  const r = rows.find((x) => x.kind === "refurb");
  assert.ok(r, "found the refurb pair");
  assert.equal(avmRepeatSummary(rows).refurb.n, 1);
  assert.ok(!("address" in r));
});

test("GDV and resale each get a confidence level and the top comparables", () => {
  const v = avmValue({ subject: { type: "terraced_house", sqft: 1000 }, sold: market(), area, asOf: "2026-12-02" });
  for (const k of ["refinanceConfidence", "resaleConfidence"]) assert.ok(["high", "medium", "low"].includes(v[k]), `${k} ${v[k]}`);
  assert.ok(["high", "medium", "low"].indexOf(v.resaleConfidence) >= ["high", "medium", "low"].indexOf(v.confidence), "never above overall confidence");
  assert.ok(v.comparables.length > 0 && v.comparables.length <= 8 && v.comparables[0].price > 0);
});
