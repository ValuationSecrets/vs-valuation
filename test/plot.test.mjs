import test from "node:test";
import assert from "node:assert/strict";
import { plotUplift, plotFromTitles, avmValueV2 } from "../worker.js";

test("plot uplift only from 500 m2, capped at 10%", () => {
  assert.equal(plotUplift(null), 1);
  assert.equal(plotUplift(499), 1);
  assert.equal(plotUplift(500), 1.052);
  assert.equal(plotUplift(700), 1.088);
  assert.equal(plotUplift(3000), 1.1);
  assert.equal(plotUplift(3000, { cap: 0.06 }), 1.06);
});

// Real PropertyData title answers (Wolverhampton, 5 Dec 2026); plot_size and polygon_size are acres.
const own = { title_number: "MM201759", data: { class: "Absolute freehold title", plot_size: "0.33", polygons: [{ polygon_size: "0.334" }], uprns: [100071183556] } };
const estate = { title_number: "WM122707", data: { class: "Absolute freehold title", plot_size: "0.06", polygons: [{ polygon_size: "0.060" }], uprns: [100071565614, 100071565602, 100071565603, 100071565377] } };
test("plot comes from a freehold title that lists this home", () => {
  assert.deepEqual(plotFromTitles("100071183556", [own]), { m2: 1352, title: "MM201759", shared: false });
  assert.equal(plotFromTitles("10090013501", [estate]), null); // not listed, and a title for 4 homes
  assert.equal(plotFromTitles("100071183556", [{ ...own, data: { ...own.data, class: "Absolute leasehold title" } }]), null);
});

test("plot factor lifts the comparables (as back-tested)", () => {
  const sold = [];
  for (let i = 0; i < 12; i++) sold.push({ address: `${i + 1} Test Road, AB1 2CD`, price: 250000 + i * 5000, date: "2026-0" + (1 + (i % 9)) + "-15", sqf: 900 + i * 10, type: "semi-detached_house", distance: "0.2 mi" });
  const base = { subject: { type: "semi-detached_house", sqft: 950, address: "99 Test Road, AB1 2CD" }, sold, asOf: "2026-12-01" };
  const a = avmValueV2(base), b = avmValueV2({ ...base, plotFactor: 1.08 });
  assert.ok(a.ok && b.ok);
  assert.ok(b.value > a.value && b.value <= a.value * 1.081, `${a.value} -> ${b.value}`);
  assert.equal(avmValueV2({ ...base, plotFactor: 1 }).value, a.value);
});
