import test from "node:test";
import assert from "node:assert/strict";
import { reportPdf, reportRecord, reportEmailHtml } from "../worker.js";

const out = {
  postcode: "LS6 3HN", address: "10 Bennett Road",
  details: { property_type: "terraced_house", construction_date: "pre_1914", internal_area: 1604, bedrooms: 4, bathrooms: 2, finish_quality: "average", outdoor_space: "garden", off_street_parking: 1 },
  saleValue: 395000, confidence: "medium", confidenceReasons: ["22 similar sales nearby, most within 0.4 miles; prices vary widely."], refinanceValue: 430000, refinanceConfidence: "high", resaleValue: 445000, resaleConfidence: "low",
  avm: { ok: true, comparables: [{ address: "14 Bennett Road (Smith's) \\ test", date: "2025-03-01", price: 280000, sqft: 1000, miles: 0.2, psf: 280, band: "refreshed" }], evidence: { comparables: 40, psfQuartiles: [250, 300] } },
};

test("report record keeps the three values and the comparables", () => {
  const r = reportRecord(out, "a".repeat(20), "m1", "2026-12-04T10:00:00Z");
  assert.equal(r.saleValue, 395000);
  assert.equal(r.refinanceValue, 430000);
  assert.equal(r.comps.length, 1);
  assert.equal(r.comps[0].band, "refreshed");
});

test("report PDF is a valid PDF with a correct cross-reference table", () => {
  const r = reportRecord(out, "a".repeat(20), "m1", "2026-12-04T10:00:00Z");
  const b = reportPdf(r);
  const s = Array.from(b, (c) => String.fromCharCode(c)).join("");
  assert.ok(s.startsWith("%PDF-1.4"));
  assert.ok(s.trimEnd().endsWith("%%EOF"));
  const xref = Number(/startxref\n(\d+)/.exec(s)[1]);
  assert.equal(s.slice(xref, xref + 4), "xref");
  // every object offset points at "n 0 obj"
  const offs = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(s.slice(o).startsWith(`${i + 1} 0 obj`)));
  // stream lengths match
  for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
    const start = m.index + m[0].length;
    assert.equal(s.slice(start + Number(m[1]), start + Number(m[1]) + 10), "\nendstream");
  }
  assert.ok(s.includes("\\(Smith's\\)"), "brackets escaped");
  assert.match(s, /\/Subtype \/Link [^>]*\/URI \(https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=14%20Bennett%20Road%20%28Smith's%29/);
  assert.ok(s.includes("\xA3395,000"), "pound sign in WinAnsi");
  assert.ok(s.includes("not a RICS valuation"));
  assert.ok(s.includes("Why this confidence") && s.includes("22 similar sales nearby"));
  assert.ok(s.includes("needs work under \xA3250 per sq ft"));
  for (const bad of [/claude/i, /anthropic/i, /hometrack/i, /auction/i, /\bEIG\b/, /—/]) assert.ok(!bad.test(s), String(bad));
});

test("report email has the values, the link and the disclaimer, and no banned words", () => {
  const r = reportRecord(out, "a".repeat(20), "m1");
  const h = reportEmailHtml(r, "https://w/report/x.pdf?k=1");
  assert.ok(h.includes("£395,000") && h.includes("£430,000") && h.includes("£445,000"));
  assert.ok(h.includes("https://w/report/x.pdf?k=1"));
  assert.ok(h.includes("not a RICS valuation"));
  for (const bad of [/claude/i, /anthropic/i, /hometrack/i, /auction/i, /\bEIG\b/, /—/, /surveyor/i]) assert.ok(!bad.test(h), String(bad));
});

test("long explanation sentences are kept whole in the report", () => {
  const long = "Refinance value £150,000: what similar homes nearby sold for once refreshed (about £180 per sq ft). We take the lower half of those sales, as a lender's valuer would, so it's a cautious figure, backed by 4 refreshed sales in the last 12 months. The £46,000 above today's value is what buyers have paid for refreshed homes over ones in this condition, not the cost of the work.";
  const r = reportRecord({ ...out, explain: { title: "How we got these figures", lines: [long] }, confidenceReasons: [long] }, "c".repeat(20), "m1");
  assert.ok(long.length > 300);
  assert.equal(r.explain.lines[0], long);
  assert.equal(r.reasons[0], long);
  const s = Array.from(reportPdf(r), (c) => String.fromCharCode(c)).join("");
  assert.ok(s.includes("work.) Tj"), "last words of the sentence are drawn");
});
