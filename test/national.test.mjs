import { test } from "node:test";
import assert from "node:assert/strict";
import { avmNatFit, avmNatPredict, avmNatCrossValidate, avmLastSaleFromRows, avmForwardMerge, avmRegionOf, avmNatFeatures, AVM_NAT_FEATURES } from "../worker.js";

test("national fit learns a size pattern and the leave-areas-out test shows the gain", () => {
  const rows = [];
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let a = 0; a < 20; a++) for (let i = 0; i < 40; i++) {
    const x = AVM_NAT_FEATURES.map(() => 0);
    x[3] = rnd() - 0.5; // lsize
    const y = 0.2 * x[3] + 0.03 + (rnd() - 0.5) * 0.04;
    rows.push({ pc: "AA" + a + " 1AA", region: a < 10 ? "AA" : "BB", x, y });
  }
  const m = avmNatFit(rows);
  assert.ok(Math.abs(m.coef[3] - 0.2) < 0.03, String(m.coef[3]));
  assert.ok(Math.abs(avmNatPredict(m, rows[0].x, "AA") - rows[0].y) < 0.05);
  const cv = avmNatCrossValidate(rows);
  assert.ok(cv.after.medianAbsError < cv.before.medianAbsError, JSON.stringify(cv));
});

test("prediction is capped", () => {
  const m = { intercept: 0.5, coef: AVM_NAT_FEATURES.map(() => 0), region: {}, cap: 0.12 };
  assert.equal(avmNatPredict(m, AVM_NAT_FEATURES.map(() => 0), "LS"), 0.12);
  assert.equal(avmNatPredict(null, [], "LS"), 0);
});

test("last sale from own rows, at least a month earlier", () => {
  const rows = [
    { address: "12, Ash Road, LS6 3AA", price: 150000, date: "2021-05-01" },
    { address: "12, Ash Road, LS6 3AA", price: 190000, date: "2024-03-01" },
    { address: "14, Ash Road, LS6 3AA", price: 170000, date: "2023-03-01" },
  ];
  assert.deepEqual(avmLastSaleFromRows(rows, "12, Ash Road, LS6 3AA", "2024-03-10"), { price: 150000, date: "2021-05-01" });
  assert.equal(avmLastSaleFromRows(rows, "16, Ash Road, LS6 3AA", "2024-03-10"), null);
});

test("forward test keeps only new sold STC listings", () => {
  const raw = [
    { address: "Chapel Street, LS6 3HZ", price: 275000, sstc: 1, url: "https://x/outbound/rightmove/1", type: "terraced_house", sqf: 850 },
    { address: "Granby View, LS6 3AT", price: 250000, sstc: 0, url: "https://x/outbound/zoopla/2" },
  ];
  const a = avmForwardMerge(null, raw, "2026-12-04");
  assert.equal(a.list.length, 1);
  assert.equal(a.list[0].id, "rightmove:1");
  assert.equal(avmForwardMerge(a, raw, "2026-12-05"), null);
});

test("region and features", () => {
  assert.equal(avmRegionOf("LS6 3HN"), "LS");
  assert.equal(avmRegionOf("W1A 1AA"), "W");
  const sold = [{ date: "2025-01-01", price: 200000, sqf: 1000, type: "Terraced" }, { date: "2025-02-01", price: 300000, sqf: 1000, type: "Terraced" }];
  const x = avmNatFeatures({ subject: { type: "terraced_house", sqft: 2000 }, parts: { psfValue: 500000, priceValue: 400000, comparables: 10, floorArea: { adjusted: false } }, sold, asOf: "2025-06-01" });
  assert.equal(x.length, AVM_NAT_FEATURES.length);
  assert.equal(x[1], 1);
  assert.ok(Math.abs(x[3] - Math.log(2)) < 1e-9);
});
