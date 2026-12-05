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

test("market summary: area trend, similar sales by year, last 12 months and last sale", async () => {
  const { avmMarketSummary } = await import("../worker.js");
  const sold = [];
  for (let y = 2021; y <= 2026; y++) for (let k = 0; k < 4; k++) sold.push({ price: 200000 + (y - 2021) * 10000 + k * 1000, date: `${y}-0${k + 3}-15`, type: "Terraced", sqf: 900 + k * 10 });
  sold.push({ price: 900000, date: "2026-05-01", type: "Detached", sqf: 2000 });
  const area = { district: "LS6", points: [2020, 2021, 2022, 2023, 2024, 2025, 2026].map((y, i) => ({ label: "Dec " + y, value: 200000 + i * 5000 })) };
  const m = avmMarketSummary({ sold, area, type: "terraced_house", sqft: 920, asOf: "2026-12-05", lastSale: { price: 150000, date: "2015-06-01" } });
  assert.equal(m.areaPoints.length, 6);
  assert.equal(m.typeYears.length, 6);
  assert.equal(m.typeYears[0].year, 2021);
  assert.equal(m.typeYears[5].median, 252000);
  assert.ok(m.sizeMatched);
  assert.equal(m.sales12m, 4);
  assert.equal(m.lastSale.price, 150000);
  assert.ok(m.change12m > 0 && m.change5y > 0);
});

test("report PDF: own design with cover, the home, local market, trend chart, three values and sales", () => {
  const o = JSON.parse(JSON.stringify(out));
  o.avm.market = { district: "LS6", areaPoints: [2021, 2022, 2023, 2024, 2025, 2026].map((y, i) => ({ label: "Dec " + y, value: 300000 + i * 4000 })), change12m: 0.013, change5y: 0.067, typeYears: [2021, 2022, 2023, 2024, 2025, 2026].map((y, i) => ({ year: y, median: 380000 + i * 3000, n: 5 })), sizeMatched: true, sales12m: 7, median12m: 395000, lastSale: { price: 250000, date: "2016-04-01" } };
  o.avm.evidence.resaleMarket = { listings: 8, underOffer: 0.5, daysOnMarket: 70, reducedShare: 0.25, typicalCutPct: 5 };
  const r = reportRecord(o, "b".repeat(20), "m1", "2026-12-05T10:00:00Z");
  assert.equal(r.demand.listings, 8);
  const s = Array.from(reportPdf(r), (c) => String.fromCharCode(c)).join("");
  for (const t of ["Instant Valuation", "At a glance", "Getting the most from this report", "The home", "The local market", "The three values", "The sales behind the figures", "70 days", "+1.3%", "moved in line with the local trend", "Similar terraced houses sold close by", "\xA3250,000", "About Valuation Secrets"]) assert.ok(s.includes(t), t);
  for (const t of ["Your property summary", "Market insights", "Recent sales near you"]) assert.ok(!s.includes(t), "no " + t);
  assert.ok(!/hometrack|auction|claude|anthropic|\bEIG\b/i.test(s));
});

test("recommended sales: best match plus others within 15 points, up to 3 (same rule as the result card)", async () => {
  const { rpRecommend } = await import("../worker.js");
  const base = { confidence: "medium", at: "2026-12-05T10:00:00Z", details: { internal_area: 1000, bedrooms: 3, property_type: "terraced_house" } };
  const sale = (sqft, miles, date, extra = {}) => ({ price: sqft * 300, sqft, psf: 300, miles, date, bedrooms: 3, type: "terraced_house", ...extra });
  const comps = [sale(1300, 1, "2024-12-05"), sale(1000, 0.1, "2026-11-05"), sale(1050, 0.1, "2026-09-05"), sale(1100, 0.2, "2026-06-05"), sale(1000, 0.1, "2026-10-05", { psf: 330, price: 330000 })];
  const r = rpRecommend({ ...base, comps });
  assert.equal(r.picks.length, 3);
  assert.equal(r.sale, comps[1]);
  assert.deepEqual(r.picks.map((p) => comps.indexOf(p.sale)), [1, 4, 2]);
  assert.equal(r.estimate, 310000);
  assert.equal(rpRecommend({ ...base, confidence: "high", comps }), null);
  const one = rpRecommend({ ...base, comps: [sale(1000, 0, "2026-11-05", { sameStreet: true }), sale(1600, 2, "2020-01-01")] });
  assert.equal(one.picks.length, 1);
  assert.match(one.why, /^on your street, about the same size, same bedrooms, sold 1 month ago$/);
});

test("report keeps one row per sale when the same sale comes in two address forms", () => {
  const o = JSON.parse(JSON.stringify(out));
  const s = (address, date, price, extra = {}) => ({ address, date, price, sqft: 2207, miles: 0.12, ...extra });
  o.sales = [
    s("2, Daubeney Gate, MK5 6EH", "2026-01-15", 770000),
    s("2, Daubeney Gate, Shenley Church End, MK5 6EH", "2026-01-15", 770000, { bedrooms: 5 }),
    s("3, Willets Rise, MK5 6JW", "2025-10-17", 1170000),
    s("3, Willets Rise, Shenley Church End, MK5 6JW", "2025-10-20", 1170000),
    s("3, Willets Rise, MK5 6JW", "2019-05-01", 600000),
    s("13, Willets Rise, MK5 6JW", "2026-08-18", 1160000),
  ];
  const r = reportRecord(o, "c".repeat(20), "m1", "2026-12-05T10:00:00Z");
  assert.deepEqual(r.comps.map((c) => c.address), ["2, Daubeney Gate, MK5 6EH", "3, Willets Rise, MK5 6JW", "3, Willets Rise, MK5 6JW", "13, Willets Rise, MK5 6JW"]);
  assert.equal(r.comps[2].price, 600000);
  assert.equal(r.comps[0].bedrooms, 5);
});

test("recommended sales values: each alone, each pair and all together", async () => {
  const { rpRecommendedValues } = await import("../worker.js");
  const sale = (psf) => ({ sale: { address: "1, Test Road, MK5 6EH", price: psf * 2000, sqft: 2000, psf } });
  const v = rpRecommendedValues({ details: { internal_area: 2200 } }, { picks: [sale(349), sale(460), sale(549)] });
  assert.deepEqual(v.each.map((e) => [e.key, e.value]), [["A", 768000], ["B", 1012000], ["C", 1208000]]);
  assert.deepEqual(v.pairs.map((p) => [p.keys, p.psf, p.value]), [["A + B", 405, 891000], ["A + C", 449, 988000], ["B + C", 505, 1111000]]);
  assert.deepEqual([v.all.keys, v.all.psf, v.all.value], ["A + B + C", 453, 997000]);
  assert.equal(v.each[0].address, "1, Test Road");
  const two = rpRecommendedValues({ details: { internal_area: 2200 } }, { picks: [sale(349), sale(460)] });
  assert.equal(two.pairs.length, 0);
  assert.equal(two.all.value, 891000); // 405 x 2,200
});
