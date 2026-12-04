import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { seatOverlay, storable, monthlyValue, setPricing, cleanEnquiry } from "../worker.js";

function kv() { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
async function memberToken(env, id) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${id}.${exp}.${sig}`;
}
const END = Math.floor(Date.now() / 1000) + 20 * 86400;
const PRODUCTS = { prod_inv: "Valuation Secrets Investor", prod_par: "Valuation Secrets Partner", prod_pro: "Valuation Secrets Pro", prod_seat: "Valuation Secrets Extra seat" };
function fake(state) {
  const calls = [];
  let n = 0;
  globalThis.fetch = async (u, init) => {
    const url = new URL(String(u)); const method = (init && init.method) || "GET";
    const body = init && init.body ? String(init.body) : url.search;
    calls.push([method, url.host, url.pathname, body]);
    if (url.host.includes("leadconnectorhq")) {
      if (url.pathname === "/contacts/upsert") { const b = JSON.parse(body); return Response.json({ contact: { id: state.ghlIds && state.ghlIds[b.email] ? state.ghlIds[b.email] : "ghl" + String(++n).padStart(4, "0") } }); }
      return Response.json({});
    }
    if (url.host !== "api.stripe.com") return Response.json({});
    if (state.decline && method !== "GET") return Response.json({ error: { code: "card_declined" } }, { status: 402 });
    if (url.pathname === "/v1/customers") return Response.json({ data: [{ id: "cus_1" }] });
    if (url.pathname === "/v1/subscriptions" && method === "GET") return Response.json({ data: state.subs });
    if (url.pathname.startsWith("/v1/products/")) { const id = url.pathname.split("/").pop(); return Response.json({ id, name: PRODUCTS[id] }); }
    if (url.pathname === "/v1/prices") return Response.json({ data: [
      { id: "price_inv_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Investor" } },
      { id: "price_pro_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Pro" } },
      { id: "price_par_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Partner" } },
      { id: "price_seat_m", recurring: { interval: "month" }, product: { name: "Valuation Secrets Extra seat" } },
      { id: "price_seat_y", recurring: { interval: "year" }, product: { name: "Valuation Secrets Extra seat" } },
    ] });
    if (url.pathname === "/v1/subscription_items" && method === "POST") {
      const p = new URLSearchParams(body);
      state.subs[0].items.data.push({ id: "si_seat", quantity: Number(p.get("quantity")), price: { id: p.get("price"), recurring: { interval: "month" }, product: "prod_seat" } });
      return Response.json({ id: "si_seat" });
    }
    if (url.pathname.startsWith("/v1/subscription_items/")) {
      const it = state.subs[0].items.data.find((x) => x.id === url.pathname.split("/").pop());
      if (method === "DELETE") state.subs[0].items.data = state.subs[0].items.data.filter((x) => x !== it);
      else it.quantity = Number(new URLSearchParams(body).get("quantity"));
      return Response.json({ id: it.id });
    }
    if (url.pathname.startsWith("/v1/subscriptions/") && method === "POST") return Response.json({ id: url.pathname.split("/").pop() });
    return Response.json({ error: { message: "unexpected " + url.pathname } }, { status: 400 });
  };
  return calls;
}
const sub = (plan = "inv") => ({ id: "sub_vs", status: "active", created: 1, current_period_end: END, items: { data: [{ id: "si_plan", quantity: 1, current_period_end: END, price: { id: `price_${plan}_m`, recurring: { interval: "month" }, product: "prod_" + plan } }] } });

async function setup(plan = "investor", extra = {}) {
  const env = { USAGE: kv(), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), PRICING_V2: "1", STRIPE_KEY: "rk_test_x", STRIPE_PLAN_CHANGE: "1", GHL_API_TOKEN: "t", SEATS: "1", ...extra };
  await env.USAGE.put("member:owner01", JSON.stringify({ id: "owner01", email: "owner@co.uk", name: "Olive Owner", plan, status: "active", active: true }));
  await env.USAGE.put("memberemail:owner@co.uk", "owner01");
  const as = async (id) => {
    const H = { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": await memberToken(env, id), "content-type": "application/json" };
    return {
      post: (path, b) => worker.fetch(new Request("https://w" + path, { method: "POST", headers: H, body: JSON.stringify(b) }), env, {}),
      get: (path) => worker.fetch(new Request("https://w" + path, { headers: H }), env, {}),
    };
  };
  return { env, owner: await as("owner01"), as };
}
const month = () => new Date().toISOString().slice(0, 7);

test("Owner adds a seat: charged in Stripe, account made in GHL, invite sent, allowance shared", async () => {
  const state = { subs: [sub()] };
  const calls = fake(state);
  const { env, owner, as } = await setup();
  let r = await owner.post("/auth/account/seats", { email: "Team@Co.uk", name: "Tom Team" }); let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.sent, true);
  assert.equal(d.account.seats.list.length, 1);
  assert.equal(d.account.seats.max, 4);
  assert.equal(d.account.seats.price, 15);
  const add = calls.find((c) => c[2] === "/v1/subscription_items");
  assert.ok(add, "seat item created");
  const p = new URLSearchParams(add[3]);
  assert.equal(p.get("price"), "price_seat_m"); assert.equal(p.get("quantity"), "1"); assert.equal(p.get("proration_behavior"), "always_invoice");
  const sid = d.account.seats.list[0].id;
  const raw = JSON.parse(await env.USAGE.get("member:" + sid));
  assert.equal(raw.plan, ""); assert.equal(raw.status, "seat"); assert.equal(raw.seatOf, "owner01"); assert.equal(raw.email, "team@co.uk");
  assert.equal(await env.USAGE.get("seatof:" + sid), "owner01");
  assert.ok(calls.some((c) => c[1].includes("leadconnectorhq") && c[2] === `/contacts/${sid}/tags` && c[0] === "POST" && /vs-account-setup/.test(c[3])), "Create your account email");
  // The seat holder sees the owner's plan, shares its usage and can't upgrade on their own.
  await env.USAGE.put(`pdv:${month()}:owner01`, "12");
  const seat = await as(sid);
  r = await seat.get("/auth/me"); d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.member.plan, "investor"); assert.equal(d.member.planName, "Investor"); assert.equal(d.team, true);
  assert.equal(d.member.seat.ownerName, "Olive Owner");
  assert.equal(d.allowances.valuations, 50); assert.equal(d.used.valuations, 12); assert.equal(d.upgrade, null);
  // Their own account page has no seats card and no cancel.
  r = await seat.get("/auth/account"); d = await r.json();
  assert.equal(d.account.seats, null); assert.equal(d.account.brandAllowed, false);
  r = await seat.post("/auth/account/cancel", {}); assert.equal(r.status, 400);
  r = await seat.post("/auth/account/seats", { email: "x@y.co", name: "X" }); assert.equal(r.status, 403);
  // Valuations used by the seat count against the owner's allowance.
  await env.USAGE.put(`pdv:${month()}:owner01`, "50");
  r = await seat.get("/pd/status"); d = await r.json();
  assert.equal(d.limit, 50); assert.equal(d.used, 50); assert.equal(d.left, 0); assert.equal(d.team, true);
});

test("Second seat raises the quantity; the limit sends bigger teams to Enterprise", async () => {
  const state = { subs: [sub()] };
  const calls = fake(state);
  const { owner } = await setup("investor", { SEAT_MAX_INVESTOR: "2" });
  assert.equal((await owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" })).status, 200);
  const r2 = await owner.post("/auth/account/seats", { email: "b@co.uk", name: "B" });
  assert.equal(r2.status, 200);
  const upd = calls.filter((c) => c[2] === "/v1/subscription_items/si_seat");
  assert.equal(new URLSearchParams(upd[0][3]).get("quantity"), "2");
  const r3 = await owner.post("/auth/account/seats", { email: "c@co.uk", name: "C" }); const d3 = await r3.json();
  assert.equal(r3.status, 400); assert.equal(d3.enterprise, true); assert.match(d3.error, /up to 2 extra seats/);
  const dup = await owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" });
  assert.equal(dup.status, 400, "over the limit check comes first");
});

test("Declined card adds nothing; paying members and Pro owners can't be seats", async () => {
  const state = { subs: [sub()], decline: true };
  fake(state);
  const { env, owner } = await setup();
  let r = await owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" });
  assert.equal(r.status, 402);
  assert.equal(JSON.parse(await env.USAGE.get("member:owner01")).seats, undefined);
  state.decline = false;
  await env.USAGE.put("member:paid01", JSON.stringify({ id: "paid01", email: "paid@co.uk", plan: "pro", status: "active", active: true }));
  await env.USAGE.put("memberemail:paid@co.uk", "paid01");
  r = await owner.post("/auth/account/seats", { email: "paid@co.uk", name: "P" });
  assert.equal(r.status, 409);
  r = await owner.post("/auth/account/seats", { email: "owner@co.uk", name: "Me" });
  assert.equal(r.status, 400);
  const pro = await setup("pro");
  r = await pro.owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" });
  assert.equal(r.status, 400);
  r = await pro.owner.get("/auth/account"); assert.equal((await r.json()).account.seats, null);
});

test("Seats are off unless SEATS=1", async () => {
  fake({ subs: [sub()] });
  const { owner } = await setup("investor", { SEATS: "" });
  assert.equal((await owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" })).status, 404);
  assert.equal((await (await owner.get("/auth/account")).json()).account.seats, null);
});

test("Removing a seat lowers billing with no refund and ends their access straight away", async () => {
  const state = { subs: [sub()] };
  const calls = fake(state);
  const { env, owner, as } = await setup();
  const d = await (await owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" })).json();
  const sid = d.account.seats.list[0].id;
  const seat = await as(sid);
  assert.equal((await seat.get("/auth/me")).status, 200);
  const r = await owner.post("/auth/account/seats/remove", { id: sid }); const d2 = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d2));
  assert.equal(d2.account.seats.list.length, 0);
  const del = calls.find((c) => c[0] === "DELETE" && c[2] === "/v1/subscription_items/si_seat");
  assert.ok(del); assert.equal(new URLSearchParams(del[3]).get("proration_behavior"), "none");
  assert.equal((await seat.get("/auth/me")).status, 403);
  const raw = JSON.parse(await env.USAGE.get("member:" + sid));
  assert.equal(raw.status, "seat_removed"); assert.equal(raw.seatOf, null); assert.equal(raw.active, false);
  assert.equal(await env.USAGE.get("seatof:" + sid), null);
});

test("When the owner's membership ends, the team's access ends too", async () => {
  fake({ subs: [sub()] });
  const { env, owner, as } = await setup();
  const sid = (await (await owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" })).json()).account.seats.list[0].id;
  const seat = await as(sid);
  const o = JSON.parse(await env.USAGE.get("member:owner01"));
  await env.USAGE.put("member:owner01", JSON.stringify({ ...o, cancelRequest: { at: "x", endsAt: new Date(Date.now() - 1000).toISOString() } }));
  let r = await seat.get("/auth/me"); assert.equal(r.status, 403); assert.match((await r.json()).error, /Olive Owner/);
  await env.USAGE.put("member:owner01", JSON.stringify({ ...o, status: "cancelled", active: false }));
  r = await seat.get("/auth/me"); assert.equal(r.status, 403);
  await env.USAGE.put("member:owner01", JSON.stringify(o));
  r = await seat.get("/auth/me"); assert.equal(r.status, 200, "back when the owner is active again");
});

test("Owner can't move to a plan with fewer seats than they have", async () => {
  fake({ subs: [sub("par")] });
  const { owner } = await setup("partner");
  for (const e of ["a", "b", "c", "d", "e"]) assert.equal((await owner.post("/auth/account/seats", { email: e + "@co.uk", name: e })).status, 200);
  let r = await owner.post("/auth/account/plan", { plan: "investor" }); let d = await r.json();
  assert.equal(r.status, 400); assert.match(d.error, /5 extra seats/);
  r = await owner.post("/auth/account/plan", { plan: "pro" }); d = await r.json();
  assert.equal(r.status, 400); assert.match(d.error, /allows none/);
});

test("Plan change still finds the plan item when a seat item sits first", async () => {
  const s = sub("inv");
  s.items.data.unshift({ id: "si_seat", quantity: 2, price: { id: "price_seat_m", recurring: { interval: "month" }, product: "prod_seat" } });
  const calls = fake({ subs: [s] });
  const { owner } = await setup("investor");
  const r = await owner.post("/auth/account/plan", { plan: "partner" });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const post = calls.find((c) => c[2] === "/v1/subscriptions/sub_vs" && c[0] === "POST");
  assert.equal(new URLSearchParams(post[3]).get("items[0][id]"), "si_plan");
});

test("A seat holder who buys their own plan leaves the team", async () => {
  fake({ subs: [sub()] });
  const { env, owner } = await setup("investor", { GHL_WEBHOOK_SECRET: "w".repeat(40) });
  const sid = (await (await owner.post("/auth/account/seats", { email: "a@co.uk", name: "A" })).json()).account.seats.list[0].id;
  const r = await worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "X-VS-Secret": "w".repeat(40), "content-type": "application/json" }, body: JSON.stringify({ contact_id: sid, plan: "Valuation Secrets Pro", status: "active", email: "a@co.uk" }) }), env, {});
  assert.equal(r.status, 200);
  const raw = JSON.parse(await env.USAGE.get("member:" + sid));
  assert.equal(raw.plan, "pro"); assert.equal(raw.active, true); assert.equal(raw.seatOf, null);
  assert.equal((JSON.parse(await env.USAGE.get("member:owner01")).seats || []).length, 0);
});

test("Seat helpers: overlay, storage and revenue", () => {
  setPricing({ PRICING_V2: "1" });
  const owner = { id: "o", plan: "partner", status: "active", active: true, seats: [{ id: "s" }], name: "O" };
  assert.equal(seatOverlay({ id: "s", seatOf: "o" }, owner).plan, "partner");
  assert.equal(seatOverlay({ id: "x", seatOf: "o" }, owner).active, false, "not listed");
  assert.equal(seatOverlay({ id: "s", seatOf: "o" }, { ...owner, plan: "pro" }).active, false);
  assert.equal(seatOverlay({ id: "s", seatOf: "o" }, { ...owner, status: "pap" }).active, false);
  assert.deepEqual(storable({ id: "s", seatOf: "o", plan: "partner", status: "seat", seat: {} }), { id: "s", seatOf: "o", plan: "", status: "seat", active: true });
  assert.equal(monthlyValue({ ...owner, seats: [{}, {}] }), 197 + 30);
  assert.equal(monthlyValue({ id: "s", plan: "", status: "seat", active: true }), 0);
});

test("Enterprise enquiry: checked, saved, sent to GHL with a note and tag", async () => {
  const calls = fake({ subs: [] });
  const env = { USAGE: kv(), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", GHL_API_TOKEN: "t", ADMIN_KEY: "k".repeat(32) };
  const post = (b, h = {}) => worker.fetch(new Request("https://w/enterprise/enquiry", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "content-type": "application/json", ...h }, body: JSON.stringify(b) }), env, {});
  let r = await post({ name: "Ann", email: "bad" }); assert.equal(r.status, 400);
  r = await post({ name: "Ann", email: "ann@big.co.uk" }); assert.match((await r.json()).error, /company/);
  r = await post({ name: "Ann", email: "ann@big.co.uk", company: "Big Lettings", size: "26-50", needs: "40 negotiators\nWhite label", call: true, phone: "07700 900123" });
  assert.equal(r.status, 200);
  const keys = [...env.USAGE.m.keys()].filter((k) => k.startsWith("entq:"));
  assert.equal(keys.length, 1);
  const rec = JSON.parse(env.USAGE.m.get(keys[0]));
  assert.equal(rec.company, "Big Lettings"); assert.equal(rec.call, true); assert.equal(rec.size, "26-50"); assert.ok(rec.ghl);
  assert.ok(calls.some((c) => c[2] === `/contacts/${rec.ghl}/notes` && /40 negotiators/.test(c[3]) && /Wants a call: yes/.test(c[3])));
  assert.ok(calls.some((c) => c[2] === `/contacts/${rec.ghl}/tags` && c[0] === "POST" && /vs-enterprise-enquiry/.test(c[3])));
  // Honeypot: looks fine to a bot, saves nothing.
  r = await post({ name: "Bot", email: "b@b.co", company: "x", website: "http://spam" });
  assert.equal(r.status, 200);
  assert.equal([...env.USAGE.m.keys()].filter((k) => k.startsWith("entq:")).length, 1);
  // Wrong origin refused.
  r = await worker.fetch(new Request("https://w/enterprise/enquiry", { method: "POST", headers: { Origin: "https://evil.example" }, body: "{}" }), env, {});
  assert.equal(r.status, 403);
  // Admin list.
  r = await worker.fetch(new Request("https://w/admin/enquiries", { headers: { Origin: "https://valuationsecrets.co.uk", Authorization: "Bearer " + "k".repeat(32) } }), env, {});
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d)); assert.equal(d.enquiries.length, 1); assert.equal(d.enquiries[0].name, "Ann");
  assert.equal(cleanEnquiry({ name: "a", email: "a@b.co", company: "c", phone: "call me" }).error, "Please check the phone number.");
});
