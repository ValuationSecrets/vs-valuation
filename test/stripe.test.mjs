import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { subPeriodEnd, pendingPlanNow } from "../worker.js";

function kv() { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
async function memberToken(env, id) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${id}.${exp}.${sig}`;
}
const END = Math.floor(Date.now() / 1000) + 20 * 86400;
function fakeStripe(state) {
  const calls = [];
  globalThis.fetch = async (u, init) => {
    const url = new URL(String(u)); const method = (init && init.method) || "GET";
    calls.push([method, url.pathname, init && init.body ? String(init.body) : url.search]);
    if (url.host !== "api.stripe.com") return new Response("{}", { status: 200 });
    if (url.pathname === "/v1/customers") return Response.json({ data: [{ id: "cus_1" }] });
    if (url.pathname === "/v1/subscriptions" && method === "GET") { if (/expand/.test(url.search)) return Response.json({ error: { code: "property_expansion_max_depth" } }, { status: 400 }); return Response.json({ data: state.subs }); }
    if (url.pathname.startsWith("/v1/products/")) { const id = url.pathname.split("/").pop(); return Response.json({ id, name: PRODUCTS[id] }); }
    if (url.pathname === "/v1/prices") return Response.json({ data: [
      { id: "price_pro_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Pro" } },
      { id: "price_inv_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Investor" } },
      { id: "price_start_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Starter" } },
      { id: "price_par_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Partner" } },
      { id: "price_iee", recurring: { interval: "month" }, product: { name: "IEE Retainer" } },
    ] });
    if (url.pathname.startsWith("/v1/subscriptions/") && method === "POST") { if (state.decline) return Response.json({ error: { code: "card_declined" } }, { status: 402 }); return Response.json({ id: url.pathname.split("/").pop() }); }
    return Response.json({ error: { message: "unexpected" } }, { status: 400 });
  };
  return calls;
}
const PRODUCTS = {};
const sub = (id, product, status = "active", price = "price_pro_m") => { const pid = "prod_" + product.replace(/\W/g, ""); PRODUCTS[pid] = product; return { id, status, created: 1, items: { data: [{ id: "si_" + id, current_period_end: END, price: { id: price, recurring: { interval: "month" }, product: pid } }] } }; };

async function setup(plan = "pro", status = "active") {
  const env = { USAGE: kv(), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), PRICING_V2: "1", STRIPE_KEY: "rk_test_x", STRIPE_PLAN_CHANGE: "1" };
  await env.USAGE.put("member:cust01", JSON.stringify({ id: "cust01", email: "a@b.co", plan, status, active: true }));
  const H = { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": await memberToken(env, "cust01"), "content-type": "application/json" };
  const post = (path, b) => worker.fetch(new Request("https://w" + path, { method: "POST", headers: H, body: JSON.stringify(b) }), env, {});
  const me = () => worker.fetch(new Request("https://w/auth/me", { headers: H }), env, {});
  return { env, post, me };
}

test("Cancel stops only the Valuation Secrets subscription at period end; access ends by itself", async () => {
  const state = { subs: [sub("sub_vs", "Valuation Secrets Pro"), sub("sub_iee", "IEE Retainer")] };
  const calls = fakeStripe(state);
  const { env, post, me } = await setup();
  let r = await post("/auth/account/cancel", { reason: "x" }); let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.account.cancelRequest.auto, true);
  assert.equal(d.account.cancelRequest.endsAt, new Date(END * 1000).toISOString());
  const posts = calls.filter((c) => c[0] === "POST" && c[1].startsWith("/v1/subscriptions/"));
  assert.deepEqual(posts.map((c) => [c[1], c[2]]), [["/v1/subscriptions/sub_vs", "cancel_at_period_end=true"]]);
  assert.equal(await env.USAGE.get("blocked:cust01"), "at:" + END * 1000);
  assert.equal((await me()).status, 200, "still has access before the end");
  // Undo turns renewal back on and clears the timed block.
  r = await post("/auth/account/cancel", { undo: true }); d = await r.json();
  assert.equal(d.account.cancelRequest, null);
  assert.ok(calls.some((c) => c[1] === "/v1/subscriptions/sub_vs" && c[2] === "cancel_at_period_end=false"));
  assert.equal(await env.USAGE.get("blocked:cust01"), null);
  // Cancel again, then the period runs out: switched off without anyone doing anything.
  await post("/auth/account/cancel", {});
  await env.USAGE.put("blocked:cust01", "at:" + (Date.now() - 1000));
  r = await me();
  assert.equal(r.status, 403);
  const m = JSON.parse(await env.USAGE.get("member:cust01"));
  assert.equal(m.status, "cancelled"); assert.equal(m.active, false); assert.ok(!m.cancelRequest); assert.ok(m.cancelled.ended);
  assert.equal(await env.USAGE.get("blocked:cust01"), "1");
});

test("A GHL update while a cancellation is pending keeps the timed block", async () => {
  fakeStripe({ subs: [sub("sub_vs", "Valuation Secrets Pro")] });
  const { env, post } = await setup();
  await post("/auth/account/cancel", {});
  env.GHL_WEBHOOK_SECRET = "w".repeat(40);
  const r = await worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "X-VS-Secret": env.GHL_WEBHOOK_SECRET, "content-type": "application/json" }, body: JSON.stringify({ contact_id: "cust01", plan: "Valuation Secrets Pro", status: "active" }) }), env, {});
  assert.equal(r.status, 200);
  assert.match(await env.USAGE.get("blocked:cust01"), /^at:\d+$/);
});

test("Upgrade swaps the price in place with proration; downgrade waits for renewal", async () => {
  const state = { subs: [sub("sub_vs", "Valuation Secrets Pro")] };
  const calls = fakeStripe(state);
  const { env, post } = await setup();
  let r = await post("/auth/account/plan", { plan: "investor" }); let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  const body = new URLSearchParams(calls.filter((c) => c[0] === "POST").pop()[2]);
  assert.equal(body.get("items[0][id]"), "si_sub_vs"); assert.equal(body.get("items[0][price]"), "price_inv_m");
  assert.equal(body.get("proration_behavior"), "always_invoice"); assert.equal(body.get("payment_behavior"), "error_if_incomplete");
  let m = JSON.parse(await env.USAGE.get("member:cust01"));
  assert.equal(m.plan, "investor"); assert.equal(m.planSource, "stripe");
  // GHL still names the old product: ignored.
  env.GHL_WEBHOOK_SECRET = "w".repeat(40);
  await worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "X-VS-Secret": env.GHL_WEBHOOK_SECRET, "content-type": "application/json" }, body: JSON.stringify({ contact_id: "cust01", plan: "Valuation Secrets Pro", status: "active" }) }), env, {});
  assert.equal(JSON.parse(await env.USAGE.get("member:cust01")).plan, "investor");
  // Downgrade to Starter: price changes for next renewal, plan stays Investor until then.
  state.subs = [sub("sub_vs", "Valuation Secrets Investor", "active", "price_inv_m")];
  r = await post("/auth/account/plan", { plan: "starter" }); d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(new URLSearchParams(calls.filter((c) => c[0] === "POST").pop()[2]).get("proration_behavior"), "none");
  assert.equal(d.account.plan, "investor"); assert.equal(d.account.pendingPlan.plan, "starter");
  m = JSON.parse(await env.USAGE.get("member:cust01"));
  assert.equal(pendingPlanNow(m, Date.now() + 30 * 86400000).plan, "starter");
  // Declined card on upgrade: plan unchanged.
  state.decline = true;
  r = await post("/auth/account/plan", { plan: "partner" });
  assert.equal(r.status, 402);
});

test("Upgrading in the Starter trial ends the trial", async () => {
  const state = { subs: [sub("sub_vs", "Valuation Secrets Starter", "trialing", "price_start_m")] };
  const calls = fakeStripe(state);
  const { post } = await setup("starter", "trialing");
  const r = await post("/auth/account/plan", { plan: "pro" });
  assert.equal(r.status, 200, await r.clone().text());
  assert.equal(new URLSearchParams(calls.filter((c) => c[0] === "POST").pop()[2]).get("trial_end"), "now");
});

test("subPeriodEnd reads old and new Stripe API shapes", () => {
  assert.equal(subPeriodEnd({ current_period_end: 100 }), 100);
  assert.equal(subPeriodEnd({ items: { data: [{ current_period_end: 200 }] } }), 200);
  assert.equal(subPeriodEnd({ status: "trialing", trial_end: 300, items: { data: [{ current_period_end: 300 }] } }), 300);
});

test("Rejoining after cancelling clears the old cancellation (on the GHL update, or at the end date)", async () => {
  const state = { subs: [sub("sub_vs", "Valuation Secrets Pro")] };
  fakeStripe(state);
  let { env, post, me } = await setup();
  env.GHL_WEBHOOK_SECRET = "h".repeat(40);
  await post("/auth/account/cancel", { reason: "x" });
  state.subs = [{ ...sub("sub_vs", "Valuation Secrets Pro"), cancel_at_period_end: true }, sub("sub_new", "Valuation Secrets Pro")];
  const r = await worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "X-VS-Secret": env.GHL_WEBHOOK_SECRET, "content-type": "application/json" }, body: JSON.stringify({ contact_id: "cust01", email: "a@b.co", plan: "Valuation Secrets Pro", status: "active" }) }), env, {});
  assert.equal(r.status, 200);
  let m = JSON.parse(await env.USAGE.get("member:cust01"));
  assert.ok(!m.cancelRequest); assert.ok(m.rejoinedAt);
  assert.equal(await env.USAGE.get("blocked:cust01"), null);
  // Missed the update: at the end date the site sees the new subscription and keeps them on.
  state.subs = [sub("sub_vs", "Valuation Secrets Pro")];
  await post("/auth/account/cancel", {});
  state.subs = [{ ...sub("sub_vs", "Valuation Secrets Pro"), cancel_at_period_end: true }, sub("sub_new2", "Valuation Secrets Pro")];
  await env.USAGE.put("blocked:cust01", "at:" + (Date.now() - 1000));
  assert.equal((await me()).status, 200);
  m = JSON.parse(await env.USAGE.get("member:cust01"));
  assert.equal(m.active, true); assert.ok(!m.cancelRequest);
});
