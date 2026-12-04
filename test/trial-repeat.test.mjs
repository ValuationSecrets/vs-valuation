import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

function kv() { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
const HOOK = "h".repeat(40);
const NOW = Math.floor(Date.now() / 1000);
const PRODUCTS = { prod_s: "Valuation Secrets Starter", prod_i: "IEE Retainer" };
const sub = (id, created, status, trial = true, prod = "prod_s") => ({ id, created, status, trial_start: trial ? created : null, items: { data: [{ price: { id: "p", product: prod } }] } });
function fake(subs) {
  const calls = [];
  globalThis.fetch = async (u, init) => {
    const url = new URL(String(u)); const method = (init && init.method) || "GET";
    calls.push([method, url.pathname, init && init.body ? String(init.body) : ""]);
    if (url.host !== "api.stripe.com") return Response.json({});
    if (url.pathname === "/v1/customers") return Response.json({ data: [{ id: "cus_1" }] });
    if (url.pathname === "/v1/subscriptions") return Response.json({ data: subs });
    if (url.pathname.startsWith("/v1/products/")) return Response.json({ name: PRODUCTS[url.pathname.split("/").pop()] });
    if (url.pathname.startsWith("/v1/subscriptions/")) return Response.json({ id: url.pathname.split("/").pop() });
    return Response.json({ error: { message: "unexpected" } }, { status: 400 });
  };
  return calls;
}
const env = (mode) => ({ USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", GHL_WEBHOOK_SECRET: HOOK, PRICING_V2: "1", STRIPE_KEY: "rk_test_x", TRIAL_REPEAT: mode });
const hook = (e, body) => worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "X-VS-Secret": HOOK, "content-type": "application/json" }, body: JSON.stringify(body) }), e, {});
const starter = { contact_id: "cust01", email: "a@b.co", plan: "Valuation Secrets Starter", status: "trialing" };
const changes = (calls) => calls.filter((c) => c[0] !== "GET").map((c) => [c[0], c[1], c[2]]);

test("first trial goes through untouched", async () => {
  const calls = fake([sub("sub_new", NOW - 60, "trialing"), sub("sub_iee", NOW - 9e5, "canceled", true, "prod_i")]);
  const e = env("charge");
  const r = await (await hook(e, starter)).json();
  assert.equal(r.member.status, "trialing");
  assert.deepEqual(changes(calls), []);
});

test("second trial on the same email: first payment taken now (charge)", async () => {
  const calls = fake([sub("sub_new", NOW - 60, "trialing"), sub("sub_old", NOW - 9e5, "canceled")]);
  const e = env("charge");
  const r = await (await hook(e, starter)).json();
  assert.deepEqual(changes(calls), [["POST", "/v1/subscriptions/sub_new", "trial_end=now"]]);
  assert.equal(r.trialRepeat.action, "charge");
  assert.equal(r.member.status, "active");
});

test("second trial on the same email: subscription cancelled (cancel)", async () => {
  const calls = fake([sub("sub_new", NOW - 60, "trialing"), sub("sub_old", NOW - 9e5, "active")]);
  const e = env("cancel");
  const r = await (await hook(e, starter)).json();
  assert.deepEqual(changes(calls), [["DELETE", "/v1/subscriptions/sub_new", ""]]);
  assert.equal(r.member.active, false);
});

test("off unless TRIAL_REPEAT is set; old double trials are left alone", async () => {
  let calls = fake([sub("sub_new", NOW - 60, "trialing"), sub("sub_old", NOW - 9e5, "canceled")]);
  await hook(env(""), starter);
  assert.deepEqual(changes(calls), []);
  calls = fake([sub("sub_new", NOW - 3 * 86400, "trialing"), sub("sub_old", NOW - 9e5, "canceled")]);
  await hook(env("charge"), starter);
  assert.deepEqual(changes(calls), []);
});
