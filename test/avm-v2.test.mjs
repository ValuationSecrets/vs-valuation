import { test } from "node:test";
import assert from "node:assert/strict";
import { avmValueV2, avmCheckFloorArea, avmStreetKey, avmIndexSale, avmMatchLrAddress, avmPostcodeOf } from "../worker.js";

// Semis around £300/sq ft, ~1,100 sq ft, 3 and 4 bed, on two streets; Oak Road sells at a 30% premium.
function market() {
  const out = [];
  let s = 7;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (let i = 0; i < 60; i++) {
    const oak = i % 3 === 0;
    const sqf = Math.round(950 + rnd() * 300);
    const months = Math.round(rnd() * 24);
    const date = new Date(Date.UTC(2026, 10 - months, 15)).toISOString().slice(0, 10);
    const psf = 300 * (oak ? 1.3 : 1) * (0.95 + rnd() * 0.1);
    out.push({ date, address: `${i + 1} ${oak ? "Oak Road, LS6 1AA" : "Elm Street, LS6 2BB"}`, price: Math.round(psf * sqf), sqf, type: "Semi-detached", bedrooms: sqf > 1100 ? 4 : 3, distance: "0.2 mi" });
  }
  return out;
}

test("street and postcode keys", () => {
  assert.equal(avmStreetKey("58 Newport View, LS6 3BX"), "newport view");
  assert.equal(avmStreetKey("Flat 1, 28 Central Road, M20 1AA"), "central road");
  assert.equal(avmStreetKey("Larch Cottage, Shire Oak Road, LS6 2DD"), "shire oak road");
  assert.equal(avmStreetKey("125, Belmont Road, St Andrews, BS6 5AR"), "belmont road");
  assert.equal(avmPostcodeOf("58 Newport View, LS6 3BX"), "LS6 3BX");
  assert.equal(avmPostcodeOf("no postcode"), null);
});

test("floor area check raises a 4 bed semi recorded at 581 sq ft", () => {
  const fa = avmCheckFloorArea({ type: "semi-detached_house", sqft: 581, bedrooms: 4 }, market());
  assert.equal(fa.adjusted, true);
  assert.equal(fa.recorded, 581);
  assert.ok(fa.sqft > 1000);
  assert.equal(avmCheckFloorArea({ type: "semi-detached_house", sqft: 1100, bedrooms: 3 }, market()).adjusted, false);
  assert.equal(avmCheckFloorArea({ type: "flat", sqft: 300, bedrooms: 2 }, market()).adjusted, false);
});

test("indexing a sale", () => {
  assert.ok(Math.abs(avmIndexSale(100000, "2021-12-01", new Date("2026-12-01"), 0.04) - 121665) < 200);
});

test("Land Registry address match", () => {
  assert.ok(avmMatchLrAddress("58 Newport View, LS6 3BX", { paon: "58", street: "NEWPORT VIEW" }));
  assert.ok(!avmMatchLrAddress("158 Newport View, LS6 3BX", { paon: "58", street: "NEWPORT VIEW" }));
  assert.ok(avmMatchLrAddress("Larch Cottage, Shire Oak Road, LS6 2DD", { paon: "LARCH COTTAGE", street: "SHIRE OAK ROAD" }));
  assert.ok(avmMatchLrAddress("Flat 1, 28 Central Road, M20", { saon: "FLAT 1", paon: "28", street: "CENTRAL ROAD" }));
  assert.ok(!avmMatchLrAddress("Flat 1, 28 Central Road, M20", { paon: "28", street: "CENTRAL ROAD" }));
  assert.ok(!avmMatchLrAddress("Flat 2, 28 Central Road, M20", { saon: "FLAT 1", paon: "28", street: "CENTRAL ROAD" }));
});

test("v2 values near the market and picks up the street premium", () => {
  const sold = market();
  const asOf = "2026-12-01";
  const elm = avmValueV2({ subject: { type: "semi-detached_house", sqft: 1100, bedrooms: 3, address: "99 Elm Street, LS6 2BB" }, sold, asOf, growthRate: 0 });
  const oak = avmValueV2({ subject: { type: "semi-detached_house", sqft: 1100, bedrooms: 3, address: "99 Oak Road, LS6 1AA" }, sold, asOf, growthRate: 0 });
  assert.ok(elm.ok && oak.ok);
  assert.ok(Math.abs(elm.value / 330000 - 1) < 0.1, "elm " + elm.value);
  assert.ok(oak.value > elm.value * 1.12, "oak " + oak.value + " elm " + elm.value);
});

test("v2 blends the last sale and fixes a bad floor area", () => {
  const sold = market();
  const base = { subject: { type: "semi-detached_house", sqft: 1100, bedrooms: 3, address: "99 Elm Street, LS6 2BB" }, sold, asOf: "2026-12-01", growthRate: 0.04 };
  const plain = avmValueV2(base);
  const withLast = avmValueV2({ ...base, lastSale: { price: 400000, date: "2024-12-01" } });
  assert.equal(withLast.parts.lastWeight, 0.5);
  assert.ok(withLast.value > plain.value);
  const small = avmValueV2({ ...base, subject: { ...base.subject, sqft: 581, bedrooms: 4 } });
  assert.equal(small.parts.floorArea.adjusted, true);
  assert.ok(small.value > 280000, "small " + small.value);
  assert.equal(avmValueV2({ ...base, subject: { type: "semi-detached_house", sqft: 0 } }).ok, false);
});

test("Land Registry sales join to EPC floor areas and merge without duplicates", async () => {
  const { lrParseBindings, avmJoinLrEpc, avmMergeSold } = await import("../worker.js");
  const b = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v }]));
  const sales = lrParseBindings([
    b({ pc: "LS6 3BX", paon: "58", street: "NEWPORT VIEW", amount: "341000", date: "2026-10-14", ptype: "http://landregistry.data.gov.uk/def/common/semi-detached", cat: "http://landregistry.data.gov.uk/def/ppi/standardPricePaidTransaction" }),
    b({ pc: "LS6 3BX", paon: "60", street: "NEWPORT VIEW", amount: "300000", date: "2025-01-10", ptype: "http://landregistry.data.gov.uk/def/common/terraced", cat: "http://landregistry.data.gov.uk/def/ppi/additionalPricePaidTransaction" }),
    b({ pc: "LS6 3BX", paon: "62", street: "NEWPORT VIEW", amount: "320000", date: "2025-02-10", ptype: "http://landregistry.data.gov.uk/def/common/terraced" }),
  ]);
  assert.equal(sales.length, 3);
  assert.equal(sales[0].type, "Semi-detached");
  assert.equal(sales[1].cat, "B");
  const rows = avmJoinLrEpc(sales, [{ postcode: "LS6 3BX", address: "58 Newport View", sqft: 1163 }, { postcode: "LS6 3BX", address: "60 Newport View", sqft: 900 }]);
  assert.equal(rows.length, 1); // 60 was not a standard sale, 62 has no certificate
  assert.equal(rows[0].sqf, 1163);
  assert.equal(rows[0].address, "58, Newport View, LS6 3BX");
  const merged = avmMergeSold([{ address: "58, Newport View, LS6 3BX", date: "2026-10-14", price: 341000, sqf: 1160 }], rows);
  assert.equal(merged.length, 1);
});

test("v2 rescales the three values by one factor, within limits", async () => {
  const { avmApplyV2 } = await import("../worker.js");
  const a = { ok: true, asIsValue: 200000, low: 180000, high: 220000, refinanceValue: 250000, refinanceRange: [240000, 260000], resaleValue: 270000, resaleRange: [260000, 290000], evidence: {} };
  const out = avmApplyV2(a, 200000, { ok: true, value: 220000, parts: { floorArea: {} } });
  assert.equal(out.refinanceValue, 275000);
  assert.equal(out.resaleValue, 297000);
  assert.equal(out.evidence.v2.factor, 1.1);
  assert.equal(avmApplyV2(a, 200000, { ok: true, value: 900000, parts: { floorArea: {} } }).asIsValue, 280000);
  assert.equal(avmApplyV2(a, 200000, { ok: false }), a);
});
