import test from "node:test";
import assert from "node:assert/strict";
const { avmSameSaleKey, avmMergeSold } = await import("../worker.js");

test("same sale from PropertyData (with locality) and Land Registry is one sale", () => {
  const pd = [{ address: "2, Daubeney Gate, Shenley Church End, MK5 6EH", date: "2026-01-16", price: 770000, distance: 0.1 }];
  const lr = [{ address: "2, Daubeney Gate, MK5 6EH", date: "2026-01-16", price: 770000 }, { address: "9, Daubeney Gate, MK5 6EH", date: "2024-08-02", price: 673000 }];
  assert.equal(avmSameSaleKey(pd[0]), avmSameSaleKey(lr[0]));
  const m = avmMergeSold(pd, lr);
  assert.equal(m.length, 2);
  assert.equal(m[0].distance, 0.1); // PropertyData's copy kept
});
test("different flats, prices or dates stay separate", () => {
  const a = { address: "Flat 2, 10 High Street, LS6 3BX", date: "2025-05-01", price: 150000 };
  assert.notEqual(avmSameSaleKey(a), avmSameSaleKey({ ...a, address: "Flat 3, 10 High Street, LS6 3BX" }));
  assert.notEqual(avmSameSaleKey(a), avmSameSaleKey({ ...a, price: 151000 }));
  assert.notEqual(avmSameSaleKey(a), avmSameSaleKey({ ...a, date: "2025-05-02" }));
  assert.equal(avmSameSaleKey(a), avmSameSaleKey({ ...a, address: "Flat 2, 10 High Street, Headingley, LS6 3BX" }));
});
test("duplicates inside one source are dropped too", () => {
  const r = { address: "5, Almond Way, CO4 3LJ", date: "2025-02-01", price: 250000 };
  assert.equal(avmMergeSold([r, { ...r }], []).length, 1);
});
