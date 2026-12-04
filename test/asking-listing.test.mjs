import { test } from "node:test";
import assert from "node:assert/strict";
import { avmAskingBlend, parseListingRead, listingImages } from "../worker.js";

const a = { ok: true, asIsValue: 200000, low: 190000, high: 210000, refinanceValue: 220000, refinanceRange: [210000, 230000], resaleValue: 240000, resaleRange: [230000, 250000], confidence: "medium", refinanceConfidence: "medium", resaleConfidence: "low", evidence: {} };

test("asking blend moves values part way to asking x 0.97", () => {
  const r = avmAskingBlend(a, 240000);
  // target 232,800; medium weight 0.5 -> 216,400 (factor 1.082)
  assert.equal(r.evidence.asking.used, true);
  assert.equal(r.evidence.asking.weight, 0.5);
  assert.ok(Math.abs(r.asIsValue - 216400) <= 1000, String(r.asIsValue));
  assert.ok(r.resaleValue > a.resaleValue && r.refinanceValue > a.refinanceValue);
  assert.equal(r.confidence, "medium");
});

test("asking blend raises confidence when asking agrees within 5%", () => {
  const r = avmAskingBlend(a, 210000); // 203,700 vs 200,000: 1.9% apart
  assert.equal(r.confidence, "high");
  assert.equal(r.resaleConfidence, "medium");
});

test("asking price far from our figure is flagged, not used", () => {
  const r = avmAskingBlend(a, 400000);
  assert.equal(r.asIsValue, 200000);
  assert.equal(r.evidence.asking.used, false);
});

test("no asking price or failed AVM leaves the result alone", () => {
  assert.equal(avmAskingBlend(a, null), a);
  const bad = { ok: false };
  assert.equal(avmAskingBlend(bad, 250000), bad);
});

test("listing read parses and cleans the JSON", () => {
  const r = parseListingRead('Here: {"asking_price":"£245,000","property_type":"terraced_house","bedrooms":3,"bathrooms":1,"floor_area_sqft":915,"floor_area_source":"floor plan","construction_age":"pre_1914","outdoor_space":"garden","parking":0,"condition":2,"condition_notes":["Dated kitchen","Claude says tired bathroom"],"confidence":"high"}');
  assert.equal(r.askingPrice, 245000);
  assert.equal(r.propertyType, "terraced_house");
  assert.equal(r.internalAreaSqft, 915);
  assert.equal(r.floorAreaSource, "floor plan");
  assert.equal(r.finishQuality, "below_average");
  assert.ok(!/claude/i.test(r.conditionNotes.join(" ")));
});

test("listing read nulls unknowns and bad values", () => {
  const r = parseListingRead('{"asking_price":null,"property_type":"bungalow","floor_area_sqft":20,"floor_area_source":"guess","condition":null,"confidence":"maybe"}');
  assert.equal(r.askingPrice, null);
  assert.equal(r.propertyType, null);
  assert.equal(r.internalAreaSqft, null);
  assert.equal(r.floorAreaSource, null);
  assert.equal(r.finishQuality, null);
  assert.equal(r.confidence, "low");
  assert.throws(() => parseListingRead("no json here"));
});

test("listing images rejects bad files", () => {
  assert.equal(listingImages([{ media_type: "image/png", data: "iVBORw0KGgo=" }]).length, 1);
  assert.throws(() => listingImages([{ media_type: "application/pdf", data: "abc" }]));
});

import { avmBacktest } from "../worker.js";
test("back-test can use our Land Registry sales as test subjects and labels confidence", () => {
  const sold = Array.from({ length: 80 }, (_, i) => ({ source: i % 2 ? "lr" : undefined, date: `2026-${String(1 + (i % 11)).padStart(2, "0")}-15`, address: `${i} A Road, LS6 3HN`, price: 200000 + (i % 7) * 15000, sqf: 900 + (i % 5) * 50, type: "Terraced", distance: "0.2 mi" }));
  const without = avmBacktest(sold, null, { tests: 100, v2: true });
  const withLr = avmBacktest(sold, null, { tests: 100, v2: true, lrTests: true });
  assert.ok(withLr.rows.length > without.rows.length);
  assert.ok(withLr.rows.filter((r) => r.source === "lr").length > 0);
  assert.ok(withLr.rows.every((r) => r.skipped || ["high", "medium", "low"].includes(r.confidence)));
});

import { avmDisagreement, avmQueueAdd } from "../worker.js";
test("a figure more than 20% from the last sale or PropertyData drops to Low", () => {
  const a = { ok: true, asIsValue: 300000, confidence: "high", refinanceConfidence: "high", resaleConfidence: "medium", evidence: {} };
  assert.equal(avmDisagreement(a, { lastSale: 280000, propertyData: 310000 }), a);
  const r = avmDisagreement(a, { lastSale: 230000, propertyData: null });
  assert.equal(r.confidence, "low"); assert.equal(r.resaleConfidence, "low");
  assert.equal(r.evidence.disagreement[0].check, "lastSale");
  assert.equal(r.asIsValue, 300000, "the figure itself is unchanged");
});
test("database queue adds each postcode once and caps its length", () => {
  let q = avmQueueAdd(null, "LS6 3HN");
  assert.deepEqual(q.list, ["LS6 3HN"]);
  assert.equal(avmQueueAdd(q, "LS6 3HN"), null);
  q = avmQueueAdd(q, "M20 2LN");
  assert.equal(q.list.length, 2);
  assert.equal(avmQueueAdd({ list: ["A", "B"] }, "C", 2), null);
});

test("member-valued areas jump the database queue", () => {
  let q = { list: ["A1 1AA", "B2 2BB"] };
  q = avmQueueAdd(q, "SN16 0DS", 500, true);
  assert.deepEqual(q.list, ["SN16 0DS", "A1 1AA", "B2 2BB"]);
  assert.deepEqual(q.priority, ["SN16 0DS"]);
  assert.equal(avmQueueAdd(q, "SN16 0DS", 500, true), null);
  const q2 = avmQueueAdd(q, "B2 2BB", 500, true);
  assert.deepEqual(q2.list, ["B2 2BB", "SN16 0DS", "A1 1AA"]);
});
