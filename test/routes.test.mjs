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
    : path === "/demand" ? { status: "success", demand_rating: "Balanced market", months_of_inventory: "10.0", days_on_market: 304 }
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
  assert.ok(d.resaleValue > 0 && d.resaleValue <= d.refinanceValue);
  assert.equal(d.avm.evidence.demand.factor, 0.975, "balanced market: 2.5% off the GDV");
  const pdCalls = calls.filter((c) => c.includes("propertydata")).map((c) => new URL(c).pathname);
  assert.deepEqual([...new Set(pdCalls)].sort(), ["/demand", "/growth", "/prices-per-sqf", "/sold-prices-per-sqf", "/valuation-sale"]);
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
  assert.ok(d.resaleValue > 0 && d.resaleValue <= d.refinanceValue);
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
