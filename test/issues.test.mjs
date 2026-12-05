import { test } from "node:test";
import assert from "node:assert/strict";
import { applyIssues, parseIssues, issueCost, applyTenure, ISSUES, reportRecord, reportPdf } from "../worker.js";

const base = (fin = "average", type = "semi-detached_house", sqft = 950) => ({
  saleValue: 200000, low: 190000, high: 210000, refinanceValue: 230000, resaleValue: 240000, refinanceConfidence: "medium",
  details: { property_type: type, finish_quality: fin, internal_area: sqft },
});

test("rewire lowers value today by its cost, GDV and resale unchanged", () => {
  const out = applyIssues(base(), parseIssues([{ key: "rewire" }], "semi-detached_house"));
  assert.equal(out.issues.items[0].cost, 6200);
  assert.equal(out.saleValue, 194000);
  assert.equal(out.refinanceValue, 230000);
  assert.equal(out.resaleValue, 240000);
  assert.equal(out.issues.costToPutRight, 6200);
});

test("refurb items are not taken off again when condition already needs work", () => {
  const out = applyIssues(base("unmodernised"), parseIssues([{ key: "rewire" }, { key: "damp", sev: "several" }], "semi-detached_house"));
  const rw = out.issues.items.find((x) => x.key === "rewire"), dp = out.issues.items.find((x) => x.key === "damp");
  assert.equal(rw.inValueToday, false);
  assert.equal(rw.todayCut, 0);
  assert.equal(dp.inValueToday, true);
  assert.equal(out.valueBeforeIssues - out.issues.todayCut, 200000 - dp.cost);
  assert.equal(out.issues.costToPutRight, Math.round((rw.cost + dp.cost) / 100) * 100);
});

test("knotweed: cost plus 5% today, 2% lasting on GDV and resale", () => {
  const out = applyIssues(base(), parseIssues([{ key: "knotweed", sev: "plan" }], "semi-detached_house"));
  const it = out.issues.items[0];
  assert.equal(it.cost, 2300);
  assert.equal(out.saleValue, Math.round((200000 - 2300 - 10000) / 1000) * 1000);
  assert.equal(out.refinanceValue, Math.round(230000 * 0.98 / 1000) * 1000);
  assert.equal(out.resaleValue, Math.round(240000 * 0.98 / 1000) * 1000);
});

test("member's own quote replaces our estimate", () => {
  const out = applyIssues(base(), parseIssues([{ key: "roof", cost: "£9,500" }], "semi-detached_house"));
  assert.equal(out.issues.items[0].cost, 9500);
  assert.equal(out.issues.items[0].costSource, "yours");
  assert.equal(out.saleValue, Math.round((200000 - 9500) / 1000) * 1000);
});

test("costs scale with floor area", () => {
  const small = issueCost("rewire", "full", { sqft: 500 })[1], big = issueCost("rewire", "full", { sqft: 1900 })[1];
  assert.ok(small < 6225 && big > 6225, small + " " + big);
  assert.equal(issueCost("boiler", "replace", { sqft: 1900 })[1], 3000);
});

test("reduction is capped at half the value", () => {
  const out = applyIssues(base(), parseIssues([{ key: "nonstandard", sev: "prc" }, { key: "other", cost: 90000 }], "semi-detached_house"));
  assert.equal(out.saleValue, 100000);
  assert.equal(out.issues.capped, true);
  assert.ok(out.issues.notes.some((n) => /lenders won't lend/.test(n)));
});

test("flats: roof is shared, cladding allowed; houses: cladding dropped", () => {
  const f = applyIssues(base("average", "flat", 600), parseIssues([{ key: "roof" }, { key: "cladding" }], "flat"));
  assert.equal(f.issues.items.find((x) => x.key === "roof").cost, 0);
  assert.equal(f.issues.items.find((x) => x.key === "cladding").todayPct, 0.1);
  assert.equal(parseIssues([{ key: "cladding" }], "terraced_house").length, 0);
});

test("unknown keys and junk are ignored; nothing to apply leaves the answer alone", () => {
  assert.deepEqual(parseIssues([{ key: "nope" }, null, "x"], "flat"), []);
  const out = applyIssues(base(), parseIssues(undefined));
  assert.equal(out.saleValue, 200000);
  assert.equal(out.issues, undefined);
});

test("lease extension cost joins the total cost to put right", () => {
  const out = base("average", "flat", 600);
  applyTenure(out, { tenure: "leasehold", leaseYears: 70, groundRent: 0, type: "flat" });
  const prem = out.tenure.lease.premium;
  applyIssues(out, parseIssues([{ key: "damp", sev: "room" }], "flat"));
  assert.equal(out.issues.leaseCost, prem);
  assert.equal(out.issues.costToPutRight, Math.round((out.issues.worksCost + prem) / 100) * 100);
  assert.equal(out.refinanceValue, 230000);
});

test("every issue has a label, a source and at least one option with a cost range", () => {
  for (const [k, d] of Object.entries(ISSUES)) {
    assert.ok(d.label && d.source, k);
    for (const s of Object.keys(d.sev)) { const c = issueCost(k, s, { sqft: 950, type: "semi-detached_house" }); assert.ok(c[0] <= c[1] && c[1] <= c[2], k + s); }
  }
});

test("no banned words in member text", () => {
  const txt = JSON.stringify(ISSUES) + JSON.stringify(applyIssues(base(), parseIssues(Object.keys(ISSUES).map((key) => ({ key })), "semi-detached_house")));
  assert.ok(!/auction|hometrack|claude|EIG|—|RICS/i.test(txt), txt.match(/auction|hometrack|claude|EIG|—|RICS/i));
});

test("PDF report carries the issues", () => {
  const out = applyIssues(base(), parseIssues([{ key: "rewire" }], "semi-detached_house"));
  out.postcode = "LS6 3HN";
  const r = reportRecord(out, "a".repeat(20), "m");
  assert.equal(r.issues.costToPutRight, 6200);
  const pdf = reportPdf(r);
  assert.ok(pdf.length > 1000);
});

import { issuesReadClean, issueList } from "../worker.js";
test("document reader output is cleaned and mapped to our list", () => {
  const r = issuesReadClean({ documents: ["Level 2 survey"], issues: [
    { key: "rewire", sev: "full", evidence: "Electrics are dated; full rewire recommended", where: "Survey, section D4", quotedCost: null },
    { key: "damp", sev: "nonsense", evidence: "Rising damp to front wall", where: "p.12", quotedCost: "2400" },
    { key: "bogus" }, { key: "rewire", sev: "full" } ],
    lease: { yearsLeft: 72, groundRent: 250, groundRentDoubles: true }, notes: "<b>x</b>" });
  assert.equal(r.issues.length, 2);
  assert.equal(r.issues[1].sev, "room");
  assert.equal(r.issues[1].quotedCost, 2400);
  assert.deepEqual(r.lease, { yearsLeft: 72, groundRent: 250, groundRentDoubles: true });
  assert.ok(!/</.test(r.notes));
});
test("issue list for the form: cladding only for flats, flat roof shared", () => {
  assert.ok(!issueList(950, "terraced_house").some((x) => x.key === "cladding"));
  const f = issueList(600, "flat");
  assert.ok(f.some((x) => x.key === "cladding"));
  assert.equal(f.find((x) => x.key === "roof").options[0].mid, 0);
});

import { avmGdvFloor } from "../worker.js";
test("GDV floor uses the value before issues, so adding issues never pulls refinance down to the lower value today", () => {
  const out = { saleValue: 280000, refinanceValue: 256000, resaleValue: 269000, refinanceConfidence: "medium", details: { property_type: "semi-detached_house", finish_quality: "average", internal_area: 743 } };
  applyIssues(out, parseIssues([{ key: "rewire" }, { key: "knotweed", sev: "plan" }], "semi-detached_house"));
  avmGdvFloor(out);
  assert.equal(out.refinanceValue, Math.round(280000 * 0.98 / 1000) * 1000);
  const plain = avmGdvFloor({ saleValue: 280000, refinanceValue: 256000, refinanceConfidence: "medium" });
  assert.equal(plain.refinanceValue, 280000);
});

import { issueShare, epcWall } from "../worker.js";
test("steel frame and flood discounts shrink with the share of comparables in the same situation", () => {
  const full = applyIssues(base(), parseIssues([{ key: "nonstandard", sev: "other" }], "semi-detached_house"), { shares: { system: { matched: 0, n: 8, share: 0 } } });
  assert.equal(full.saleValue, 190000);
  assert.match(full.issues.items[0].why, /None of the 8 nearby sales/);
  const half = applyIssues(base(), parseIssues([{ key: "nonstandard", sev: "other" }], "semi-detached_house"), { shares: { system: { matched: 3, n: 10, share: 0.25 } } });
  assert.equal(half.issues.items[0].todayPct, 0.025);
  assert.equal(half.saleValue, 195000);
  const none = applyIssues(base(), parseIssues([{ key: "flood", sev: "high" }], "semi-detached_house"), { shares: { flood: { matched: 7, n: 9, share: 0.8 } } });
  assert.equal(none.saleValue, 200000);
  assert.equal(none.refinanceValue, 230000);
  assert.match(none.issues.items[0].why, /7 of the 9 nearby sales we used are in the same flood zone.*nothing extra/);
  const unknown = applyIssues(base(), parseIssues([{ key: "flood", sev: "high" }], "semi-detached_house"));
  assert.equal(unknown.saleValue, 186000);
  assert.match(unknown.issues.items[0].why, /couldn't check/);
  const flooded = applyIssues(base(), parseIssues([{ key: "flood", sev: "flooded" }], "semi-detached_house"), { shares: { flood: { matched: 9, n: 9, share: 1 } } });
  assert.equal(flooded.saleValue, 186000);
});
test("comparable share: weighted, needs 3 checked", () => {
  assert.equal(issueShare([true, null, false]), null);
  const s = issueShare([true, false, false, false]);
  assert.equal(s.matched, 1); assert.equal(s.n, 4); assert.ok(s.share > 0.25 && s.share < 0.35);
  assert.equal(epcWall({ sap_building_parts: [{ wall_construction: 8 }], walls: [{ description: "System built, as built, no insulation" }] }).system, true);
  assert.equal(epcWall({ sap_building_parts: [{ wall_construction: 4 }], walls: [{ description: "Cavity wall, filled cavity" }] }).system, false);
});
