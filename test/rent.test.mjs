import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { rentCap, rentMonthly, rentYield, rentListings, rentAssess, rentExplain, reportRecord, reportPdf } from "../worker.js";

const raw = JSON.parse(readFileSync(new URL("./fixtures/rents-se15.json", import.meta.url)));

test("weekly rent to monthly, rounded to £5", () => {
  assert.equal(rentMonthly(816), 3535);
  assert.equal(rentMonthly(0), null);
  assert.equal(rentYield(1000, 200000), "6.0");
});

test("asking rents: monthly, same type only when 8+", () => {
  const l = rentListings(raw, "terraced_house");
  assert.equal(l.rows.length, 19); // only 6 terraced, so all houses; Ashmore Close listed twice
  assert.equal(l.rows[2].address, "Birch Close, SE15 3SL");
  assert.equal(l.sameType, false);
  assert.equal(l.rows[0].monthly, rentMonthly(692));
});

test("confidence from agreement with nearby asking rents", () => {
  const l = rentListings(raw, "terraced_house");
  const med = rentAssess(3535, l);
  assert.equal(med.n, 19);
  assert.ok(["medium", "high"].includes(med.confidence));
  assert.equal(rentAssess(6000, l).confidence, "low");
  assert.equal(rentAssess(3000, { rows: [] }).confidence, "low");
});

test("explain lines and PDF section; supplier never named", () => {
  const l = rentListings(raw, "terraced_house");
  const a = rentAssess(3535, l);
  const out = {
    postcode: "SE15 5BH", address: "12 Example Road", saleValue: 610000, confidence: "medium", refinanceValue: 650000, refinanceConfidence: "medium", resaleValue: 665000, resaleConfidence: "medium",
    details: { property_type: "terraced_house", construction_date: "pre_1914", internal_area: 1000, bedrooms: 3, bathrooms: 1, finish_quality: "average", outdoor_space: "garden", off_street_parking: 0 },
    rent: { monthly: 3535, weekly: 816, refreshedMonthly: null, confidence: a.confidence, reasons: a.reasons, yieldToday: rentYield(3535, 610000), yieldRefinance: rentYield(3535, 650000),
      asking: { n: a.n, median: a.median, low: a.low, high: a.high, radius: 1.22, homes: "houses", sameType: false, beds: 3 }, listings: l.rows.slice(0, 8) },
  };
  out.rent.explain = rentExplain(out);
  assert.ok(out.rent.explain.length >= 4);
  assert.ok(out.rent.explain.join(" ").includes("£816 a week"));
  const r = reportRecord(out, "b".repeat(20), "m1", "2026-12-05T10:00:00Z");
  const s = Array.from(reportPdf(r), (c) => String.fromCharCode(c)).join("");
  assert.ok(s.includes("Rent and yield"));
  assert.ok(!/PropertyData|Hometrack|auction|Claude/i.test(s));
  if (process.env.RENT_SAMPLE) writeFileSync(process.env.RENT_SAMPLE, reportPdf(r));
});

test("rent never above the highest nearby asking rent", () => {
  const l = rentListings(raw, "terraced_house");
  const cap = rentCap(l);
  assert.equal(cap.monthly, rentMonthly(912));
  assert.equal(rentCap({ rows: [{ monthly: 1000 }, { monthly: 900 }] }), null);
  const out = { saleValue: 610000, refinanceValue: 650000, rent: { monthly: cap.monthly, weekly: 1100, modelMonthly: rentMonthly(1100), cap, confidence: "low", yieldToday: "7.8" } };
  const lines = rentExplain(out);
  assert.ok(lines[0].includes("we never put the rent above that") && lines[0].includes("Lilford Road"));
});
