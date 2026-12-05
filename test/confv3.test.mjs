import test from "node:test";
import assert from "node:assert/strict";
import { avmConfidenceV2 } from "../worker.js";

test("v3 confidence levels", () => {
  const f = (spread, nEff, extra = {}) => ({ spread, nEff, ...extra });
  assert.equal(avmConfidenceV2(f(0.237, 11.8), "terraced_house", { v3: true }), "high"); // 10 Bennett Road LS6
  assert.equal(avmConfidenceV2(f(0.237, 11.8), "terraced_house", {}), "medium"); // old rule
  assert.equal(avmConfidenceV2(f(0.24, 9), "terraced_house", { v3: true }), "medium");
  assert.equal(avmConfidenceV2(f(0.38, 40), "flat", { v3: true }), "medium");
  assert.equal(avmConfidenceV2(f(0.42, 40), "flat", { v3: true }), "low");
  assert.equal(avmConfidenceV2(f(0.2, 50), "detached_house", { v3: true }), "medium");
  assert.equal(avmConfidenceV2(f(0.36, 50), "detached_house", { v3: true }), "low");
  assert.equal(avmConfidenceV2(f(0.1, 50, { mixed: true }), "flat", { v3: true }), "low");
});
