import test from "node:test";
import assert from "node:assert/strict";
import { avmConfidenceV2 } from "../worker.js";

test("wide spread stays Low unless 4+ street sales agree within 10%", () => {
  const base = { nEff: 20, spread: 0.4, floorAdj: false, mixed: false };
  assert.equal(avmConfidenceV2({ ...base, streetN: 0, streetVsComp: null }, "terraced_house", { streetConf: true }), "low");
  assert.equal(avmConfidenceV2({ ...base, streetN: 5, streetVsComp: 0.06 }, "terraced_house", { streetConf: true }), "medium");
  assert.equal(avmConfidenceV2({ ...base, streetN: 3, streetVsComp: 0.02 }, "terraced_house", { streetConf: true }), "low");
  assert.equal(avmConfidenceV2({ ...base, streetN: 6, streetVsComp: -0.25 }, "terraced_house", { streetConf: true }), "low");
  assert.equal(avmConfidenceV2({ ...base, floorAdj: true, streetN: 6, streetVsComp: 0 }, "terraced_house", { streetConf: true }), "low");
});
