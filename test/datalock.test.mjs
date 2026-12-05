import test from "node:test";
import assert from "node:assert/strict";
import { parseCorrections, applyCorrectionConfidence } from "../worker.js";

test("parseCorrections keeps only known reasons", () => {
  assert.deepEqual(parseCorrections({ area: { reason: "extended" }, condition: "refurbished", garden: { reason: "nonsense" }, other: "x" }), { area: "extended", condition: "refurbished" });
  assert.deepEqual(parseCorrections(null), {});
  assert.deepEqual(parseCorrections("area"), {});
});

test("a member correction lowers confidence one step and says why", () => {
  const a = { confidence: "high", refinanceConfidence: "medium", resaleConfidence: "low", reasons: ["x"] };
  applyCorrectionConfidence(a, { area: { source: "member", reason: "extended" }, condition: { source: "member", reason: "refurbished" } });
  assert.equal(a.confidence, "medium");
  assert.equal(a.refinanceConfidence, "low");
  assert.equal(a.resaleConfidence, "low");
  assert.match(a.reasons[0], /floor area \(extended or loft converted since the energy certificate\) and the condition/);
});

test("data we hold, not corrected, leaves confidence alone", () => {
  const a = { confidence: "high", reasons: [] };
  applyCorrectionConfidence(a, { area: { source: "epc" }, condition: { source: "photos" } });
  assert.equal(a.confidence, "high");
  assert.equal(a.reasons.length, 0);
});
