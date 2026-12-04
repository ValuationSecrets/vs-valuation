import test from "node:test";
import assert from "node:assert/strict";
import { avmCheckFloorArea, epcMatchHome, epcAreaNotes } from "../worker.js";

const sold = Array.from({ length: 10 }, (_, i) => ({ type: "terraced_house", sqf: 1300 + i * 10, bedrooms: 3 }));
test("an EPC-backed floor area is never replaced with a typical size", () => {
  assert.equal(avmCheckFloorArea({ type: "terraced_house", sqft: 500, bedrooms: 3 }, sold).adjusted, true);
  const r = avmCheckFloorArea({ type: "terraced_house", sqft: 500, bedrooms: 3, areaTrusted: true }, sold);
  assert.equal(r.adjusted, false); assert.equal(r.sqft, 500);
});
test("finds the home's certificate by address, newest first, not a neighbour", () => {
  const homes = [
    { address: "263, Albert Road", cert: "a", date: "2012-01-01" },
    { address: "263, Albert Road", cert: "b", date: "2019-12-30" },
    { address: "2631, Albert Road", cert: "c", date: "2020-01-01" },
    { address: "26, Albert Road", cert: "d", date: "2021-01-01" },
  ];
  assert.equal(epcMatchHome(homes, "263 Albert Road").cert, "b");
  assert.equal(epcMatchHome(homes, "Albert Road"), null);
  assert.equal(epcMatchHome(homes, "99 Albert Road"), null);
  assert.equal(epcMatchHome([{ address: "Flat 2, 10 High Street", cert: "x" }], "Flat 2, 10 High Street").cert, "x");
});
test("card notes for an old certificate and a typed figure far from it", () => {
  const now = new Date("2026-12-04");
  assert.deepEqual(epcAreaNotes({ sqft: 721, date: "2019-12-30" }, 721, now), []);
  assert.match(epcAreaNotes({ sqft: 721, date: "2012-03-01" }, 721, now)[0], /from 2012/);
  assert.match(epcAreaNotes({ sqft: 721, date: "2019-12-30" }, 900, now)[0], /721 sq ft; we used your 900/);
  assert.deepEqual(epcAreaNotes(null, 900, now), []);
});

import { epcNeighbours } from "../worker.js";
test("next-door homes: same street, nearest numbers, not other streets", () => {
  const homes = [
    { address: "265, Albert Road", cert: "n1" }, { address: "261, Albert Road", cert: "n2" },
    { address: "264, Albert Road", cert: "n3" }, { address: "265, Other Road", cert: "x" }, { address: "2650, Albert Road", cert: "y" },
  ];
  assert.deepEqual(epcNeighbours(homes, "263 Albert Road").map((h) => h.cert), ["n1", "n2", "n3"]);
  assert.deepEqual(epcNeighbours(homes, "Rose Cottage"), []);
});
test("neighbours' size replaces the typical-size guess for a home with no certificate", () => {
  const sold = Array.from({ length: 10 }, (_, i) => ({ type: "terraced_house", sqf: 1300 + i * 10, bedrooms: 3 }));
  assert.equal(avmCheckFloorArea({ type: "terraced_house", sqft: 721, bedrooms: 3, neighbourSqft: 730 }, sold).adjusted, false);
  const r = avmCheckFloorArea({ type: "terraced_house", sqft: 400, bedrooms: 3, neighbourSqft: 730 }, sold);
  assert.equal(r.sqft, 730); assert.equal(r.reason, "small_for_neighbours");
});

import { epcMatchComp, epcAgeText } from "../worker.js";
test("comparable sale address matches its certificate", () => {
  const homes = [{ address: "12 Foo Road, Townsville", cert: "a" }, { address: "Flat 2, 10 Foo Road", cert: "b" }, { address: "120 Foo Road", cert: "c" }];
  assert.equal(epcMatchComp(homes, "12, Foo Road, Townsville, AB1 2CD").cert, "a");
  assert.equal(epcMatchComp(homes, "12 Foo Road, AB1 2CD").cert, "a");
  assert.equal(epcMatchComp(homes, "Flat 2, 10 Foo Road, Townsville, AB1 2CD").cert, "b");
  assert.equal(epcMatchComp(homes, "14 Foo Road, AB1 2CD"), null);
  assert.equal(epcAgeText("England and Wales: 1967-1975"), "1967 to 1975");
  assert.equal(epcAgeText("before 1900"), "Before 1900");
  assert.equal(epcAgeText("2012 onwards"), "2012 onwards");
});
import { epcRating } from "../worker.js";
test("energy rating from a certificate", () => {
  assert.equal(epcRating({ data: { currentEnergyEfficiencyBand: "d" } }), "D");
  assert.equal(epcRating({ energy_rating_current: 72, energy_rating_potential: 85 }), "C");
  assert.equal(epcRating({ potentialEnergyRating: "B" }), null);
});
