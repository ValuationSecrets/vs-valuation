// Weekly learning loop for Instant Valuation (Vincent, 5 Dec 2026).
// Scores the live model and candidate settings on sales they have not seen (each area's newest sales, valued only
// from earlier sales; settings fitted on other areas), and on real asking -> sold pairs from the sold-STC tracking.
// It never changes anything live: a winning candidate is written out as an AVM_TUNE value for Vincent to approve.
//   node scripts/learn/weekly.mjs [outDir]    env: WORKER=<url>  AREAS=<max areas>  TESTS=<sales per area>
import fs from "fs";
import path from "path";
const W = await import(new URL("../../worker.js", import.meta.url));
const BASE = process.env.WORKER || "https://vs-valuation.still-bonus-0cfa.workers.dev";
const OUT = process.argv[2] || "/mnt/project-files/vs-learning";
const TESTS = Number(process.env.TESTS || 150);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// LOCAL=<dir of dump JSON files> runs offline (for testing the script without the Worker).
const LOCAL = process.env.LOCAL;
const getLocal = (u) => {
  if (u.startsWith("/avm-test/learn")) return { areas: fs.readdirSync(LOCAL).map((f) => f.replace(".json", "")), pairs: [], gaps: { n: 0 }, checked: 0, forwardAreas: 0, tune: { sizeBeta: 0.6, maxMonths: 60, trimPsf: 0.5, recencyV2: 24, calibration: 0.97, streetWeight: 0.15, distScale: 0.05 } };
  const pc = decodeURIComponent(u.split("pc=")[1]).replace(" ", "");
  return JSON.parse(fs.readFileSync(path.join(LOCAL, pc + ".json")));
};
const get = async (u) => { if (LOCAL) return getLocal(u); for (let i = 0; i < 3; i++) { try { const r = await fetch(BASE + u); if (r.ok) return await r.json(); } catch (e) {} await sleep(2000); } return null; };

const learn = await get("/avm-test/learn");
if (!learn) { console.error("no /avm-test/learn"); process.exit(1); }
const LIVE = { ...learn.tune };
const areaKeys = learn.areas.slice(0, Number(process.env.AREAS || 1e9));
const data = [];
for (const key of areaKeys) {
  const d = await get("/avm-test/dump?pc=" + encodeURIComponent(key.slice(0, -3) + " " + key.slice(-3)));
  if (d && Array.isArray(d.sold) && d.sold.length) data.push({ key, sold: d.sold, growth: d.area, geo: d.geo || {} });
}
const keys = data.map((d) => d.key);
console.log("areas", data.length);

// ---- scoring on unseen Land Registry sales ----
function run(tune, only) {
  const rows = [];
  for (const d of data) {
    if (only && !only.has(d.key)) continue;
    const bt = W.avmBacktest(d.sold, d.growth, { tests: TESTS, lrTests: true, v2: true, useLast: true, geo: d.geo, ...tune });
    for (const r of bt.rows) if (r.error != null) rows.push({ area: d.key, type: r.type, price: r.price, date: r.date, error: r.error, confidence: r.confidence || null });
  }
  return rows;
}
const stat = (rows) => {
  if (!rows.length) return { n: 0 };
  const a = rows.map((r) => Math.abs(r.error)).sort((x, y) => x - y), b = rows.map((r) => r.error).sort((x, y) => x - y);
  const r1 = (x) => Math.round(x * 1000) / 10;
  return { n: rows.length, medianError: r1(a[Math.floor(a.length / 2)]), within10: r1(a.filter((v) => v <= 0.1).length / a.length), within5: r1(a.filter((v) => v <= 0.05).length / a.length), bias: r1(b[Math.floor(b.length / 2)]) };
};
const TYPES = ["flat", "terraced_house", "semi-detached_house", "detached_house"];
const byType = (rows) => Object.fromEntries(TYPES.map((t) => [t, stat(rows.filter((r) => r.type === t))]));

const byConfidence = (rows) => Object.fromEntries(["high", "medium", "low"].map((c) => { const s = stat(rows.filter((r) => r.confidence === c)); return [c, { n: s.n, medianError: s.medianError ?? null, within10: s.within10 ?? null }]; }));
const liveRows = run(LIVE);
const liveStat = stat(liveRows);
console.log("live", liveStat);

// Candidates: one setting at a time around the live value, plus a calibration per type fitted on other areas.
const candidates = [];
const around = (k, vals) => { for (const v of vals) if (v !== LIVE[k]) candidates.push({ name: `${k}=${v}`, tune: { ...LIVE, [k]: v } }); };
around("calibration", [+(LIVE.calibration - 0.01).toFixed(3), +(LIVE.calibration + 0.01).toFixed(3)]);
around("recencyV2", [18, 30]);
around("distScale", [0.04, 0.07]);
around("streetWeight", [0.1, 0.25]);
around("trimPsf", [0.35, 0.7]);
around("sizeBeta", [0.5, 0.7]);
// Rooms matching (5 Dec 2026): only once the sales database carries room counts (AVM_ROOMS_DB backfill).
const roomRows = data.reduce((n, d) => n + d.sold.filter((r) => Number(r.rooms) > 0).length, 0), allRows = data.reduce((n, d) => n + d.sold.length, 0);
if (roomRows > 0.3 * allRows) around("roomsWeight", [0.5, 0.6, 0.7]);

// 5-fold leave-areas-out: each fold is scored by a setting chosen without its areas.
const folds = [0, 1, 2, 3, 4].map((f) => new Set(keys.filter((_, i) => i % 5 === f)));
const results = [];
for (const c of candidates) {
  const rows = run(c.tune);
  const s = stat(rows), foldWins = folds.filter((f) => { const a = stat(rows.filter((r) => f.has(r.area))), b = stat(liveRows.filter((r) => f.has(r.area))); return a.medianError < b.medianError && a.within10 >= b.within10; }).length;
  const foldWins10 = folds.filter((f) => { const a = stat(rows.filter((r) => f.has(r.area))), b = stat(liveRows.filter((r) => f.has(r.area))); return a.within10 > b.within10 && a.medianError <= b.medianError; }).length;
  results.push({ ...c, stat: s, foldWins, foldWins10 });
  console.log(c.name, s, "folds won", foldWins);
}
// Calibration by type: fitted on four folds' live errors, applied to the fifth.
{
  const out = [];
  for (const f of folds) {
    const train = liveRows.filter((r) => !f.has(r.area));
    const cal = {};
    for (const t of TYPES) { const e = train.filter((r) => r.type === t).map((r) => r.error).sort((a, b) => a - b); if (e.length >= 100) cal[t] = Math.max(0.85, Math.min(1.15, +(LIVE.calibration / (1 + e[Math.floor(e.length / 2)])).toFixed(3))); }
    out.push(...run({ ...LIVE, calByType: cal }, f));
  }
  const all = {};
  for (const t of TYPES) { const e = liveRows.filter((r) => r.type === t).map((r) => r.error).sort((a, b) => a - b); if (e.length >= 100) all[t] = Math.max(0.85, Math.min(1.15, +(LIVE.calibration / (1 + e[Math.floor(e.length / 2)])).toFixed(3))); }
  const s = stat(out), foldWins = folds.filter((f) => { const a = stat(out.filter((r) => f.has(r.area))), b = stat(liveRows.filter((r) => f.has(r.area))); return a.medianError < b.medianError && a.within10 >= b.within10; }).length;
  results.push({ name: "calibration by type", tune: { ...LIVE, calByType: all }, stat: s, foldWins });
  console.log("calByType", s, "folds won", foldWins, all);
}

// A candidate is put forward only if it beats live by 0.2 points of median error, is not worse within 10%,
// and wins in at least 4 of the 5 area folds.
// Small gains add up (Vincent, 5 Dec): also put forward a setting that adds at least 0.3 points within 10%, with no
// worse median error, in at least 4 of 5 folds.
const winners = results.filter((r) => (r.stat.medianError <= liveStat.medianError - 0.2 && r.stat.within10 >= liveStat.within10 && r.foldWins >= 4)
    || (r.stat.within10 >= liveStat.within10 + 0.3 && r.stat.medianError <= liveStat.medianError && r.foldWins10 >= 4))
  .sort((a, b) => a.stat.medianError - b.stat.medianError);
let combined = null;
if (winners.length > 1) {
  const tune = { ...LIVE };
  for (const w of winners) for (const [k, v] of Object.entries(w.tune)) if (JSON.stringify(v) !== JSON.stringify(LIVE[k])) tune[k] = v;
  const s = stat(run(tune));
  combined = { tune, stat: s };
}
const best = combined && combined.stat.medianError < winners[0].stat.medianError ? combined : winners[0] || null;

// ---- asking -> sold pairs from the sold-STC tracking ----
const pairs = learn.pairs || [];
const pairRows = { live: [], best: [] };
for (const p of pairs) {
  const d = data.find((x) => x.key === p.area);
  const pc = W.avmPostcodeOf(p.address);
  if (!d || !(p.sqf > 150) || !pc) continue;
  const here = d.geo[pc] || (p.lat && p.lng ? [Number(p.lat), Number(p.lng)] : null);
  const sold = here ? d.sold.map((r) => { const m = W.geoMiles(here, d.geo[W.avmPostcodeOf(r.address)]); return { ...r, distance: m === null ? null : m.toFixed(3) + " mi" }; }) : d.sold;
  for (const [name, tune] of [["live", LIVE], ["best", best ? best.tune : null]]) {
    if (!tune) continue;
    const cal = (tune.calByType && tune.calByType[W.avmType(p.type)]) || tune.calibration;
    const v = W.avmValueV2({ subject: { type: W.avmType(p.type), sqft: p.sqf, bedrooms: p.beds || null, address: p.address }, sold, asOf: p.at, growthRate: W.avmGrowthRate(d.growth), subjectMiles: 0,
      calibration: cal, distScale: tune.distScale, streetWeight: tune.streetWeight, sizeBeta: tune.sizeBeta, maxMonths: tune.maxMonths, trimPsf: tune.trimPsf, recencyV2: tune.recencyV2 });
    if (v.ok) pairRows[name].push({ area: p.area, type: W.avmType(p.type), error: v.value / p.soldPrice - 1, askError: p.asking / p.soldPrice - 1 });
  }
}
const pairStat = { n: pairs.length, valued: pairRows.live.length, ours: stat(pairRows.live), oursBest: best ? stat(pairRows.best) : null,
  askingAsAValuation: stat(pairRows.live.map((r) => ({ error: r.askError }))), gaps: learn.gaps };

// ---- report ----
const day = new Date().toISOString().slice(0, 10);
const report = { day, areas: data.length, salesScored: liveRows.length, live: { tune: LIVE, ...liveStat, byType: byType(liveRows), byConfidence: byConfidence(liveRows) }, candidates: results.map((r) => ({ name: r.name, ...r.stat, foldWins: r.foldWins })),
  recommendation: best ? { tune: best.tune, ...best.stat, avmTune: JSON.stringify(Object.fromEntries(Object.entries(best.tune).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(LIVE[k])))) } : null,
  pairs: pairStat, tracking: { forwardAreas: learn.forwardAreas, checked: learn.checked } };
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, `weekly-${day}.json`), JSON.stringify(report, null, 1));
const L = [];
L.push(`# Instant Valuation weekly learning run, ${day}`, "");
L.push(`Live model on ${report.salesScored.toLocaleString("en-GB")} unseen sales in ${report.areas} areas: typical error ${liveStat.medianError}%, ${liveStat.within10}% within 10%, ${liveStat.within5}% within 5%, bias ${liveStat.bias}%.`, "");
L.push("By type:", ...TYPES.map((t) => { const s = report.live.byType[t]; return s.n ? `- ${t.replace(/_/g, " ")}: ${s.medianError}% typical, ${s.within10}% within 10% (${s.n} sales)` : `- ${t.replace(/_/g, " ")}: no sales`; }), "");
L.push("By confidence:", ...["high", "medium", "low"].map((c) => { const s = report.live.byConfidence[c]; return s.n ? `- ${c}: ${s.medianError}% typical, ${s.within10}% within 10% (${s.n} sales)` : `- ${c}: no sales`; }), "");
L.push("Candidates tried (typical error, within 10%, area folds won of 5 on typical error / on within 10%):", ...results.map((r) => `- ${r.name}: ${r.stat.medianError}%, ${r.stat.within10}%, ${r.foldWins}/5, ${r.foldWins10 ?? "-"}/5`), "");
L.push(`Sales with a room count from energy certificates: ${roomRows.toLocaleString("en-GB")} of ${allRows.toLocaleString("en-GB")}` + (roomRows > 0.3 * allRows ? "." : " (rooms matching is tested once 30% have one)."), "");
L.push(best ? `Recommendation: switch to AVM_TUNE=${report.recommendation.avmTune} (typical error ${best.stat.medianError}%, ${best.stat.within10}% within 10%). Needs Vincent's OK.` : "Recommendation: keep the live model. No candidate beat it by enough on unseen sales.", "");
L.push(`Asking -> sold pairs matched so far: ${pairs.length} (listings checked against Land Registry: ${learn.checked}).` + (pairRows.live.length ? ` Ours at the under-offer date: ${pairStat.ours.medianError}% typical, ${pairStat.ours.within10}% within 10%. Asking price alone: ${pairStat.askingAsAValuation.medianError}% typical.` : " Pairs start arriving about 2 to 4 months after a listing goes under offer."));
if (learn.gaps && learn.gaps.n) L.push(`Median asking -> sold gap: ${(learn.gaps.medianGap * 100).toFixed(1)}%.`);
fs.writeFileSync(path.join(OUT, `weekly-${day}.md`), L.join("\n") + "\n");
fs.writeFileSync(path.join(OUT, "latest.md"), L.join("\n") + "\n");
console.log(L.join("\n"));
