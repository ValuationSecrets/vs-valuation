import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function kv() { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
const HOOK = "h".repeat(40);
const state = { status: "incomplete" };
globalThis.fetch = async (u, init) => {
  const url = new URL(String(u));
  if (url.host !== "api.stripe.com") return Response.json({});
  if (url.pathname === "/v1/customers") return Response.json({ data: [{ id: "cus_1" }] });
  if (url.pathname === "/v1/subscriptions") return Response.json({ data: [{ id: "sub_1", status: state.status, created: 5, items: { data: [{ id: "si_1", price: { id: "p", product: "prod_pro" } }] } }] });
  if (url.pathname.startsWith("/v1/products/")) return Response.json({ name: "Valuation Secrets Pro" });
  return Response.json({});
};
const env = () => ({ USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", GHL_WEBHOOK_SECRET: HOOK, PRICING_V2: "1", STRIPE_KEY: "rk_test_x" });
const hook = (e, body) => worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "X-VS-Secret": HOOK, "content-type": "application/json" }, body: JSON.stringify(body) }), e, {}).then((r) => r.json());
const body = { contact_id: "cust01", email: "a@b.co", plan: "Valuation Secrets Pro", status: "incomplete" };

test("incomplete from GHL but Stripe already active: member switched on", async () => {
  state.status = "active";
  const e = env();
  const r = await hook(e, body);
  assert.equal(r.member.status, "active");
  assert.equal(r.member.active, true);
  assert.equal(await e.USAGE.get("incpend:cust01"), null);
});

test("still incomplete in Stripe: kept off, then the cron switches them on once paid", async () => {
  state.status = "incomplete";
  const e = env();
  const r = await hook(e, body);
  assert.equal(r.member.active, false);
  assert.equal(await e.USAGE.get("incpend:cust01"), "1");
  const waits = [];
  await worker.scheduled({}, e, { waitUntil: (p) => waits.push(p) }); await Promise.all(waits);
  assert.equal(JSON.parse(await e.USAGE.get("member:cust01")).status, "incomplete");
  state.status = "active";
  const w2 = [];
  await worker.scheduled({}, e, { waitUntil: (p) => w2.push(p) }); await Promise.all(w2);
  const m = JSON.parse(await e.USAGE.get("member:cust01"));
  assert.equal(m.status, "active"); assert.equal(m.active, true); assert.ok(m.incompleteFixed);
  assert.equal(await e.USAGE.get("incpend:cust01"), null);
});
