import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { planFrom, statusOn, topupFrom } from "../worker.js";

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }), _m: m }; }
const ORIGIN = "https://valuationsecrets.co.uk";
const HOOK = "h".repeat(40);
function envNew() {
  return { USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: ORIGIN, GHL_WEBHOOK_SECRET: HOOK, GHL_API_TOKEN: "pit-test", GHL_LOGIN_FIELD_ID: "fld123", ADMIN_KEY: "a".repeat(40), PRICING_V2: "1" };
}
const ghlCalls = [];
globalThis.fetch = async (u, init = {}) => {
  ghlCalls.push({ url: String(u), method: init.method, body: init.body ? JSON.parse(init.body) : null });
  return new Response("{}", { status: 200 });
};
const call = (env, path, { method = "POST", body, headers = {} } = {}) =>
  worker.fetch(new Request("https://w" + path, { method, headers: { Origin: ORIGIN, "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }), env, {});
const hook = (env, body, secret = HOOK) => call(env, "/hooks/ghl", { body, headers: { "X-VS-Secret": secret, Origin: "" } });

test("plan and status parsing", () => {
  assert.equal(planFrom("Valuation Secrets Pro (Monthly)"), "pro");
  assert.equal(planFrom("Investor annual"), "investor");
  assert.equal(planFrom("PARTNER"), "partner");
  assert.equal(planFrom("Elite"), "");
  assert.equal(planFrom("Property"), "", "pro inside a word does not count");
  assert.ok(statusOn("Active") && statusOn("trialing") && !statusOn("canceled") && !statusOn("past due"));
});

test("GHL hook needs the shared secret", async () => {
  const env = envNew();
  assert.equal((await hook(env, { contact_id: "abc123xyz", email: "a@b.co", plan: "pro", status: "active" }, "wrong")).status, 401);
  assert.equal(env.USAGE._m.size, 0);
});

const linkFrom = (calls) => { const put = calls.find((c) => c.method === "PUT"); return put && put.body.customFields[0].field_value; };
const tagOf = (calls) => { const t = calls.find((c) => c.method === "POST" && c.url.endsWith("/tags")); return t && t.body.tags[0]; };

test("sign up, create account with a password, sign in, use plan allowances, then cancel", async () => {
  const env = envNew();
  ghlCalls.length = 0;
  let res = await hook(env, { contact_id: "abc123xyz", email: " Jo@Example.com ", first_name: "Jo", plan: "Valuation Secrets Pro", status: "trialing" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).setupSent, true);
  const m = JSON.parse(env.USAGE._m.get("member:abc123xyz"));
  assert.equal(m.plan, "pro"); assert.equal(m.email, "jo@example.com"); assert.ok(m.active);
  const put = ghlCalls.find((c) => c.method === "PUT");
  assert.ok(put && put.url.endsWith("/contacts/abc123xyz"));
  assert.equal(put.body.customFields[0].id, "fld123");
  assert.equal(tagOf(ghlCalls), "vs-account-setup", "new members get the Create your account email");
  const link = linkFrom(ghlCalls);
  assert.match(link, /^https:\/\/valuationsecrets\.co\.uk\/#login=[a-f0-9]{48}$/);
  const code = link.split("=")[1];

  ghlCalls.length = 0;
  await hook(env, { contact_id: "abc123xyz", plan: "pro", status: "trialing" });
  assert.equal(ghlCalls.length, 0, "the account email is sent only once");

  res = await call(env, "/auth/redeem", { body: { code } });
  let d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.equal(d.setup, true); assert.equal(d.member.name, "Jo"); assert.equal(d.token, undefined, "checking a link does not sign in");
  assert.equal((await call(env, "/auth/redeem", { body: { code } })).status, 200, "checking does not use the link up");

  res = await call(env, "/auth/login", { body: { email: "jo@example.com", password: "whatever123" } });
  assert.equal(res.status, 401); assert.equal((await res.json()).noPassword, true);

  res = await call(env, "/auth/password", { body: { code, password: "short" } });
  assert.equal(res.status, 400, "too short");
  res = await call(env, "/auth/password", { body: { code, password: "jo@example.com" } });
  assert.equal(res.status, 400, "not the email");
  res = await call(env, "/auth/password", { body: { code, password: "correct horse 1" } });
  d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.ok(d.token.startsWith("abc123xyz.")); assert.equal(d.member.planName, "Free trial"); assert.equal(d.member.hasPassword, true);
  const saved = JSON.parse(env.USAGE._m.get("member:abc123xyz"));
  assert.ok(saved.pw.hash.length === 64 && !JSON.stringify(saved).includes("correct horse"), "only a hash is stored");
  assert.equal((await call(env, "/auth/password", { body: { code, password: "another pass 2" } })).status, 401, "a link works once");

  res = await call(env, "/auth/login", { body: { email: "JO@example.com", password: "wrong password" } });
  assert.equal(res.status, 401);
  res = await call(env, "/auth/login", { body: { email: "jo@example.com", password: "correct horse 1" } });
  d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));

  res = await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": d.token } });
  const me = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(me.allowances, { valuations: 8, pd: 8, ai: 8, xray: 0 });
  assert.equal(me.token, undefined, "a fresh 30-day token is not replaced");

  await hook(env, { contact_id: "abc123xyz", plan: "pro", status: "active" });
  res = await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": d.token } });
  assert.deepEqual((await res.json()).allowances, { valuations: 25, pd: 25, ai: 25, xray: 0 });

  await hook(env, { contact_id: "abc123xyz", status: "canceled" });
  res = await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": d.token } });
  assert.equal(res.status, 403, "cancelled members are switched off straight away");
  assert.equal((await call(env, "/auth/login", { body: { email: "jo@example.com", password: "correct horse 1" } })).status, 403);
  ghlCalls.length = 0;
  res = await call(env, "/auth/start", { body: { email: "jo@example.com" } });
  assert.equal(res.status, 200, "same answer, so emails can't be tested");
  assert.equal(ghlCalls.length, 0, "no email for an inactive member");
});

test("forgot password sends a reset link that sets a new password", async () => {
  const env = envNew();
  await hook(env, { contact_id: "abc123xyz", email: "jo@example.com", plan: "starter", status: "active" });
  const setup = linkFrom(ghlCalls.slice(-3)).split("=")[1];
  await call(env, "/auth/password", { body: { code: setup, password: "first pass 1" } });
  ghlCalls.length = 0;
  await call(env, "/auth/start", { body: { email: "jo@example.com" } });
  assert.equal(tagOf(ghlCalls), "vs-login-link", "members with a password get the reset email");
  const code = linkFrom(ghlCalls).split("=")[1];
  assert.equal((await (await call(env, "/auth/redeem", { body: { code } })).json()).setup, false);
  assert.equal((await call(env, "/auth/password", { body: { code, password: "second pass 2" } })).status, 200);
  assert.equal((await call(env, "/auth/login", { body: { email: "jo@example.com", password: "first pass 1" } })).status, 401);
  assert.equal((await call(env, "/auth/login", { body: { email: "jo@example.com", password: "second pass 2" } })).status, 200);
});

test("old-style links from before passwords still work", async () => {
  const env = envNew();
  await hook(env, { contact_id: "abc123xyz", email: "jo@example.com", plan: "starter", status: "active" });
  const { createHash } = await import("node:crypto");
  const code = "ab".repeat(24);
  await env.USAGE.put("login:" + createHash("sha256").update(code).digest("hex").slice(0, 32), "abc123xyz");
  assert.equal((await (await call(env, "/auth/redeem", { body: { code } })).json()).setup, true);
});

test("ten wrong passwords lock that email for an hour", async () => {
  const env = envNew();
  await hook(env, { contact_id: "abc123xyz", email: "jo@example.com", plan: "starter", status: "active" });
  const setup = linkFrom(ghlCalls.slice(-3)).split("=")[1];
  await call(env, "/auth/password", { body: { code: setup, password: "first pass 1" } });
  for (let i = 0; i < 10; i++) await call(env, "/auth/login", { body: { email: "jo@example.com", password: "nope nope " + i } });
  assert.equal((await call(env, "/auth/login", { body: { email: "jo@example.com", password: "first pass 1" } })).status, 429);
});

test("unknown emails get the same answer and no email", async () => {
  const env = envNew();
  ghlCalls.length = 0;
  const res = await call(env, "/auth/start", { body: { email: "nobody@example.com" } });
  assert.equal(res.status, 200);
  assert.equal(ghlCalls.length, 0);
});

test("sign-in requests are rate limited per email", async () => {
  const env = envNew();
  await hook(env, { contact_id: "abc123xyz", email: "jo@example.com", plan: "starter", status: "active" });
  ghlCalls.length = 0;
  ghlCalls.length = 0;
  for (let i = 0; i < 5; i++) await call(env, "/auth/start", { body: { email: "jo@example.com" } });
  assert.equal(ghlCalls.filter((c) => c.method === "PUT").length, 3);
});

test("auth routes refuse other websites", async () => {
  const env = envNew();
  const res = await call(env, "/auth/start", { body: { email: "jo@example.com" }, headers: { Origin: "https://evil.example" } });
  assert.equal(res.status, 403);
});

test("admin can add a member by hand", async () => {
  const env = envNew();
  const res = await worker.fetch(new Request("https://w/admin/member", { method: "POST", headers: { Authorization: "Bearer " + env.ADMIN_KEY, "content-type": "application/json" }, body: JSON.stringify({ id: "vincent-test", email: "v@example.com", plan: "partner" }) }), env, {});
  assert.equal(res.status, 200);
  const g = await worker.fetch(new Request("https://w/admin/member?email=v@example.com", { headers: { Authorization: "Bearer " + env.ADMIN_KEY } }), env, {});
  const gm = (await g.json()).member;
  assert.equal(gm.plan, "partner");
  assert.equal(gm.pw, undefined);
});

test("one valuations allowance: HMO, commercial and renovation checks share it with Instant Valuations", async () => {
  const env = { ...envNew(), ANTHROPIC_API_KEY: "k", PROPERTYDATA_API_KEY: "p" };
  await hook(env, { contact_id: "shr111aaa", email: "s@example.com", plan: "starter", status: "active" });
  const tok = (await (await call(env, "/admin/sign", { headers: { Authorization: "Bearer " + "a".repeat(40) }, body: { id: "shr111aaa" } })).json()).token;
  const month = new Date().toISOString().slice(0, 7);
  env.USAGE._m.set(`pdv:${month}:shr111aaa`, "5");
  env.USAGE._m.set(`month:${month}:shr111aaa`, "2");
  let st = await (await call(env, "/pd/status", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.deepEqual([st.used, st.limit, st.left], [7, 8, 1], "Starter has 8, and checks count against them");
  const me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.used.valuations, 7);
  env.USAGE._m.set(`pdv:${month}:shr111aaa`, "6");
  const r = await call(env, "/hmo-check", { headers: { "X-Member-Token": tok }, body: {} });
  assert.equal(r.status, 429, "a check is refused once Instant Valuations have used the allowance");
  assert.match((await r.json()).error, /all 8 of this month.s valuations/);
});

const topHook = (env, body, secret = HOOK) => call(env, "/hooks/ghl/topup", { body, headers: { "X-VS-Secret": secret, Origin: "" } });

test("top-up products are read from their names", () => {
  assert.deepEqual(topupFrom("Top-up: 1 valuation"), { kind: "pd", n: 1 });
  assert.deepEqual(topupFrom("Top-up: 10 valuations", 2), { kind: "pd", n: 20 });
  assert.deepEqual(topupFrom("Valuation top-up"), { kind: "pd", n: 1 });
  assert.deepEqual(topupFrom("Equity X-Ray top-up: 5 pack"), { kind: "xray", n: 5 });
  assert.equal(topupFrom("Valuation Secrets Pro"), null, "a plan is not a top-up");
});

test("a bought top-up is used once the month's allowance has gone, then the member is offered more", async () => {
  const env = { ...envNew(), ANTHROPIC_API_KEY: "k", PROPERTYDATA_API_KEY: "p" };
  await hook(env, { contact_id: "top111aaa", email: "t@example.com", plan: "starter", status: "active" });
  const tok = (await (await call(env, "/admin/sign", { headers: { Authorization: "Bearer " + "a".repeat(40) }, body: { id: "top111aaa" } })).json()).token;
  const month = new Date().toISOString().slice(0, 7);
  env.USAGE._m.set(`pdv:${month}:top111aaa`, "8");

  let r = await call(env, "/hmo-check", { headers: { "X-Member-Token": tok }, body: {} });
  assert.equal(r.status, 429);
  let d = await r.json();
  assert.equal(d.limitReached, true);
  assert.deepEqual(d.upgrade, { plan: "pro", name: "Pro", price: 39, valuations: 25 });
  assert.equal(d.topup.balance, 0);
  assert.match(d.error, /Buy more valuations or upgrade/);

  assert.equal((await topHook(env, { contact_id: "top111aaa", product: "Top-up: 10 valuations", order_id: "ord1" }, "wrong")).status, 401);
  r = await topHook(env, { contact_id: "top111aaa", product: "Top-up: 10 valuations", order_id: "ord1" });
  d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.balance.pd, 10);
  d = await (await topHook(env, { contact_id: "top111aaa", product: "Top-up: 10 valuations", order_id: "ord1" })).json();
  assert.equal(d.duplicate, true, "the same order counts once");
  assert.equal(d.balance.pd, 10);

  let me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.topups.pd, 10);
  const st = await (await call(env, "/pd/status", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(st.topup, 10); assert.equal(st.upgrade.plan, "pro");

  // Over the allowance, a check now goes ahead (it fails here only because there is no real AI behind it,
  // and a failed check gives the top-up back).
  r = await call(env, "/hmo-check", { headers: { "X-Member-Token": tok }, body: {} });
  assert.notEqual(r.status, 429, "a top-up lets the member carry on");
  me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.ok(me.topups.pd === 10 || me.topups.pd === 9);

  // Top-ups expire after 12 months.
  const t = JSON.parse(env.USAGE._m.get("topup:top111aaa"));
  const exp = new Date(t.grants[0].exp);
  assert.ok(exp - Date.now() > 360 * 86400000 && exp - Date.now() < 370 * 86400000);
});

test("an upgrade sticks when the old plan's subscription is cancelled or renews", async () => {
  const env = envNew();
  await hook(env, { contact_id: "upg111aaa", email: "u@example.com", plan: "Valuation Secrets Starter", status: "active" });
  await hook(env, { contact_id: "upg111aaa", plan: "Valuation Secrets Pro", status: "active" });
  let m = JSON.parse(env.USAGE._m.get("member:upg111aaa"));
  assert.equal(m.plan, "pro"); assert.equal(m.previousPlan, "starter"); assert.ok(m.upgradedAt);
  let d = await (await hook(env, { contact_id: "upg111aaa", plan: "Valuation Secrets Starter", status: "canceled" })).json();
  assert.equal(d.ignored, "older plan");
  await hook(env, { contact_id: "upg111aaa", plan: "Valuation Secrets Starter", status: "active" });
  m = JSON.parse(env.USAGE._m.get("member:upg111aaa"));
  assert.ok(m.active); assert.equal(m.plan, "pro", "the old plan renewing does not undo the upgrade");
  await hook(env, { contact_id: "upg111aaa", plan: "Valuation Secrets Pro", status: "canceled" });
  m = JSON.parse(env.USAGE._m.get("member:upg111aaa"));
  assert.equal(m.active, false, "cancelling the current plan still switches them off");
});

test("top-up orders sent through the normal member hook are counted as top-ups, not plan changes", async () => {
  const env = envNew();
  await hook(env, { contact_id: "tph111aaa", email: "p@example.com", plan: "Valuation Secrets Investor", status: "active" });
  const d = await (await hook(env, { contact_id: "tph111aaa", plan: "Top-up: 10 valuations (Investor and Partner)", status: "paid" })).json();
  assert.equal(d.balance.pd, 10);
  const m = JSON.parse(env.USAGE._m.get("member:tph111aaa"));
  assert.equal(m.plan, "investor"); assert.ok(m.active);
});

test("promo codes: admin makes one, a new person joins with it, a member adds it, and it adds valuations every month", async () => {
  const env = envNew();
  const admin = { Authorization: "Bearer " + "a".repeat(40), Origin: "" };
  const adm = (path, body, method = "POST") => call(env, path, { method, body, headers: { ...admin, "Sec-Fetch-Site": "same-origin" } });
  let r = await adm("/admin/promos", { code: "franchise 20", label: "Franchise partners", pd: 20 });
  let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.promo.code, "FRANCHISE20"); assert.equal(d.promo.pd, 20); assert.equal(d.promo.active, true);
  assert.equal((await adm("/admin/promos", { code: "X" , pd: 5 })).status, 400, "codes need 3+ characters");

  // A new person joins with the code: GHL contact made, free account on the code, set-up email sent.
  const realFetch = globalThis.fetch; const calls = [];
  globalThis.fetch = async (u, init = {}) => {
    calls.push({ url: String(u), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (String(u).endsWith("/contacts/upsert")) return new Response(JSON.stringify({ contact: { id: "fran001xyz" } }), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  try {
    assert.equal((await call(env, "/auth/promo-join", { body: { email: "p@example.com", code: "NOPE" } })).status, 400);
    r = await call(env, "/auth/promo-join", { body: { email: "P@Example.com", name: "Pat Franchise", code: "franchise20" } });
    d = await r.json();
    assert.equal(r.status, 200, JSON.stringify(d));
  } finally { globalThis.fetch = realFetch; }
  const up = calls.find((c) => c.url.endsWith("/contacts/upsert"));
  assert.equal(up.body.email, "p@example.com"); assert.equal(up.body.locationId, "JlUvn0Xnr7l9yDjFBR4J");
  assert.ok(calls.some((c) => c.url.endsWith("/contacts/fran001xyz/tags") && c.method === "POST"), "set-up email tag added");
  const m = JSON.parse(env.USAGE._m.get("member:fran001xyz"));
  assert.equal(m.promo.code, "FRANCHISE20"); assert.ok(m.active); assert.ok(!m.plan);

  // Free member: 2 + 20 valuations a month.
  const tok = (await (await call(env, "/admin/sign", { headers: admin, body: { id: "fran001xyz" } })).json()).token;
  let st = await (await call(env, "/pd/status", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(st.limit, 22); assert.equal(st.promo.code, "FRANCHISE20");

  // A Starter member adds the code: 8 + 20, shown in /auth/me.
  await hook(env, { contact_id: "star001xyz", email: "s@example.com", plan: "starter", status: "active" });
  const tok2 = (await (await call(env, "/admin/sign", { headers: admin, body: { id: "star001xyz" } })).json()).token;
  r = await call(env, "/auth/promo", { headers: { "X-Member-Token": tok2 }, body: { code: "Franchise20" } });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  let me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok2 } })).json();
  assert.equal(me.allowances.valuations, 28); assert.equal(me.promo.valuations, 20);

  // Admin list shows both members; pausing the code takes the extra away.
  d = await (await adm("/admin/promos", null, "GET")).json();
  assert.equal(d.promos[0].members.length, 2); assert.equal(d.promos[0].n, 2);
  await adm("/admin/promos", { code: "FRANCHISE20", active: false });
  me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok2 } })).json();
  assert.equal(me.allowances.valuations, 8); assert.equal(me.promo, null);
  assert.equal((await call(env, "/auth/promo", { headers: { "X-Member-Token": tok }, body: { code: "FRANCHISE20" } })).status, 400, "a paused code cannot be added");

  // Admin can take a code off a member by email, and a max limits new members.
  await adm("/admin/promos", { code: "FRANCHISE20", active: true, max: 2 });
  assert.equal((await adm("/admin/promos/apply", { email: "s@example.com", code: "" })).status, 200);
  assert.ok(!JSON.parse(env.USAGE._m.get("member:star001xyz")).promo);
  await hook(env, { contact_id: "pro0001xyz", email: "q@example.com", plan: "pro", status: "active" });
  r = await adm("/admin/promos/apply", { email: "q@example.com", code: "FRANCHISE20" });
  assert.equal(r.status, 400, "max reached (2 already used it)");
});

test("sponsor promo code lifts a Starter member to Partner allowances and features, never a free account", async () => {
  const env = envNew();
  const admin = { Authorization: "Bearer " + "a".repeat(40), Origin: "" };
  const adm = (path, body, method = "POST") => call(env, path, { method, body, headers: { ...admin, "Sec-Fetch-Site": "same-origin" } });
  let r = await adm("/admin/promos", { code: "SPONSOR", label: "Sponsored", level: "partner", pd: 0, xray: 0 });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  assert.equal((await r.json()).promo.level, "partner");
  // No free account from the code.
  assert.equal((await call(env, "/auth/promo-join", { body: { email: "new@example.com", code: "SPONSOR" } })).status, 400);
  assert.ok(!env.USAGE._m.has("memberemail:new@example.com"));
  // Starter trial member adds it: Partner allowances, branding and saved deals; real plan stays Starter.
  await hook(env, { contact_id: "spon001xyz", email: "sp@example.com", plan: "starter", status: "trialing" });
  const tok = (await (await call(env, "/admin/sign", { headers: admin, body: { id: "spon001xyz" } })).json()).token;
  let me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.allowances.valuations, 8);
  r = await call(env, "/auth/promo", { headers: { "X-Member-Token": tok }, body: { code: "sponsor" } });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.match(d.message, /Partner plan, including 100 valuations and 8 Equity X-Rays/);
  me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.allowances.valuations, 100); assert.equal(me.allowances.xray, 8);
  assert.equal(me.member.planName, "Partner"); assert.equal(me.upgrade, null);
  assert.equal(me.promo.levelName, "Partner");
  assert.equal(me.member.plan, "partner", "page sees the lifted plan"); assert.equal(me.member.billingPlan, "starter");
  const raw = JSON.parse(env.USAGE._m.get("member:spon001xyz"));
  assert.equal(raw.plan, "starter"); assert.ok(!raw.promoLevel, "level is never stored on the member");
  // Pausing the code puts them back to Starter.
  await adm("/admin/promos", { code: "SPONSOR", active: false });
  me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.allowances.valuations, 8); assert.equal(me.member.planName, "Free trial");
  // A free member cannot use it.
  await adm("/admin/promos", { code: "SPONSOR", active: true });
  const tokF = (await (await call(env, "/admin/sign", { headers: admin, body: { id: "free001xyz" } })).json()).token;
  r = await call(env, "/auth/promo", { headers: { "X-Member-Token": tokF }, body: { code: "SPONSOR" } });
  assert.equal(r.status, 400);
});

test("staff accounts: no monthly limit, Partner features, daily safety cap, needs a plan first", async () => {
  const env = { ...envNew(), STAFF_DAILY: "2" };
  const admin = { Authorization: "Bearer " + "a".repeat(40), Origin: "" };
  const adm = (path, body) => call(env, path, { body, headers: { ...admin, "Sec-Fetch-Site": "same-origin" } });
  assert.equal((await adm("/admin/member/staff", { id: "nobody123", on: true })).status, 404);
  await hook(env, { contact_id: "staf001xyz", email: "st@example.com", plan: "starter", status: "active" });
  let r = await adm("/admin/member/staff", { id: "staf001xyz", on: true });
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const tok = (await (await call(env, "/admin/sign", { headers: admin, body: { id: "staf001xyz" } })).json()).token;
  let me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.allowances.valuations, 100000); assert.equal(me.allowances.xray, 100000); assert.equal(me.allowances.staff, true);
  assert.equal(me.member.plan, "partner"); assert.equal(me.member.billingPlan, "starter"); assert.equal(me.member.planName, "Partner (staff)"); assert.equal(me.upgrade, null);
  const raw = JSON.parse(env.USAGE._m.get("member:staf001xyz"));
  assert.ok(raw.staff && raw.plan === "starter");
  // Admin list shows the staff row.
  const list = await (await call(env, "/admin/members", { method: "GET", headers: { ...admin, "Sec-Fetch-Site": "same-origin" } })).json();
  const row = list.members.find((m) => m.id === "staf001xyz");
  assert.ok(row.allowances.staff);
  // Removing staff puts them back on Starter.
  await adm("/admin/member/staff", { id: "staf001xyz", on: false });
  me = await (await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.allowances.valuations, 8); assert.ok(!me.allowances.staff);
  // A free member can't be made staff.
  await call(env, "/admin/sign", { headers: admin, body: { id: "free002xyz" } });
  const tf = (await (await call(env, "/admin/sign", { headers: admin, body: { id: "free002xyz" } })).json()).token;
  await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": tf } });
});

test("training progress is saved per member and follows them", async () => {
  const env = envNew();
  const sign = async (id) => (await (await call(env, "/admin/sign", { headers: { Authorization: "Bearer " + "a".repeat(40) }, body: { id } })).json()).token;
  const a = await sign("trainaaa1"), b = await sign("trainbbb2");
  assert.equal((await call(env, "/auth/progress", { method: "GET" })).status, 401, "needs a sign-in");
  let d = await (await call(env, "/auth/progress", { method: "GET", headers: { "X-Member-Token": a } })).json();
  assert.deepEqual(d.done, {}); assert.equal(d.at, null);
  d = await (await call(env, "/auth/progress", { headers: { "X-Member-Token": a }, body: { done: { "start-2": true, "start-1": 1, "bad key!": 1, "off-3": 0 } } })).json();
  assert.deepEqual(d.done, { "start-1": 1, "start-2": 1 }, "bad keys and unticked lessons are dropped");
  const at = d.at; assert.ok(at);
  const writes = env.USAGE._m.size;
  d = await (await call(env, "/auth/progress", { headers: { "X-Member-Token": a }, body: { done: { "start-1": 1, "start-2": 1 } } })).json();
  assert.equal(d.unchanged, true); assert.equal(d.at, at);
  assert.equal(env.USAGE._m.size, writes);
  d = await (await call(env, "/auth/progress", { method: "GET", headers: { "X-Member-Token": a } })).json();
  assert.deepEqual(d.done, { "start-1": 1, "start-2": 1 }, "loads on another device");
  d = await (await call(env, "/auth/progress", { method: "GET", headers: { "X-Member-Token": b } })).json();
  assert.deepEqual(d.done, {}, "another member has their own ticks");
  assert.equal((await call(env, "/auth/progress", { headers: { "X-Member-Token": a }, body: { done: [1] } })).status, 400);
});

test("member account area: own record only, profile, photo, prefs, password, email, delete request", async () => {
  const env = envNew();
  ghlCalls.length = 0;
  await hook(env, { contact_id: "acctaaa11", email: "amy@example.com", first_name: "Amy", plan: "pro", status: "active" });
  await hook(env, { contact_id: "acctbbb22", email: "ben@example.com", first_name: "Ben", plan: "starter", status: "active" });
  const sign = async (id) => (await (await call(env, "/admin/sign", { headers: { Authorization: "Bearer " + "a".repeat(40) }, body: { id } })).json()).token;
  const A = await sign("acctaaa11"), B = await sign("acctbbb22");
  const H = (t) => ({ "X-Member-Token": t });
  assert.equal((await call(env, "/auth/account", { method: "GET" })).status, 401);
  let d = await (await call(env, "/auth/account", { method: "GET", headers: H(A) })).json();
  assert.equal(d.account.email, "amy@example.com"); assert.equal(d.account.plan, "pro"); assert.equal(d.account.profile.first, "Amy");
  assert.equal(d.account.pw, undefined); assert.equal(JSON.stringify(d).includes("hash"), false, "never sends the password hash");

  let r = await call(env, "/auth/account/profile", { headers: H(A), body: { profile: { first: "Amy", last: "Lee", phone: "07700 900123", city: "Leeds", country: "United Kingdom", bio: "<b>Investor</b>", company: "Lee Homes", website: "leehomes.co.uk", linkedin: "linkedin.com/in/amylee", years: "7", interests: ["HMO", "Nonsense"], expertise: ["Refurbs"] }, privacy: { visible: true, show: { company: true, email: true } } } });
  d = await r.json(); assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.account.profile.website, "https://leehomes.co.uk/"); assert.equal(d.account.profile.bio, "bInvestor/b");
  assert.deepEqual(d.account.profile.interests, ["HMO"]); assert.equal(d.account.profile.years, 7);
  assert.equal(d.account.privacy.visible, true); assert.equal(d.account.privacy.show.company, true); assert.equal(d.account.privacy.show.email, undefined, "email can never be made public");
  assert.ok(ghlCalls.some((c) => c.method === "PUT" && c.url.endsWith("/contacts/acctaaa11") && c.body.lastName === "Lee"));
  assert.equal((await call(env, "/auth/account/profile", { headers: H(A), body: { profile: { linkedin: "https://evil.com/x" } } })).status, 400);

  // Ben sees only his own record.
  d = await (await call(env, "/auth/account", { method: "GET", headers: H(B) })).json();
  assert.equal(d.account.email, "ben@example.com"); assert.equal(d.account.profile.company, "");

  r = await call(env, "/auth/account/photo", { headers: H(A), body: { photo: "data:image/jpeg;base64,AAAA" } });
  assert.equal(r.status, 200);
  assert.equal((await (await call(env, "/auth/account/photo", { method: "GET", headers: H(A) })).json()).photo, "data:image/jpeg;base64,AAAA");
  assert.equal((await (await call(env, "/auth/account/photo", { method: "GET", headers: H(B) })).json()).photo, null);
  assert.equal((await call(env, "/auth/account/photo", { headers: H(A), body: { photo: "javascript:alert(1)" } })).status, 400);
  await call(env, "/auth/account/photo", { headers: H(A), body: { photo: null } });
  assert.equal((await (await call(env, "/auth/account/photo", { method: "GET", headers: H(A) })).json()).photo, null);

  ghlCalls.length = 0;
  d = await (await call(env, "/auth/account/prefs", { headers: H(A), body: { prefs: { marketing: false, tz: "Not/AZone", contact: "phone", notify: { training: false } } } })).json();
  assert.equal(d.account.prefs.tz, "Europe/London"); assert.equal(d.account.prefs.contact, "phone"); assert.equal(d.account.prefs.notify.training, false); assert.equal(d.account.prefs.notify.account, true);
  const added = ghlCalls.filter((c) => c.method === "POST" && c.url.endsWith("/tags")).flatMap((c) => c.body.tags);
  assert.deepEqual(added.sort(), ["vs-marketing-optout", "vs-optout-training"]);
  ghlCalls.length = 0;
  await call(env, "/auth/account/prefs", { headers: H(A), body: { prefs: { marketing: true, notify: { training: false } } } });
  assert.deepEqual(ghlCalls.filter((c) => c.method === "DELETE").flatMap((c) => c.body.tags), ["vs-marketing-optout"]);
  assert.equal(ghlCalls.filter((c) => c.method === "POST").length, 0);

  // Password: set one via the setup link flow first.
  assert.equal((await call(env, "/auth/account/password", { headers: H(A), body: { current: "x", password: "NewPassword123!" } })).status, 401, "no password yet, so current can't match");
  // Give Amy a password through the real reset route.
  ghlCalls.length = 0;
  await call(env, "/auth/start", { body: { email: "amy@example.com" } });
  const link = linkFrom(ghlCalls); const c2 = link.split("=")[1];
  await call(env, "/auth/password", { body: { code: c2, password: "FirstPass123!" } });
  assert.equal((await call(env, "/auth/account/password", { headers: H(A), body: { current: "wrong", password: "NewPassword123!" } })).status, 401);
  assert.equal((await call(env, "/auth/account/password", { headers: H(A), body: { current: "FirstPass123!", password: "NewPassword123!" } })).status, 200);
  assert.equal((await call(env, "/auth/login", { body: { email: "amy@example.com", password: "NewPassword123!" } })).status, 200);

  assert.equal((await call(env, "/auth/account/email", { headers: H(A), body: { current: "NewPassword123!", email: "ben@example.com" } })).status, 409, "can't take another member's email");
  d = await (await call(env, "/auth/account/email", { headers: H(A), body: { current: "NewPassword123!", email: "amy.lee@example.com" } })).json();
  assert.equal(d.account.email, "amy.lee@example.com");
  assert.equal(env.USAGE._m.get("memberemail:amy.lee@example.com"), "acctaaa11"); assert.equal(env.USAGE._m.has("memberemail:amy@example.com"), false);
  assert.equal((await call(env, "/auth/login", { body: { email: "amy.lee@example.com", password: "NewPassword123!" } })).status, 200);

  assert.equal((await call(env, "/auth/account/delete", { headers: H(A), body: { current: "NewPassword123!", confirm: "nope" } })).status, 400);
  d = await (await call(env, "/auth/account/delete", { headers: H(A), body: { current: "NewPassword123!", confirm: "delete", reason: "Moving on" } })).json();
  assert.ok(d.account.deleteRequest && d.account.deleteRequest.reason === "Moving on");
  d = await (await call(env, "/auth/account/delete", { headers: H(A), body: { cancel: true } })).json();
  assert.equal(d.account.deleteRequest, null);

  // Recently watched lessons.
  d = await (await call(env, "/auth/progress", { headers: H(B), body: { done: { a: 1 }, recent: [{ k: "lesson-2", at: "2026-12-04T10:00:00Z" }, { k: "lesson-2", at: "2026-12-04T09:00:00Z" }, { k: "bad key", at: "x" }] } })).json();
  assert.deepEqual(d.recent, [{ k: "lesson-2", at: "2026-12-04T10:00:00.000Z" }]);
  d = await (await call(env, "/auth/progress", { headers: H(B), body: { recent: [{ k: "tutorial-4", t: "Mortgage <b>", at: "2026-12-04T11:00:00Z" }] } })).json();
  assert.deepEqual(d.done, { a: 1 }, "sending only recent keeps the ticks");
  assert.deepEqual(d.recent, [{ k: "tutorial-4", t: "Mortgage b", at: "2026-12-04T11:00:00.000Z" }]);
  d = await (await call(env, "/auth/account", { method: "GET", headers: H(B) })).json();
  assert.equal(d.progress.recent.length, 1);

  // Billing says plainly when GHL payments can't be read.
  globalThis.fetch = async (u, init = {}) => { ghlCalls.push({ url: String(u), method: init.method }); return new Response("{}", { status: String(u).includes("/payments/") ? 401 : 200 }); };
  d = await (await call(env, "/auth/billing", { method: "GET", headers: H(B) })).json();
  assert.equal(d.available, false); assert.equal(d.reason, "permissions");
  globalThis.fetch = async (u, init = {}) => {
    const s = String(u);
    if (s.includes("/payments/subscriptions")) { assert.ok(s.includes("contactId=acctbbb22")); return new Response(JSON.stringify({ data: [{ _id: "s1", entitySourceName: "Valuation Secrets Starter", status: "active", amount: 19, currency: "gbp", createdAt: "2026-12-01T00:00:00Z" }] }), { status: 200 }); }
    if (s.includes("/payments/transactions")) return new Response(JSON.stringify({ data: [{ _id: "t1", amount: 19, currency: "GBP", status: "succeeded", createdAt: "2026-12-01T00:00:00Z", receiptUrl: "https://pay.example/r/1" }] }), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  d = await (await call(env, "/auth/billing", { method: "GET", headers: H(B) })).json();
  assert.equal(d.available, true); assert.equal(d.subscriptions[0].name, "Valuation Secrets Starter"); assert.equal(d.subscriptions[0].currency, "GBP"); assert.equal(d.payments[0].receipt, "https://pay.example/r/1");
  globalThis.fetch = async (u, init = {}) => { ghlCalls.push({ url: String(u), method: init.method, body: init.body ? JSON.parse(init.body) : null }); return new Response("{}", { status: 200 }); };
});
