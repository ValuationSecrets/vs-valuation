import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { planFrom, statusOn } from "../worker.js";

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }), _m: m }; }
const ORIGIN = "https://valuationsecrets.co.uk";
const HOOK = "h".repeat(40);
function envNew() {
  return { USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: ORIGIN, GHL_WEBHOOK_SECRET: HOOK, GHL_API_TOKEN: "pit-test", GHL_LOGIN_FIELD_ID: "fld123", ADMIN_KEY: "a".repeat(40) };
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

test("sign up, sign in by link, use plan allowances, then cancel", async () => {
  const env = envNew();
  let res = await hook(env, { contact_id: "abc123xyz", email: " Jo@Example.com ", first_name: "Jo", plan: "Valuation Secrets Pro", status: "trialing" });
  assert.equal(res.status, 200);
  const m = JSON.parse(env.USAGE._m.get("member:abc123xyz"));
  assert.equal(m.plan, "pro"); assert.equal(m.email, "jo@example.com"); assert.ok(m.active);

  ghlCalls.length = 0;
  res = await call(env, "/auth/start", { body: { email: "jo@example.com" } });
  assert.equal(res.status, 200);
  const put = ghlCalls.find((c) => c.method === "PUT");
  assert.ok(put && put.url.endsWith("/contacts/abc123xyz"));
  const link = put.body.customFields[0].field_value;
  assert.equal(put.body.customFields[0].id, "fld123");
  assert.match(link, /^https:\/\/valuationsecrets\.co\.uk\/#login=[a-f0-9]{48}$/);
  assert.ok(ghlCalls.some((c) => c.method === "POST" && c.url.endsWith("/tags")));
  const code = link.split("=")[1];

  res = await call(env, "/auth/redeem", { body: { code } });
  const d = await res.json();
  assert.equal(res.status, 200, JSON.stringify(d));
  assert.ok(d.token.startsWith("abc123xyz."));
  assert.equal(d.member.planName, "Free trial");
  assert.equal((await call(env, "/auth/redeem", { body: { code } })).status, 401, "a link works once");

  res = await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": d.token } });
  const me = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(me.allowances, { pd: 1, ai: 1, xray: 0 });
  assert.equal(me.token, undefined, "a fresh 30-day token is not replaced");

  await hook(env, { contact_id: "abc123xyz", plan: "pro", status: "active" });
  res = await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": d.token } });
  assert.deepEqual((await res.json()).allowances, { pd: 5, ai: 3, xray: 0 });

  await hook(env, { contact_id: "abc123xyz", status: "canceled" });
  res = await call(env, "/auth/me", { method: "GET", headers: { "X-Member-Token": d.token } });
  assert.equal(res.status, 403, "cancelled members are switched off straight away");
  ghlCalls.length = 0;
  res = await call(env, "/auth/start", { body: { email: "jo@example.com" } });
  assert.equal(res.status, 200, "same answer, so emails can't be tested");
  assert.equal(ghlCalls.length, 0, "no email for an inactive member");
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
  assert.equal((await g.json()).member.plan, "partner");
});
