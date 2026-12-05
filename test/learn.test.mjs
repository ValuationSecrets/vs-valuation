import test from "node:test";
import assert from "node:assert/strict";
import { avmPairMatch, avmPairStats, avmTuning } from "../worker.js";

const rec = { id: "rightmove:1", at: "2026-12-04", address: "Eagle Drive, Westfield, BA3 4GQ", price: 325000, type: "semi-detached_house" };
const sale = (o) => ({ postcode: "BA3 4GQ", street: "EAGLE DRIVE", paon: "12", saon: "", price: 315000, date: "2027-02-20", type: "Semi-detached", cat: "A", ...o });

test("pair match: same postcode, type, after STC, close price", () => {
  const m = avmPairMatch(rec, [sale({}), sale({ price: 500000 }), sale({ date: "2026-01-01" }), sale({ type: "Detached" })]);
  assert.equal(m.soldPrice, 315000);
  assert.equal(m.gap, -0.031);
});
test("pair match: none or ambiguous", () => {
  assert.equal(avmPairMatch(rec, [sale({ postcode: "BA3 4GR" })]), null);
  assert.ok(avmPairMatch(rec, [sale({ price: 320000 }), sale({ price: 321000, paon: "14" })]).ambiguous);
  assert.equal(avmPairMatch(rec, [sale({ street: "HAWK LANE" })]), null);
});
test("pair stats by type", () => {
  const s = avmPairStats([{ gap: -0.03, type: "flat", dom: 20 }, { gap: -0.05, type: "flat", dom: 100 }, { gap: 0.01, type: "detached_house", dom: null }]);
  assert.equal(s.n, 3);
  assert.equal(s.byType.flat.n, 2);
});
test("tuning: AVM_TUNE overrides retune, bad values ignored", () => {
  const t = avmTuning({ AVM_RETUNE: "1", AVM_TUNE: JSON.stringify({ calibration: 0.96, distScale: -1, calByType: { flat: 0.95, detached_house: 2 } }) });
  assert.equal(t.calibration, 0.96);
  assert.equal(t.distScale, 0.05);
  assert.deepEqual(t.calByType, { flat: 0.95 });
  assert.equal(avmTuning({ AVM_RETUNE: "1", AVM_TUNE: "not json" }).calibration, 0.97);
  assert.deepEqual(avmTuning({}), {});
});
