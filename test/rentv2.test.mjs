import test from "node:test";
import assert from "node:assert/strict";
import { rentAssess, rentPull } from "../worker.js";
const L = (xs) => ({ rows: xs.map((m) => ({ monthly: m })) });
const sixteen = L([1500,1550,1600,1650,1700,1750,1800,1800,1800,1850,1900,1950,2000,2100,2200,2300]);
test("rent pull moves a far rent halfway to the middle asking rent", () => {
  assert.equal(rentPull(2300, sixteen), 2050);
  assert.equal(rentPull(1850, sixteen), 1850); // within 10%
  assert.equal(rentPull(2300, L([1800,1800,1800])), 2300); // fewer than 8 listings
});
test("rent confidence v2", () => {
  assert.equal(rentAssess(1900, sixteen, { v2: true }).confidence, "high");
  assert.equal(rentAssess(2050, sixteen, { v2: true }).confidence, "medium");
  assert.equal(rentAssess(2300, sixteen, { v2: true }).confidence, "low");
  assert.equal(rentAssess(1850, L([1800,1800,1900,1700,1850,1750]), { v2: true }).confidence, "medium"); // 6 listings
  assert.equal(rentAssess(1900, L([1800,1800,1900,1700,1850,1750,1800,1820,1790]), {}).confidence, "medium"); // old rule needs 15
});
