import test from "node:test";
import assert from "node:assert/strict";
import { avmFindListing, avmAskingBlend } from "../worker.js";
const rows = [
  { type: "terraced_house", sqf: 966, price: 260000, address: "Telephone Road, Southsea PO4, PO4 0AY", sstc: 1 },
  { type: "terraced_house", sqf: 859, price: 250000, address: "Telephone Road, Southsea, PO4 0AU" },
  { type: "terraced_house", sqf: 1098, price: 325000, address: "Manners Road, Southsea, Hampshire PO4, PO4 0BA" },
];
test("finds the home's own listing by street, postcode, type and floor area", () => {
  const m = avmFindListing(rows, { type: "terraced_house", sqft: 969, address: "6 Telephone Road, Southsea, PO4 0AY" });
  assert.equal(m.price, 260000);
  assert.equal(m.sstc, true);
});
test("no match on another postcode, another size or two candidates", () => {
  assert.equal(avmFindListing(rows, { type: "terraced_house", sqft: 859, address: "8 Telephone Road, PO4 0AY" }), null);
  assert.equal(avmFindListing(rows, { type: "terraced_house", sqft: 1000, address: "6 Telephone Road, PO4 0AY" }), null);
  const two = [...rows, { ...rows[0], price: 270000 }];
  assert.equal(avmFindListing(two, { type: "terraced_house", sqft: 966, address: "6 Telephone Road, PO4 0AY" }), null);
});
test("a seller's own asking price counts for half and never raises confidence", () => {
  const a = { ok: true, asIsValue: 200000, low: 190000, high: 210000, refinanceValue: 220000, refinanceRange: [], resaleValue: 230000, resaleRange: [], confidence: "medium", refinanceConfidence: "medium", resaleConfidence: "medium", evidence: {} };
  const s = avmAskingBlend(a, 210000, { source: "seller", share: 0.5 });
  assert.equal(s.evidence.asking.weight, 0.25);
  assert.equal(s.confidence, "medium");
  const l = avmAskingBlend(a, 210000, { source: "listing" });
  assert.equal(l.evidence.asking.weight, 0.5);
  assert.equal(l.confidence, "high");
});
test("a twin on the same street with the same floor area blocks the match", () => {
  const others = [{ address: "8 Telephone Road, Southsea, PO4 0AY", type: "terraced_house", sqf: 968 }];
  assert.equal(avmFindListing(rows, { type: "terraced_house", sqft: 966, address: "6 Telephone Road, Southsea, PO4 0AY" }, others), null);
  assert.equal(avmFindListing(rows, { type: "terraced_house", sqft: 966, address: "6 Telephone Road, Southsea, PO4 0AY" }, [{ ...others[0], sqf: 1200 }]).price, 260000);
});
