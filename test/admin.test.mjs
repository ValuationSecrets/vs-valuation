import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { monthlyValue, PLAN_PRICES } from "../worker.js";

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }), _m: m }; }
const SITE = "https://valuationsecrets.co.uk";
const SELF = "https://w";
const ADMIN = "a".repeat(40);
const HOOK = "h".repeat(40);
const envNew = () => ({ USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: SITE, GHL_WEBHOOK_SECRET: HOOK, GHL_API_TOKEN: "pit-test", GHL_LOGIN_FIELD_ID: "fld", ADMIN_KEY: ADMIN, PRICING_V2: "1" });
const ghlCalls = [];
globalThis.fetch = async (u, init = {}) => { ghlCalls.push({ url: String(u), method: init.method, body: init.body ? JSON.parse(init.body) : null }); return new Response("{}", { status: 200 }); };
const call = (env, path, { method = "GET", body, headers = {}, origin = SELF, key = ADMIN } = {}) => {
  const h = { "content-type": "application/json", ...headers };
  if (origin) h.Origin = origin;
  if (key) h.Authorization = "Bearer " + key;
  return worker.fetch(new Request("https://w" + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined }), env, {});
};
const hook = (env, body) => call(env, "/hooks/ghl", { method: "POST", body, headers: { "X-VS-Secret": HOOK }, origin: "", key: "" });

test("the admin page is served without data and with a strict policy", async () => {
  const res = await call(envNew(), "/admin", { key: "" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /text\/html/);
  assert.match(res.headers.get("Content-Security-Policy"), /frame-ancestors https:\/\/valuationsecrets\.co\.uk https:\/\/www\.valuationsecrets\.co\.uk"?$/, "only the VS site may frame it");
  const html = await res.text();
  assert.match(html, /Valuation <span>Secrets<\/span> Admin/);
  assert.doesNotMatch(html, /claude|anthropic|hometrack|auction|\bEIG\b|fonts\.googleapis/i, "no banned words or Google Fonts on the page");
});

test("the embedded page matches admin/admin.html", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../admin/admin.html", import.meta.url), "utf8");
  assert.equal(await (await call(envNew(), "/admin", { key: "" })).text(), src, "run node scripts/embed-admin.mjs");
});

test("admin data needs the passcode, and only the site or the page itself may ask", async () => {
  const env = envNew();
  assert.equal((await call(env, "/admin/members", { key: "wrong" })).status, 401);
  assert.equal((await call(env, "/admin/members", { origin: "https://evil.example" })).status, 403);
  assert.equal((await call(env, "/admin/members")).status, 200, "same origin as the Worker");
  assert.equal((await call(env, "/admin/members", { origin: "", headers: { "Sec-Fetch-Site": "same-origin" } })).status, 200, "same-origin GET without Origin");
  assert.equal((await call(env, "/admin/members", { origin: SITE })).status, 200);
});

test("members, revenue, extra allowance, test flag and resend email", async () => {
  const env = envNew();
  await hook(env, { contact_id: "pro111aaa", email: "p@x.co", first_name: "Pat", plan: "Valuation Secrets Pro (Monthly)", status: "active" });
  await hook(env, { contact_id: "inv222bbb", email: "i@x.co", first_name: "Ivy", plan: "Investor Annual", status: "active" });
  await hook(env, { contact_id: "str333ccc", email: "s@x.co", first_name: "Sam", plan: "Starter", status: "trialing" });
  await hook(env, { contact_id: "old444ddd", email: "o@x.co", first_name: "Olu", plan: "Partner", status: "cancelled" });

  let d = await (await call(env, "/admin/members")).json();
  assert.equal(d.members.length, 4);
  const inv = d.members.find((m) => m.id === "inv222bbb");
  assert.equal(inv.billing, "annual");
  assert.equal(inv.monthly, Math.round((97 * 10 / 12) * 100) / 100);
  assert.equal(d.members.find((m) => m.id === "str333ccc").monthly, 0, "trials bring no revenue");

  let o = await (await call(env, "/admin/overview")).json();
  assert.equal(o.members.paying, 2); assert.equal(o.members.trialing, 1); assert.equal(o.members.off, 1);
  assert.equal(o.revenue.monthly, Math.round((39 + 970 / 12) * 100) / 100);
  assert.deepEqual(o.members.byPlan.partner, { active: 0, trialing: 0, off: 1 });

  // Mark Pat as a test account: left out of the numbers.
  let r = await call(env, "/admin/member", { method: "POST", body: { id: "pro111aaa", test: true, note: "Vincent's test" } });
  assert.equal(r.status, 200);
  o = await (await call(env, "/admin/overview")).json();
  assert.equal(o.members.paying, 1); assert.equal(o.members.test, 1);
  assert.equal(o.revenue.monthly, Math.round((970 / 12) * 100) / 100);

  // Switch Ivy off from the dashboard: access stops straight away.
  await call(env, "/admin/member", { method: "POST", body: { id: "inv222bbb", status: "cancelled" } });
  assert.equal(env.USAGE._m.get("blocked:inv222bbb"), "1");
  await call(env, "/admin/member", { method: "POST", body: { id: "inv222bbb", status: "active" } });
  assert.equal(env.USAGE._m.has("blocked:inv222bbb"), false);

  // Extra allowance shows in the member's own allowance this month.
  r = await call(env, "/admin/member/bonus", { method: "POST", body: { id: "pro111aaa", pd: 3, ai: "2", xray: -5 } });
  assert.deepEqual((await r.json()).bonus, { pd: 3, ai: 2, xray: 0 });
  const tok = (await (await call(env, "/admin/sign", { method: "POST", body: { id: "pro111aaa" } })).json()).token;
  const me = await (await call(env, "/auth/me", { origin: SITE, key: "", headers: { "X-Member-Token": tok } })).json();
  assert.deepEqual(me.allowances, { valuations: 25 + 3 + 2, pd: 25 + 3 + 2, ai: 25 + 3 + 2, xray: 0 });
  r = await call(env, "/admin/member/bonus", { method: "POST", body: { id: "pro111aaa", pd: 0, ai: 0, xray: 0 } });
  assert.equal([...env.USAGE._m.keys()].some((k) => k.startsWith("bonus:")), false, "clearing removes it");

  // Resend the account email.
  ghlCalls.length = 0;
  r = await call(env, "/admin/member/link", { method: "POST", body: { id: "str333ccc" } });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).sent, "Create your account");
  assert.ok(ghlCalls.some((c) => c.url.endsWith("/contacts/str333ccc/tags") && c.method === "POST" && c.body.tags[0] === "vs-account-setup"));
  assert.equal((await call(env, "/admin/member/link", { method: "POST", body: { id: "old444ddd" } })).status, 400, "not for cancelled members");
  assert.equal((await call(env, "/admin/member/link", { method: "POST", body: { id: "nobody99" } })).status, 404);
});

test("valuations list: the new log plus older ones from members' recent lists", async () => {
  const env = envNew();
  const now = new Date().toISOString();
  env.USAGE._m.set("vlog:8000000000000:abc123", JSON.stringify({ t: now, member: "m1aaaaaa", key: "k1", postcode: "LS6 3HN", address: "1 Road", saleValue: 300000 }));
  env.USAGE._m.set("pdrecent:m1aaaaaa", JSON.stringify([{ key: "k1", at: now, postcode: "LS6 3HN", saleValue: 300000 }, { key: "k0", at: "2026-11-30T10:00:00Z", postcode: "LS1 1AA", saleValue: 200000 }]));
  const d = await (await call(env, "/admin/valuations")).json();
  assert.equal(d.items.length, 2, "the logged one is not listed twice");
  assert.equal(d.items[0].postcode, "LS6 3HN");
  assert.equal(d.items[1].older, true);
  assert.equal((await (await call(env, "/admin/valuations?month=2026-11")).json()).items.length, 1);
});

test("plans and prices", async () => {
  const d = await (await call(envNew(), "/admin/plans")).json();
  assert.deepEqual(d.plans.map((p) => [p.id, p.monthly, p.annual]), [["trial", 0, 0], ["starter", 19, 190], ["pro", 39, 390], ["investor", 97, 970], ["partner", 197, 1970]]);
  assert.equal(monthlyValue({ active: true, plan: "pro", status: "active" }), PLAN_PRICES.pro);
  assert.equal(monthlyValue({ active: true, plan: "pro", status: "active", test: true }), 0);
});

test("site content: saved from the dashboard, read by the site, checked", async () => {
  const env = envNew();
  let d = await (await call(env, "/content", { origin: SITE, key: "" })).json();
  assert.equal(d.content, null, "nothing saved yet: the site keeps its own text");
  assert.equal((await call(env, "/content", { origin: "https://evil.example", key: "" })).headers.get("Access-Control-Allow-Origin"), null, "other sites' pages can't read it");
  assert.equal((await call(env, "/admin/content", { method: "POST", key: "wrong", body: {} })).status, 401);
  let r = await call(env, "/admin/content", { method: "POST", body: { banner: { show: false, title: "Webinar:", text: "Thu <b>7pm</b>", button: "Book", link: "javascript:alert(1)" } } });
  assert.equal(r.status, 400, "only https links");
  r = await call(env, "/admin/content", { method: "POST", body: { banner: { show: false, title: "Webinar:", text: "Thu <b>7pm</b>", button: "Book", link: "https://example.com/x" }, quick: { headline: "x".repeat(81) } } });
  assert.equal(r.status, 400, "too long");
  r = await call(env, "/admin/content", { method: "POST", body: { banner: { show: false, title: "Webinar:", text: "Thu <b>7pm</b>", button: "Book", link: "https://example.com/x" }, quick: { headline: "Value any UK home" } } });
  assert.equal(r.status, 200);
  const res = await call(env, "/content", { origin: SITE, key: "" });
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=60");
  d = await res.json();
  assert.equal(d.content.banner.show, false);
  assert.equal(d.content.banner.text, "Thu  b 7pm /b ".replace(/\s+/g, " ").trim(), "no tags kept");
  assert.equal(d.content.quick.headline, "Value any UK home");
  assert.equal(d.content.quick.intro, "", "empty = keep the page's own text");
});

test("old plans stay until PRICING_V2=1 is set", async () => {
  const env = envNew(); delete env.PRICING_V2;
  const d = await (await call(env, "/admin/plans")).json();
  assert.equal(d.shared, false);
  assert.deepEqual(d.plans.map((p) => [p.id, p.monthly, p.pd, p.ai, p.xray]), [["trial", 0, 1, 1, 0], ["starter", 27, 2, 2, 0], ["pro", 47, 5, 3, 0], ["investor", 97, 6, 5, 2], ["partner", 197, 10, 10, 5]]);
  await hook(env, { contact_id: "old111aaa", email: "o@x.co", first_name: "Olu", plan: "Pro", status: "active" });
  const tok = (await (await call(env, "/admin/sign", { method: "POST", body: { id: "old111aaa" } })).json()).token;
  const me = await (await call(env, "/auth/me", { method: "GET", key: "", origin: SITE, headers: { "X-Member-Token": tok } })).json();
  assert.deepEqual(me.allowances, { pd: 5, ai: 3, xray: 0 });
  const on = await (await call(envNew(), "/admin/plans")).json();
  assert.equal(on.shared, true);
});

test("trends: members, revenue, sign-ups, cancellations and usage over time", async () => {
  const { memberTrends, memberStateAt, trendBuckets } = await import("../worker.js");
  const now = new Date("2026-12-04T05:00:00Z");
  assert.equal(trendBuckets("30d", now).length, 30);
  assert.equal(trendBuckets("12w", now)[11].label, "2026-11-30", "weeks start on Monday");
  assert.equal(trendBuckets("12m", now)[0].label, "2026-01");
  const all = [
    { id: "a", plan: "pro", status: "active", active: true, joined: "2026-11-20T10:00:00Z", billing: "monthly" },
    { id: "b", plan: "starter", status: "cancelled", active: false, joined: "2026-11-25T10:00:00Z", updated: "2026-12-02T10:00:00Z" },
    { id: "c", plan: "investor", status: "active", active: true, joined: "2026-12-01T09:00:00Z", billing: "annual",
      history: [{ t: "2026-12-01T09:00:00Z", plan: "investor", status: "trialing" }, { t: "2026-12-03T09:00:00Z", plan: "investor", status: "active", billing: "annual" }] },
    { id: "t", plan: "partner", status: "active", active: true, joined: "2026-11-01T00:00:00Z", test: true },
  ];
  assert.equal(memberStateAt(all[2], new Date("2026-12-02T00:00:00Z")).status, "trialing");
  assert.equal(memberStateAt(all[1], new Date("2026-11-30T00:00:00Z")).status, "active");
  assert.equal(memberStateAt(all[1], new Date("2026-12-03T00:00:00Z")).status, "cancelled");
  const vals = [{ t: "2026-12-03T12:00:00Z", member: "a" }, { t: "2026-12-03T13:00:00Z", member: "t" }];
  const checks = [{ t: "2026-12-03T12:00:00Z", cost: { gbp: 0.2 } }, { t: "2026-12-03T14:00:00Z", test: true, cost: { gbp: 0.1 } }];
  const r = memberTrends(all, vals, checks, [], "30d", now).buckets;
  const day = (l) => r.find((x) => x.label === l);
  assert.deepEqual([day("2026-11-30").paying, day("2026-11-30").trialing], [2, 0]);
  assert.deepEqual([day("2026-12-01").paying, day("2026-12-01").trialing, day("2026-12-01").signups], [2, 1, 1]);
  assert.equal(day("2026-12-02").cancels, 1);
  assert.deepEqual([day("2026-12-03").paying, day("2026-12-03").trialing], [2, 0]);
  const P = (await import("../worker.js")).PLAN_PRICES;
  assert.equal(day("2026-12-04").revenue, Math.round((P.pro + P.investor * 10 / 12) * 100) / 100);
  assert.deepEqual([day("2026-11-30").plan_starter, day("2026-11-30").plan_pro, day("2026-11-30").plan_partner], [1, 1, 0], "paying by plan, tests left out");
  assert.equal(day("2026-12-01").trial_investor, 1);
  assert.equal(day("2026-12-04").rev_investor, Math.round(P.investor * 10 / 12 * 100) / 100, "annual counted as a twelfth");
  assert.equal(day("2026-12-03").valuations, 1, "test member's valuation left out");
  assert.equal(day("2026-12-03").checks, 1);
  assert.equal(day("2026-12-03").aiCost, 0.3, "cost includes tests (real money)");
  const m = memberTrends(all, vals, checks, [], "12m", now).buckets;
  assert.equal(m[11].signups, 1); assert.equal(m[10].signups, 2);
});

test("trends: custom period picks days, weeks or months", async () => {
  const { customPeriod, trendBuckets } = await import("../worker.js");
  const now = new Date("2026-12-04T05:00:00Z");
  const d = customPeriod("2026-11-01", "2026-11-30", now);
  assert.equal(d.unit, "30d");
  const b = trendBuckets("custom", now, d);
  assert.equal(b.length, 30); assert.equal(b[0].label, "2026-11-01"); assert.equal(b[29].label, "2026-11-30");
  const w = customPeriod("2026-09-01", "2026-12-04", now);
  assert.equal(w.unit, "12w");
  assert.equal(trendBuckets("custom", now, w)[0].label, "2026-08-31", "weeks start on the Monday");
  const m = customPeriod("2026-12-31", "2025-03-15", now);
  assert.equal(m.unit, "12m", "dates swapped and future end clipped to today");
  const mb = trendBuckets("custom", now, m);
  assert.equal(mb[0].label, "2025-03"); assert.equal(mb[mb.length - 1].label, "2026-12");
  assert.equal(customPeriod("bad", "2026-01-01", now), null);
});

test("member history is recorded when plan or status changes", async () => {
  const env = envNew();
  await hook(env, { contact_id: "hist11aaa", email: "h@x.co", plan: "Pro", status: "trialing" });
  await hook(env, { contact_id: "hist11aaa", plan: "Pro", status: "trialing" });
  await hook(env, { contact_id: "hist11aaa", plan: "Pro", status: "active" });
  const m = JSON.parse(env.USAGE._m.get("member:hist11aaa"));
  assert.deepEqual(m.history.map((h) => h.status), ["trialing", "active"]);
  const d = await (await call(env, "/admin/trends?range=12w")).json();
  assert.equal(d.buckets.length, 12);
  assert.equal(d.buckets[11].paying, 1);
});

test("admin users: add, set a password from the link, sign in with email, remove", async () => {
  const env = envNew();
  const add = await (await call(env, "/admin/users", { method: "POST", body: { email: "Boss@Example.com", name: "Boss" } })).json();
  assert.equal(add.user.email, "boss@example.com");
  assert.equal(add.user.passwordSet, false);
  const code = add.link.match(/#set=([a-f0-9]{48})$/)[1];
  assert.ok(add.link.startsWith("https://valuationsecrets.co.uk/admin#set="));
  // signing in before a password is set fails
  assert.equal((await call(env, "/admin/login", { method: "POST", key: "", body: { email: "boss@example.com", password: "whatever1" } })).status, 401);
  const chk = await (await call(env, "/admin/setpw", { method: "POST", key: "", body: { code, check: true } })).json();
  assert.equal(chk.setup, true);
  assert.equal((await call(env, "/admin/setpw", { method: "POST", key: "", body: { code, password: "short" } })).status, 400);
  const set = await (await call(env, "/admin/setpw", { method: "POST", key: "", body: { code, password: "a good password" } })).json();
  assert.match(set.token, /^adm\./);
  assert.equal((await call(env, "/admin/setpw", { method: "POST", key: "", body: { code, password: "a good password" } })).status, 401, "link works once");
  // the session opens admin data
  assert.equal((await call(env, "/admin/members", { key: set.token })).status, 200);
  assert.equal((await call(env, "/admin/login", { method: "POST", key: "", body: { email: "boss@example.com", password: "wrong pass" } })).status, 401);
  const login = await (await call(env, "/admin/login", { method: "POST", key: "", body: { email: "BOSS@example.com", password: "a good password" } })).json();
  assert.match(login.token, /^adm\./);
  const list = await (await call(env, "/admin/users", { key: login.token })).json();
  assert.equal(list.me, "boss@example.com");
  assert.equal(list.users[0].passwordSet, true);
  assert.ok(!JSON.stringify(list).includes("hash"), "no password data in the list");
  assert.equal((await call(env, "/admin/users/remove", { method: "POST", key: login.token, body: { email: "boss@example.com" } })).status, 400, "can't remove yourself");
  // a forged or tampered token is refused
  assert.equal((await call(env, "/admin/members", { key: login.token.slice(0, -1) + (login.token.endsWith("0") ? "1" : "0") })).status, 401);
  // a new password ends old sessions
  const reset = await (await call(env, "/admin/users/link", { method: "POST", body: { email: "boss@example.com" } })).json();
  await call(env, "/admin/setpw", { method: "POST", key: "", body: { code: reset.link.split("#set=")[1], password: "another password" } });
  assert.equal((await call(env, "/admin/members", { key: login.token })).status, 401);
  // removed users are signed out
  const again = await (await call(env, "/admin/login", { method: "POST", key: "", body: { email: "boss@example.com", password: "another password" } })).json();
  await call(env, "/admin/users/remove", { method: "POST", body: { email: "boss@example.com" } });
  assert.equal((await call(env, "/admin/members", { key: again.token })).status, 401);
  // other websites can't use the sign-in
  assert.equal((await call(env, "/admin/login", { method: "POST", key: "", origin: "https://evil.example", body: { email: "x@y.co", password: "12345678" } })).status, 403);
});

test("admin forgot password: emails a 1-hour link via GHL for admins only, same answer for anyone", async () => {
  const env = envNew();
  await call(env, "/admin/users", { method: "POST", body: { email: "boss@example.com", name: "Boss Person" } });
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u, init = {}) => {
    calls.push({ url: String(u), method: init.method, body: init.body ? JSON.parse(init.body) : null });
    return new Response(String(u).includes("/contacts/upsert") ? JSON.stringify({ contact: { id: "c123" } }) : "{}", { status: 200 });
  };
  try {
    const stranger = await call(env, "/admin/forgot", { method: "POST", key: "", body: { email: "nobody@example.com" } });
    assert.equal(stranger.status, 200);
    assert.equal(calls.length, 0, "no email for a non-admin");
    const r = await call(env, "/admin/forgot", { method: "POST", key: "", body: { email: "Boss@example.com" } });
    assert.deepEqual(await r.json(), await stranger.json());
    const up = calls.find((c) => c.url.includes("/contacts/upsert"));
    assert.equal(up.body.email, "boss@example.com");
    const put = calls.find((c) => c.method === "PUT" && c.url.includes("/contacts/c123"));
    const link = put.body.customFields[0].field_value;
    assert.ok(link.startsWith("https://valuationsecrets.co.uk/admin#set="));
    assert.ok(calls.some((c) => c.method === "POST" && c.url.includes("/contacts/c123/tags") && c.body.tags[0] === "vs-login-link"));
    const code = link.split("#set=")[1];
    const set = await (await call(env, "/admin/setpw", { method: "POST", key: "", body: { code, password: "a fresh password" } })).json();
    assert.ok(set.token);
    const login = await call(env, "/admin/login", { method: "POST", key: "", body: { email: "boss@example.com", password: "a fresh password" } });
    assert.equal(login.status, 200);
  } finally { globalThis.fetch = real; }
});
