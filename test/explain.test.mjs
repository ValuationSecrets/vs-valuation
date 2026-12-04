import test from "node:test";
import assert from "node:assert/strict";
import { avmExplain } from "../worker.js";

test("explains the figure in plain steps", () => {
  const out = { saleValue: 97000, refinanceValue: 97000, resaleValue: 94000, conditionSource: "member", details: { finish_quality: "average" },
    tenure: { notes: ["End terrace: valued 3% above a mid terrace, as end terraces usually sell for a little more."] },
    avm: { ok: true, evidence: { resaleMarket: { trend: -0.01, demand: 0 }, v2: { explain: { nearby: 104000, street: 87000, streetN: 4, streetW: 0.24, streetName: "cooperative street", excluded: 3, blended: 100000, sqft: 829 } } } } };
  const e = avmExplain(out);
  assert.equal(e.title, "How we got these figures");
  console.log(e.lines.join("\n"));
  assert.match(e.lines[0], /^Condition: average, as you chose/);
  assert.ok(e.lines.some((l) => /4 recent sales on Cooperative Street point to about £87,000/.test(l)));
  assert.ok(e.lines.some((l) => /24% of the weight, which brings it to about £100,000/.test(l)));
  assert.ok(e.lines.some((l) => /Not used: 3 sales/.test(l)));
  assert.ok(e.lines.some((l) => /prices nearby easing/.test(l)));
  assert.ok(!e.lines.some((l) => /—/.test(l)));
});

test("explain says when photos overruled the chosen condition", async () => {
  const { avmExplain } = await import("../worker.js");
  const out = { saleValue: 150000, refinanceValue: 190000, conditionSource: "photos", conditionOverruled: { chosen: "average", photos: "unmodernised" }, details: { finish_quality: "unmodernised" }, avm: { ok: true, evidence: { v2: { value: 200000, explain: {} } } } };
  const e = avmExplain(out);
  assert.match(e.lines[0], /read from your photos \(you chose average, but the photos of this home take priority\)/);
});
