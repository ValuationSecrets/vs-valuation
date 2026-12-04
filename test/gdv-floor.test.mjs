import { test } from "node:test";
import assert from "node:assert/strict";
import { avmGdvFloor } from "../worker.js";
test("GDV lifted to the value today when below it", () => {
  const o = avmGdvFloor({ saleValue: 925000, refinanceValue: 835000, refinanceConfidence: "medium" });
  assert.equal(o.refinanceValue, 925000); assert.equal(o.refinanceValueBeforeFloor, 835000);
});
test("GDV above the value today is unchanged", () => {
  assert.equal(avmGdvFloor({ saleValue: 300000, refinanceValue: 330000, refinanceConfidence: "high" }).refinanceValue, 330000);
});
test("No AVM figures: left alone", () => {
  assert.equal(avmGdvFloor({ saleValue: 300000, refinanceValue: 280000 }).refinanceValue, 280000);
});
