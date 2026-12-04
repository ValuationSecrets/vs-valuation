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


test("Saved Properties: valuations are listed with report links; notes need Pro or above", async () => {
  const env = { USAGE: kv(), PROPERTYDATA_API_KEY: "x", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), AVM_ENABLED: "1", REPORT_EMAIL: "off" };
  const tok = await memberToken(env);
  const H = { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok, "content-type": "application/json" };
  const body = { postcode: "LS6 3HN", address: "1 Test Street", propertyType: "terraced_house", constructionDate: "pre_1914", internalAreaSqft: 1000, bedrooms: 3, bathrooms: 1, finishQuality: "average", outdoorSpace: "garden", parking: 0, askingPrice: "£200,000" };
  let res = await worker.fetch(new Request("https://w/pd/value", { method: "POST", headers: H, body: JSON.stringify(body) }), env, {});
  assert.equal(res.status, 200, await res.clone().text());
  // Same home again this month: no new row, report link refreshed.
  res = await worker.fetch(new Request("https://w/pd/value", { method: "POST", headers: H, body: JSON.stringify(body) }), env, {});
  assert.equal(res.status, 200);
  res = await worker.fetch(new Request("https://w/pd/saved", { headers: H }), env, {});
  const d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.equal(d.items.length, 1);
  const it = d.items[0];
  assert.equal(it.address, "1 Test Street"); assert.equal(it.postcode, "LS6 3HN"); assert.equal(it.asking, 200000);
  assert.ok(it.saleValue > 0 && it.type === "terraced_house" && it.beds === 3);
  assert.match(it.reportUrl, /^https:\/\/w\/report\/[a-f0-9]{20}\.pdf\?k=/);
  assert.equal(it.report, undefined, "raw report id is not sent");
  assert.equal(d.deals, false, "no plan: no notes");
  res = await worker.fetch(new Request("https://w/pd/saved", { method: "POST", headers: H, body: JSON.stringify({ key: it.key, note: "Nice" }) }), env, {});
  assert.equal(res.status, 403);
  // Pro member: note, stage and star are saved and kept when the same home is valued again.
  await env.USAGE.put("member:member1", JSON.stringify({ id: "member1", plan: "pro", status: "active", active: true }));
  res = await worker.fetch(new Request("https://w/pd/saved", { method: "POST", headers: H, body: JSON.stringify({ key: it.key, note: "Offer at <b>190k</b>", stage: "offer", star: true }) }), env, {});
  const u = await res.json();
  assert.equal(res.status, 200, JSON.stringify(u));
  assert.deepEqual(u.item, { key: it.key, note: "Offer at b190k/b", stage: "offer", star: true });
  res = await worker.fetch(new Request("https://w/pd/saved", { method: "POST", headers: H, body: JSON.stringify({ key: it.key, stage: "nonsense" }) }), env, {});
  assert.equal(res.status, 400);
  await worker.fetch(new Request("https://w/pd/value", { method: "POST", headers: H, body: JSON.stringify(body) }), env, {});
  const after = (await (await worker.fetch(new Request("https://w/pd/saved", { headers: H }), env, {})).json()).items[0];
  assert.equal(after.stage, "offer"); assert.equal(after.star, true); assert.equal(after.at, it.at);
  // Remove from the list.
  res = await worker.fetch(new Request("https://w/pd/saved", { method: "POST", headers: H, body: JSON.stringify({ key: it.key, remove: true }) }), env, {});
  assert.equal(res.status, 200);
  assert.equal((await (await worker.fetch(new Request("https://w/pd/saved", { headers: H }), env, {})).json()).items.length, 0);
});
