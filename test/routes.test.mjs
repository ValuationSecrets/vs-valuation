import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }), _m: m }; }
const sold = Array.from({ length: 60 }, (_, i) => ({ date: `2026-${String(1 + (i % 11)).padStart(2, "0")}-15`, address: `${i} A Road`, price: 200000 + (i % 7) * 15000, sqf: 900 + (i % 5) * 50, type: "Terraced", distance: "0.2 mi" }));
const calls = [];
globalThis.fetch = async (u) => {
  calls.push(String(u));
  const path = new URL(String(u)).pathname;
  const body = path === "/sold-prices-per-sqf" ? { status: "success", data: { raw_data: sold } }
    : path === "/prices-per-sqf" ? { status: "success", data: { raw_data: Array.from({ length: 8 }, () => ({ type: "Terraced", price_per_sqf: 260 })) } }
    : path === "/growth" ? { status: "success", data: [["Dec 2020", 180000], ["Dec 2026", 230000]] }
    : path === "/sourced-properties" ? { status: "success", properties: [{ type_standardised: "Terraced house", sqf: 1000, reduced_by: "12.5", distance_to: "0.3", sstc: 0 }] }
    : path === "/valuation-sale" ? { status: "success", result: { estimate: 240000, margin: 18000, confidence: "high" } }
    : { status: "error" };
  return new Response(JSON.stringify(body), { status: 200 });
};

async function memberToken(env) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`member1.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `member1.${exp}.${sig}`;
}

test("/pd/value adds the three AVM values when switched on", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), AVM_ENABLED: "1" };
  const tok = await memberToken(env);
  const req = new Request("https://w/pd/value", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok, "content-type": "application/json" },
    body: JSON.stringify({ postcode: "LS6 3HN", propertyType: "terraced_house", constructionDate: "pre_1914", internalAreaSqft: 1000, bedrooms: 3, bathrooms: 1, finishQuality: "average", outdoorSpace: "garden", parking: 0 }) });
  const res = await worker.fetch(req, env, {});
  const d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.equal(d.saleValue, 240000, "as-is stays PropertyData until AVM_ASIS=1");
  assert.ok(d.avm && d.avm.ok, JSON.stringify(d.avm));
  assert.ok(d.resaleValue > 0 && d.avm.evidence.resaleMarket && typeof d.avm.evidence.resaleMarket.factor === "number");
  const pdCalls = calls.filter((c) => c.includes("propertydata")).map((c) => new URL(c).pathname);
  assert.deepEqual([...new Set(pdCalls)].sort(), ["/growth", "/prices-per-sqf", "/sold-prices-per-sqf", "/sourced-properties", "/valuation-sale"]);
  const logged = [...env.USAGE._m.keys()].filter((k) => k.startsWith("vlog:"));
  assert.equal(logged.length, 1, "each new valuation is logged for the Admin Dashboard");
  const v = JSON.parse(env.USAGE._m.get(logged[0]));
  assert.equal(v.member, "member1"); assert.equal(v.postcode, "LS6 3HN"); assert.equal(v.saleValue, 240000); assert.equal(v.resaleValue, d.resaleValue);
});

test("/pd/value with AVM_V2=1 still returns the three values (v2 sets the level)", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), AVM_ENABLED: "1", AVM_V2: "1" };
  const tok = await memberToken(env);
  const req = new Request("https://w/pd/value", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok, "content-type": "application/json" },
    body: JSON.stringify({ postcode: "LS6 3HN", address: "1 Test Street", propertyType: "terraced_house", constructionDate: "pre_1914", internalAreaSqft: 1000, bedrooms: 3, bathrooms: 1, finishQuality: "average", outdoorSpace: "garden", parking: 0 }) });
  const res = await worker.fetch(req, env, {});
  const d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.ok(d.avm && d.avm.ok, JSON.stringify(d.avm));
  assert.ok(d.avm.evidence.v2 && d.avm.evidence.v2.factor > 0, JSON.stringify(d.avm.evidence));
  assert.ok(d.resaleValue > 0);
});

test("/pd/value with AVM_ASKING=1 blends in the asking price", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), AVM_ENABLED: "1", AVM_ASKING: "1" };
  const tok = await memberToken(env);
  const body = { postcode: "LS6 3HN", address: "1 Test Street", propertyType: "terraced_house", constructionDate: "pre_1914", internalAreaSqft: 1000, bedrooms: 3, bathrooms: 1, finishQuality: "average", outdoorSpace: "garden", parking: 0 };
  const call = async (b) => (await worker.fetch(new Request("https://w/pd/value", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok, "content-type": "application/json" }, body: JSON.stringify(b) }), env, {})).json();
  const plain = await call(body);
  const asked = await call({ ...body, askingPrice: "£" + Math.round(plain.avm.asIsValue * 1.2).toLocaleString("en-GB") });
  assert.equal(asked.askingPrice, Math.round(plain.avm.asIsValue * 1.2));
  assert.equal(asked.avm.evidence.asking.used, true, JSON.stringify(asked.avm.evidence.asking));
  assert.ok(asked.avm.asIsValue > plain.avm.asIsValue);
  assert.ok(asked.resaleValue > plain.resaleValue);
});

test("/pd/listing-read needs a member and at least one screenshot", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x", ANTHROPIC_API_KEY: "k", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40) };
  let res = await worker.fetch(new Request("https://w/pd/listing-read", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk" }, body: "{}" }), env, {});
  assert.ok(res.status === 401 || res.status === 403);
  const tok = await memberToken(env);
  res = await worker.fetch(new Request("https://w/pd/listing-read", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok }, body: JSON.stringify({ images: [] }) }), env, {});
  assert.equal(res.status, 400);
});

test("/avm-test is off unless AVM_TEST_OPEN=1, and returns no addresses", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x" };
  let res = await worker.fetch(new Request("https://w/avm-test?postcode=LS6 3HN"), env, {});
  assert.equal(res.status, 404);
  env.AVM_TEST_OPEN = "1";
  res = await worker.fetch(new Request("https://w/avm-test?postcode=LS6%203HN"), env, {});
  const d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.ok(d.summary.valued > 0);
  assert.ok(!JSON.stringify(d).includes("A Road"));
  res = await worker.fetch(new Request("https://w/avm-test/summary"), env, {});
  const s = await res.json();
  assert.equal(s.areas.length, 1);
});

test("/pd/value makes a signed PDF report and emails it to the member once", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), AVM_ENABLED: "1", GHL_API_TOKEN: "pit", REPORT_BCC: "boss@example.com" };
  env.USAGE._m.set("member:member1", JSON.stringify({ id: "member1", email: "m@example.com", plan: "pro", status: "active" }));
  const tok = await memberToken(env);
  const body = JSON.stringify({ postcode: "LS6 3HN", address: "10 Bennett Road", propertyType: "terraced_house", constructionDate: "pre_1914", internalAreaSqft: 1000, bedrooms: 3, bathrooms: 1, finishQuality: "average", outdoorSpace: "garden", parking: 0 });
  const value = async () => (await worker.fetch(new Request("https://w/pd/value", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok, "content-type": "application/json" }, body }), env, {})).json();
  const before = calls.length;
  const d = await value();
  assert.ok(d.report && d.report.url.startsWith("https://w/report/") && d.report.emailing, JSON.stringify(d.report));
  const ghlSends = calls.slice(before).filter((c) => c.includes("/conversations/messages"));
  assert.equal(ghlSends.length, 1);
  // The PDF opens with the signed link, not without it.
  const pdf = await worker.fetch(new Request(d.report.downloadUrl), env, {});
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("Content-Type"), "application/pdf");
  assert.match(pdf.headers.get("Content-Disposition"), /^attachment; filename="Valuation-report-LS63HN\.pdf"/);
  const bytes = new Uint8Array(await pdf.arrayBuffer());
  assert.equal(String.fromCharCode(...bytes.slice(0, 5)), "%PDF-");
  const bad = await worker.fetch(new Request(d.report.url.replace(/k=.*/, "k=" + "0".repeat(32))), env, {});
  assert.equal(bad.status, 403);
  // The same valuation again the same day: a new report link, but no second email.
  const d2 = await value();
  assert.ok(d2.report && !d2.report.emailing);
  assert.equal(calls.slice(before).filter((c) => c.includes("/conversations/messages")).length, 1);
});

test("/pd/value: improving the same home (refineOf) is free, same address only, up to 3 times, and replaces it on the list", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40) };
  const tok = await memberToken(env);
  const month = new Date().toISOString().slice(0, 7);
  const go = async (extra) => { const res = await worker.fetch(new Request("https://w/pd/value", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok, "content-type": "application/json" },
    body: JSON.stringify({ postcode: "LS6 3HN", address: "1 Test Street", propertyType: "terraced_house", constructionDate: "pre_1914", internalAreaSqft: 1000, bedrooms: 3, bathrooms: 1, finishQuality: "average", outdoorSpace: "garden", parking: 0, ...extra }) }), env, {}); return [res.status, await res.json()]; };
  const usedNow = async () => parseInt((await env.USAGE.get(`pdv:${month}:member1`)) || "0", 10);
  const list = async () => JSON.parse(await env.USAGE.get("pdrecent:member1"));
  let [st, d] = await go({});
  assert.equal(st, 200); assert.equal(await usedNow(), 1);
  let key = (await list())[0].key;
  for (let i = 1; i <= 3; i++) {
    [st, d] = await go({ refineOf: key, internalAreaSqft: 1000 + i * 10, finishQuality: "below_average" });
    assert.equal(st, 200); assert.equal(await usedNow(), 1, "refine " + i + " is free"); assert.equal(d.refine.left, 3 - i);
    const L = await list(); assert.equal(L.length, 1, "replaces the earlier valuation"); assert.equal(L[0].refines, i);
    key = L[0].key;
  }
  [st, d] = await go({ refineOf: key, internalAreaSqft: 1100 });
  assert.equal(await usedNow(), 2, "a 4th change counts as a new valuation"); assert.equal(d.refine.refused, true);
  key = (await list())[0].key;
  [st, d] = await go({ refineOf: key, address: "2 Other Street", internalAreaSqft: 1200 });
  assert.equal(d.refine && d.refine.refused || st === 429, true, "a different address is never free: " + st + " " + JSON.stringify(d.refine));
  assert.ok(st === 429 || (await usedNow()) === 3);
});
