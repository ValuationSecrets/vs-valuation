import test from "node:test";
import assert from "node:assert/strict";
import { avmConditionFromText } from "../worker.js";
test("condition from listing text", () => {
  assert.equal(avmConditionFromText("This house requires modernisation throughout, ideal for renovation."), 1);
  assert.equal(avmConditionFromText("Refurbished to a high standard with a stunning kitchen."), 5);
  assert.equal(avmConditionFromText("A well presented home with a modern kitchen."), 4);
  assert.equal(avmConditionFromText("Would benefit from some updating."), 2);
  assert.equal(avmConditionFromText("Three bedroom terraced house close to the seafront."), 3);
  assert.equal(avmConditionFromText(""), null);
});
