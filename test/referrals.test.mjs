import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { refPct, refIsNew, refCodeClean } from "../worker.js";

function kv() { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
const HOOK = "h".repeat(40);
const ORIGIN = "https://valuationsecrets.co.uk";
async function memberToken(env, id) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${id}.${exp}.${sig}`;
}
const mkEnv = (x = {}) => ({ USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: ORIGIN, GHL_WEBHOOK_SECRET: HOOK, PRICING_V2: "1", REFERRALS: "1", ...x });
const hook = (e, body) => worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "X-VS-Secret": HOOK, "content-type": "application/json" }, body: JSON.stringify(body) }), e, {}).then((r) => r.json());
const call = (e, path, body, h = {}) => worker.fetch(new Request("https://w" + path, { method: body ? "POST" : "GET", headers: { Origin: ORIGIN, "content-type": "application/json", ...h }, body: body ? JSON.stringify(body) : undefined }), e, {});
const mem = async (e, id) => JSON.parse(await e.USAGE.get("member:" + id));

async function withReferrer(e) {
  await e.USAGE.put("member:ref001", JSON.stringify({ id: "ref001", email: "vince@x.co", name: "Vincent", plan: "pro", status: "active", active: true }));
  const r = await (await call(e, "/auth/referrals", null, { "X-Member-Token": await memberToken(e, "ref001") })).json();
  return r;
}
async function refer(e, code, id, email, plan = "Valuation Secrets Pro", status = "active") {
  const c = await (await call(e, "/ref/claim", { code, email })).json();
  assert.equal(c.ok, true);
  return hook(e, { contact_id: id, email, first_name: "Friend", plan, status });
}

test("pure rules", () => {
  assert.equal(refPct({}, 0), 0); assert.equal(refPct({}, 3), 60); assert.equal(refPct({}, 9), 100);
  assert.equal(refPct({ REF_PCT: "10", REF_MAX: "50" }, 9), 50);
  assert.equal(refIsNew(null), true);
  assert.equal(refIsNew({ history: [{ plan: "", status: "active" }] }), true);
  assert.equal(refIsNew({ history: [{ plan: "pro", status: "active" }] }), false);
  assert.equal(refCodeClean(" vince-ab12 "), "VINCEAB12");
});

test("switched off: routes hidden and hooks untouched", async () => {
  const e = mkEnv({ REFERRALS: "" });
  assert.equal((await call(e, "/ref/info?code=ABCD")).status, 404);
  await e.USAGE.put("member:ref001", JSON.stringify({ id: "ref001", email: "v@x.co", plan: "pro", status: "active", active: true }));
  const r = await (await call(e, "/auth/referrals", null, { "X-Member-Token": await memberToken(e, "ref001") })).json();
  assert.equal(r.on, false);
});

test("link, info, claim and paying friends count up to 100%", async () => {
  const e = mkEnv();
  const v = await withReferrer(e);
  assert.match(v.code, /^VINCEN[A-Z2-9]{4}$/);
  assert.equal(v.link, "https://valuationsecrets.co.uk/welcome#ref=" + v.code);
  assert.equal(v.perFriend, 20); assert.equal(v.max, 100); assert.equal(v.pct, 0);
  const info = await (await call(e, "/ref/info?code=" + v.code.toLowerCase())).json();
  assert.equal(info.name, "Vincent");
  // own email refused
  assert.equal((await call(e, "/ref/claim", { code: v.code, email: "vince@x.co" })).status, 400);
  // trial friend: linked but not counted yet
  await refer(e, v.code, "fr0001", "f1@x.co", "Valuation Secrets Starter", "trialing");
  assert.equal((await mem(e, "fr0001")).referredBy.id, "ref001");
  assert.equal((await mem(e, "ref001")).refStats.n, 0);
  // trial turns into a payment
  await hook(e, { contact_id: "fr0001", email: "f1@x.co", plan: "Valuation Secrets Starter", status: "active" });
  assert.equal((await mem(e, "ref001")).refStats.pct, 20);
  for (let i = 2; i <= 7; i++) await refer(e, v.code, "fr000" + i, `f${i}@x.co`);
  const st = (await mem(e, "ref001")).refStats;
  assert.equal(st.n, 7); assert.equal(st.pct, 100);
  // two leave: 5 paying, still 100%; a third leaves: 80%
  await hook(e, { contact_id: "fr0002", plan: "Valuation Secrets Pro", status: "cancelled" });
  await hook(e, { contact_id: "fr0003", plan: "Valuation Secrets Pro", status: "past_due" });
  assert.equal((await mem(e, "ref001")).refStats.pct, 100);
  await hook(e, { contact_id: "fr0004", plan: "Valuation Secrets Pro", status: "cancelled" });
  assert.equal((await mem(e, "ref001")).refStats.pct, 80);
  const view = await (await call(e, "/auth/referrals?fresh=1", null, { "X-Member-Token": await memberToken(e, "ref001") })).json();
  assert.equal(view.friends.length, 7);
  assert.equal(view.friends.filter((f) => f.status === "paying").length, 4);
  assert.equal(view.friends.filter((f) => f.status === "left").length, 3);
});

test("existing paying members and test members are not counted as referrals", async () => {
  const e = mkEnv();
  const v = await withReferrer(e);
  await e.USAGE.put("member:old001", JSON.stringify({ id: "old001", email: "old@x.co", plan: "pro", status: "cancelled", history: [{ plan: "pro", status: "active" }] }));
  await refer(e, v.code, "old001", "old@x.co");
  assert.equal((await mem(e, "old001")).referredBy, undefined);
  assert.equal(await e.USAGE.get("refs:ref001"), null);
});

test("Stripe: coupons made once, member discount on the plan item, friend gets one month off", async () => {
  const PRODUCTS = { prod_pro: "Valuation Secrets Pro", prod_seat: "Valuation Secrets Extra seat" };
  const coupons = new Set();
  const calls = [];
  const subs = {
    "vince@x.co": [{ id: "sub_v", status: "active", created: 1, items: { data: [{ id: "si_seat", price: { id: "price_seat", recurring: { interval: "month" }, product: "prod_seat" } }, { id: "si_v", price: { id: "price_pro_m", recurring: { interval: "month" }, product: "prod_pro" } }] } }],
    "f1@x.co": [{ id: "sub_f", status: "active", created: 2, items: { data: [{ id: "si_f", price: { id: "price_pro_m", recurring: { interval: "month" }, product: "prod_pro" } }] } }],
  };
  const emailOf = { cus_v: "vince@x.co", cus_f: "f1@x.co" };
  globalThis.fetch = async (u, init) => {
    const url = new URL(String(u)); const method = (init && init.method) || "GET";
    const body = init && init.body ? String(init.body) : "";
    calls.push([method, url.pathname, body || url.search]);
    if (url.pathname === "/v1/customers") { const em = url.searchParams.get("email"); return Response.json({ data: [{ id: Object.keys(emailOf).find((k) => emailOf[k] === em) }] }); }
    if (url.pathname === "/v1/subscriptions" && method === "GET") return Response.json({ data: subs[emailOf[url.searchParams.get("customer")]] || [] });
    if (url.pathname.startsWith("/v1/products/")) return Response.json({ name: PRODUCTS[url.pathname.split("/").pop()] });
    if (url.pathname === "/v1/prices") return Response.json({ data: [{ id: "price_pro_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Pro" } }] });
    if (url.pathname === "/v1/invoices") return Response.json({ data: [{ amount_paid: 3900 }] });
    if (url.pathname.startsWith("/v1/coupons/")) { const id = url.pathname.split("/").pop(); return coupons.has(id) ? Response.json({ id }) : Response.json({ error: { code: "resource_missing" } }, { status: 404 }); }
    if (url.pathname === "/v1/coupons") { coupons.add(new URLSearchParams(body).get("id")); return Response.json({}); }
    if (method === "POST") return Response.json({});
    return Response.json({ error: { message: "unexpected" } }, { status: 400 });
  };
  const e = mkEnv({ STRIPE_KEY: "rk_test_x" });
  const v = await withReferrer(e);
  await refer(e, v.code, "fr0001", "f1@x.co");
  const posts = calls.filter((c) => c[0] === "POST").map((c) => [c[1], decodeURIComponent(c[2])]);
  assert.ok(posts.some(([p, b]) => p === "/v1/coupons" && /id=vs-friend-20/.test(b) && /duration=once/.test(b)));
  assert.ok(posts.some(([p, b]) => p === "/v1/subscriptions/sub_f" && /discounts\[0\]\[coupon\]=vs-friend-20/.test(b)));
  assert.ok(posts.some(([p, b]) => p === "/v1/coupons" && /id=vs-ref-20/.test(b) && /duration=forever/.test(b)));
  assert.ok(posts.some(([p, b]) => p === "/v1/subscription_items/si_v" && /discounts\[0\]\[coupon\]=vs-ref-20/.test(b)));
  assert.ok(!posts.some(([p]) => p === "/v1/subscription_items/si_seat"));
  const r = await mem(e, "ref001");
  assert.deepEqual([r.refStats.pct, r.refDiscount.pct, r.refDiscount.item], [20, 20, "si_v"]);
  assert.equal((await mem(e, "fr0001")).refFriend.sub, "sub_f");
  // nothing changes: no more Stripe writes
  const n = calls.filter((c) => c[0] === "POST").length;
  await hook(e, { contact_id: "fr0001", email: "f1@x.co", plan: "Valuation Secrets Pro", status: "active" });
  assert.equal(calls.filter((c) => c[0] === "POST" && c[1].startsWith("/v1/")).length, n);
  // friend leaves: discount removed
  subs["f1@x.co"][0].status = "canceled";
  await hook(e, { contact_id: "fr0001", email: "f1@x.co", plan: "Valuation Secrets Pro", status: "cancelled" });
  const last = calls.filter((c) => c[0] === "POST" && c[1] === "/v1/subscription_items/si_v").pop();
  assert.match(decodeURIComponent(last[2]), /discounts=$/);
  assert.equal((await mem(e, "ref001")).refDiscount.pct, 0);
});

test("admin can list, resync and link by hand", async () => {
  const e = mkEnv({ ADMIN_KEY: "k".repeat(40) });
  const v = await withReferrer(e);
  await e.USAGE.put("member:fr0009", JSON.stringify({ id: "fr0009", email: "other@x.co", plan: "pro", status: "active", active: true }));
  await e.USAGE.put("memberemail:other@x.co", "fr0009");
  const A = { Authorization: "Bearer " + "k".repeat(40) };
  const l = await (await call(e, "/admin/referrals/link", { email: "other@x.co", code: v.code }, A)).json();
  assert.equal(l.stats && l.stats.pct, 20, JSON.stringify(l));
  const list = await (await call(e, "/admin/referrals", null, A)).json();
  assert.equal(list.referrers[0].paying, 1);
});
