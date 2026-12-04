import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function kv() { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
async function memberToken(env, id) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${id}.${exp}.${sig}`;
}
const body = (i) => JSON.stringify({ draftId: "abcdefghij0123456789x" + i, property: { address: i + " Test Street", postcode: "LS6 3HN" }, strategy: "both" });

test("Equity X-Ray requests are limited to the plan's monthly allowance, then use X-Ray top-ups", async () => {
  const env = { USAGE: kv(), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), PRICING_V2: "1" };
  await env.USAGE.put("member:investarter1", JSON.stringify({ id: "investarter1", plan: "investor", status: "active", active: true }));
  const H = { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": await memberToken(env, "investarter1"), "content-type": "application/json" };
  const send = (i) => worker.fetch(new Request("https://w/xray/submit", { method: "POST", headers: H, body: body(i) }), env, {});
  for (let i = 1; i <= 3; i++) { const r = await send(i); assert.equal(r.status, 200, await r.clone().text()); }
  let r = await send(4);
  assert.equal(r.status, 429);
  const d = await r.json();
  assert.equal(d.xrayLimitReached, true); assert.equal(d.limitReached, undefined); assert.equal(d.limit, 3); assert.match(d.error, /used all 3 Equity X-Rays/);
  // An X-Ray top-up lets the 4th through, once.
  await env.USAGE.put("topup:investarter1", JSON.stringify({ grants: [{ kind: "xray", n: 1, left: 1, at: "2026-12-01", exp: "2099-01-01" }] }));
  r = await send(5); assert.equal(r.status, 200, await r.clone().text());
  r = await send(6); assert.equal(r.status, 429);
  // /auth/me reports X-Rays used.
  const me = await (await worker.fetch(new Request("https://w/auth/me", { headers: H }), env, {})).json();
  assert.equal(me.used.xray, 4); assert.equal(me.allowances.xray, 3);
});

test("Starter members can't send X-Ray requests without a top-up", async () => {
  const env = { USAGE: kv(), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), PRICING_V2: "1" };
  await env.USAGE.put("member:starter1", JSON.stringify({ id: "starter1", plan: "starter", status: "active", active: true }));
  const H = { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": await memberToken(env, "starter1"), "content-type": "application/json" };
  const r = await worker.fetch(new Request("https://w/xray/submit", { method: "POST", headers: H, body: body(1) }), env, {});
  assert.equal(r.status, 429);
  assert.match((await r.json()).error, /Investor and Partner/);
});
