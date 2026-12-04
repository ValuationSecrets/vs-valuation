import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { papOn, papNow, papUntil, estimateNext } from "../worker.js";

function kv() { const m = new Map(); return { _m: m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
const ORIGIN = "https://valuationsecrets.co.uk";
const HOOK = "h".repeat(40);
const env = { USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: ORIGIN, GHL_WEBHOOK_SECRET: HOOK, GHL_API_TOKEN: "pit-test", GHL_LOGIN_FIELD_ID: "fld123", ADMIN_KEY: "a".repeat(40), PRICING_V2: "1" };
const calls = [];
globalThis.fetch = async (u, init = {}) => {
  calls.push({ url: String(u), method: init.method, body: init.body ? JSON.parse(init.body) : null });
  if (String(u).endsWith("/contacts/upsert")) return new Response(JSON.stringify({ contact: { id: "pap001xyz" } }), { status: 200 });
  return new Response("{}", { status: 200 });
};
const call = (path, { method = "POST", body, headers = {} } = {}) =>
  worker.fetch(new Request("https://w" + path, { method, headers: { Origin: ORIGIN, "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }), env, {});
const admin = { Authorization: "Bearer " + "a".repeat(40), Origin: "", "Sec-Fetch-Site": "same-origin" };
const adm = (path, body, method = "POST") => call(path, { method, body, headers: admin });
const hook = (body) => call("/hooks/ghl", { body, headers: { "X-VS-Secret": HOOK, Origin: "" } });
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

test("PAP helpers: end date rules and what happens after it", () => {
  assert.equal(papUntil("2020-01-01", "2026-12-04").error, "The licence end date is in the past.");
  assert.ok(papUntil("2030-01-01", "2026-12-04").error.includes("3 years"));
  assert.equal(papUntil("2027-06-30", "2026-12-04").until, "2027-06-30");
  assert.ok(papUntil("", "2026-12-04").error);
  const m = { id: "x", plan: "partner", status: "pap", pap: { until: "2027-06-30" } };
  assert.ok(papOn(m, "2027-06-30"), "the end date itself is included");
  assert.ok(!papOn(m, "2027-07-01"));
  const after = papNow(m, "2027-07-01");
  assert.equal(after.plan, ""); assert.equal(after.status, "active"); assert.equal(after.papEnded, "2027-06-30");
  assert.deepEqual(estimateNext({ status: "pap", name: "Partner", started: "2026-12-01T00:00:00Z" }), {}, "never estimated as a payment");
});

test("PAP member: admin adds them, they get Partner free, billing says complimentary, admin extends, changes email, ends", async () => {
  // Only admins can add.
  assert.equal((await call("/admin/pap", { body: { email: "f@example.com", until: day(200) }, headers: { Origin: "", "Sec-Fetch-Site": "same-origin" } })).status, 401);
  calls.length = 0;
  let r = await adm("/admin/pap", { email: "F@Example.com", name: "Frankie Franchise", until: day(200) });
  let d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  assert.equal(d.member.plan, "partner"); assert.equal(d.member.on, true); assert.equal(d.sent, "Create your account");
  const up = calls.find((c) => c.url.endsWith("/contacts/upsert"));
  assert.deepEqual(up.body.tags, ["pap member - vs added"]);
  let m = JSON.parse(env.USAGE._m.get("member:pap001xyz"));
  assert.equal(m.status, "pap"); assert.equal(m.pap.until, day(200)); assert.equal(m.pap.log[0].what, "added"); assert.equal(m.pap.log[0].by, "passcode");
  assert.ok(!env.USAGE._m.get("blocked:pap001xyz"));

  // Signed in: Partner allowances, billing shows complimentary, no payment estimate.
  const tok = (await (await call("/admin/sign", { headers: { Authorization: admin.Authorization, Origin: "" }, body: { id: "pap001xyz" } })).json()).token;
  const me = await (await call("/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me.member.plan, "partner"); assert.equal(me.allowances.pd, 100); assert.equal(me.allowances.xray, 8);
  assert.equal(me.member.pap.until, day(200));
  const bill = await (await call("/auth/billing", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(bill.pap.until, day(200)); assert.equal(bill.pap.on, true); assert.deepEqual(bill.subscriptions, []);

  // Not counted as revenue or a paying member.
  const ov = await (await adm("/admin/overview", null, "GET")).json();
  assert.equal(ov.members.paying, 0); assert.equal(ov.members.pap, 1); assert.equal(ov.revenue.monthly, 0);

  // A failed or cancelled payment event can't switch them off.
  d = await (await hook({ contact_id: "pap001xyz", plan: "Valuation Secrets Starter", status: "canceled" })).json();
  assert.ok(d.ignored, JSON.stringify(d));
  d = await (await hook({ contact_id: "pap001xyz", plan: "Valuation Secrets Partner", status: "past_due" })).json();
  assert.equal(d.ignored, "PAP member");
  assert.equal(JSON.parse(env.USAGE._m.get("member:pap001xyz")).status, "pap");

  // Extend, with rules.
  assert.equal((await adm("/admin/pap/until", { id: "pap001xyz", until: day(5000) })).status, 400);
  d = await (await adm("/admin/pap/until", { id: "pap001xyz", until: day(400) })).json();
  assert.equal(d.member.until, day(400));

  // Change email: login and GHL contact; another member's email is refused.
  await hook({ contact_id: "paid001xyz", email: "paid@example.com", plan: "Valuation Secrets Pro", status: "active" });
  assert.equal((await adm("/admin/pap/email", { id: "pap001xyz", email: "paid@example.com" })).status, 409);
  calls.length = 0;
  d = await (await adm("/admin/pap/email", { id: "pap001xyz", email: "frankie@example.com" })).json();
  assert.equal(d.member.email, "frankie@example.com");
  assert.ok(calls.some((c) => c.method === "PUT" && c.url.endsWith("/contacts/pap001xyz") && c.body.email === "frankie@example.com"));
  assert.equal(env.USAGE._m.get("memberemail:frankie@example.com"), "pap001xyz");
  assert.equal(env.USAGE._m.get("memberemail:f@example.com"), undefined);

  // A paying member isn't given free access by mistake: warned first.
  r = await adm("/admin/pap", { email: "paid@example.com", until: day(100) });
  assert.equal(r.status, 409); assert.equal((await r.json()).paid, true);
  assert.equal(JSON.parse(env.USAGE._m.get("member:paid001xyz")).status, "active");

  // End access: they become a free member, still signed in, asked to choose a plan.
  d = await (await adm("/admin/pap/end", { id: "pap001xyz" })).json();
  assert.equal(d.member.on, false);
  const me2 = await (await call("/auth/me", { method: "GET", headers: { "X-Member-Token": tok } })).json();
  assert.equal(me2.member.plan, ""); assert.equal(me2.allowances, null); assert.equal(me2.member.pap.ended, true);
  assert.equal((await call("/auth/billing", { method: "GET", headers: { "X-Member-Token": tok } })).status, 200);

  // Renewed after it lapsed: straight back to Partner.
  d = await (await adm("/admin/pap/until", { id: "pap001xyz", until: day(365) })).json();
  assert.equal(d.member.on, true); assert.equal(d.member.plan, "partner");
  const list = await (await adm("/admin/pap", null, "GET")).json();
  assert.equal(list.members.length, 1);
  assert.deepEqual(list.members[0].log.map((x) => x.what), ["added", "end date changed", "email changed", "ended by admin", "end date changed"]);
});
