import test from "node:test";
import assert from "node:assert/strict";
import { reportRecord, xrayAppraisal, xrayPdf, xrayStampDuty, xrayNation } from "../worker.js";

const out = {
  postcode: "M40 1JR", address: "16 Innis Avenue",
  details: { property_type: "terraced_house", construction_date: "pre_1914", internal_area: 614, bedrooms: 3, bathrooms: 1, finish_quality: "unmodernised", outdoor_space: "garden", off_street_parking: 0 },
  saleValue: 140000, confidence: "medium", refinanceValue: 169000, refinanceConfidence: "medium", resaleValue: 181000, resaleConfidence: "medium",
  rent: { monthly: 965, refreshedMonthly: 1060, confidence: "medium" },
  avm: { ok: true, comparables: [{ address: "74 Crawford Street", date: "2026-08-01", price: 145000, sqft: 743, miles: 0.14, band: "refreshed" }], evidence: {} },
};
const r = reportRecord(out, "b".repeat(20), "m1", "2026-12-05T16:00:00Z");

test("stamp duty uses the higher rates in each nation", () => {
  assert.equal(xrayStampDuty(101200, "M40 1JR").tax, 5060);
  assert.equal(xrayStampDuty(300000, "SE15 5BH").tax, 6250 + 8750 + 5000); // 5% to 125k, 7% to 250k, 10% above
  assert.equal(xrayNation("CF14 3NU"), "wales");
  assert.equal(xrayStampDuty(200000, "CF14 3NU").tax, 9000 + 1700);
  assert.equal(xrayNation("EH1 1AA"), "scotland");
  assert.equal(xrayStampDuty(200000, "EH1 1AA").tax, 11600 + 5500); // 8% to 145k, 10% above
  assert.equal(xrayNation("TD15 1AA"), "england");
  assert.equal(xrayStampDuty(30000, "M1 1AA").tax, 0);
});

test("appraisal: refinance cash left and flip profit match their maximum prices", () => {
  const a = xrayAppraisal(r, { strategy: "both", funding: "bridging", buyer: "company", cash: 60000, askingPrice: 130000 });
  assert.equal(a.gdv, 169000);
  assert.equal(a.target, 36000); // 20% of resale, to £1,000
  assert.equal(a.ceiling, Math.min(a.refiLeave, a.flipMax));
  assert.ok(a.refiAllBack < a.refiLeave);
  assert.ok(a.flipBreakEven > a.flipMax);
  assert.ok(a.atCeiling.flip.profit >= a.target && a.atCeiling.flip.profit < a.target + 200);
  assert.ok(a.opening <= a.ceiling * 0.92 && a.opening <= 140000 * 0.75);
  // values 10% lower always lower the maximum
  assert.ok(a.sens[2].refi < a.sens[0].refi && a.sens[2].flip < a.sens[0].flip);
  const x = a.atCeiling.refi;
  assert.equal(x.cashLeft, x.costs.total + x.refiCosts - x.loan);
  assert.ok(a.short > 0);
});

test("refinance only, personal buyer: rent test at 145% can limit the loan", () => {
  const a = xrayAppraisal({ ...r, rent: { monthly: 500 } }, { strategy: "refinance", funding: "cash", buyer: "individual" });
  assert.equal(a.flipMax, null);
  assert.equal(a.ceiling, a.refiLeave);
  assert.ok(a.atCeiling.refi.rentLimited);
  assert.equal(a.atCeiling.refi.byRent, Math.round((500 * 12) / (1.45 * 0.055)));
});

test("X-Ray PDF holds the deal sections and the whole valuation report", () => {
  const s = Array.from(xrayPdf(r, { strategy: "both", funding: "bridging" }), (c) => String.fromCharCode(c)).join("");
  assert.ok(s.startsWith("%PDF-1.4") && s.trimEnd().endsWith("%%EOF"));
  for (const t of ["Equity X-Ray", "Summary and recommendation", "Flip or refinance? The two exits side by side", "Refinance: what each purchase price means", "Flip: what each purchase price means",
    "If the lender's valuation or the rent comes in lower", "How to negotiate, the risks, and our assumptions", "Full valuation report",
    "The home", "The local market", "The three values", "Rent and yield", "The sales behind the figures", "Our method", "not a RICS valuation"]) assert.ok(s.includes(t), t);
  assert.ok(!/hometrack|auction|claude|anthropic|\bEIG\b|instant equity|\bIEE\b/i.test(s));
  assert.ok(s.includes("/MediaBox [0 0 842 595]") && s.includes("/MediaBox [0 0 595 842]"), "landscape deal pages, portrait appendix");
});
