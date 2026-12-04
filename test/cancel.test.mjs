import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
async function memberToken(env, id) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${id}.${exp}.${sig}`;
}

test("Cancel membership: request is saved, tagged in GHL, can be undone; PAP members can't cancel", async () => {
  const calls = [];
  globalThis.fetch = async (u, init) => { calls.push([init && init.method, String(u), init && init.body]); return new Response("{}", { status: 200 }); };
  const env = { USAGE: kv(), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), PRICING_V2: "1", GHL_API_TOKEN: "t" };
  await env.USAGE.put("member:cust01", JSON.stringify({ id: "cust01", email: "a@b.co", plan: "pro", status: "active", active: true }));
  const H = { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": await memberToken(env, "cust01"), "content-type": "application/json" };
  const post = (b) => worker.fetch(new Request("https://w/auth/account/cancel", { method: "POST", headers: H, body: JSON.stringify(b) }), env, {});
  let r = await post({ reason: "Too busy" });
  let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.ok(d.account.cancelRequest && d.account.cancelRequest.at);
  assert.equal(d.account.cancelRequest.reason, undefined, "reason not echoed");
  const saved = JSON.parse(await env.USAGE.get("member:cust01"));
  assert.equal(saved.cancelRequest.reason, "Too busy");
  assert.ok(calls.some(([m, u, b]) => m === "POST" && /\/contacts\/cust01\/tags/.test(u) && /vs-cancel-request/.test(b)));
  // Membership stays active until the team cancels in GHL.
  assert.equal(saved.active, true);
  r = await post({ undo: true }); d = await r.json();
  assert.equal(d.account.cancelRequest, null);
  assert.ok(calls.some(([m, u]) => m === "DELETE" && /\/contacts\/cust01\/tags/.test(u)));
  await env.USAGE.put("member:cust01", JSON.stringify({ id: "cust01", plan: "partner", status: "pap", active: true, pap: { until: "2099-01-01" } }));
  r = await post({});
  assert.equal(r.status, 400);
});
