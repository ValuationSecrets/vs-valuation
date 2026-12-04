import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { papDate } from "../worker.js";

function kv() { const m = new Map(); return { _m: m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }) }; }
const HOOK = "h".repeat(40);
const env = { USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", GHL_WEBHOOK_SECRET: HOOK, GHL_API_TOKEN: "pit-test", GHL_LOGIN_FIELD_ID: "fld123", ADMIN_KEY: "a".repeat(40), PRICING_V2: "1" };
const calls = [];
globalThis.fetch = async (u, init = {}) => {
  calls.push({ url: String(u), method: init.method, body: init.body ? JSON.parse(init.body) : null });
  if (String(u).endsWith("/contacts/upsert")) return new Response(JSON.stringify({ contact: { id: init.body && JSON.parse(init.body).email.startsWith("t") ? "tagpap001" : "tagpap002" } }), { status: 200 });
  return new Response("{}", { status: 200 });
};
const papHook = (body, secret = HOOK) => worker.fetch(new Request("https://w/hooks/ghl/pap", { method: "POST", headers: { "content-type": "application/json", "X-VS-Secret": secret }, body: JSON.stringify(body) }), env, {});
const admin = (path) => worker.fetch(new Request("https://w" + path, { headers: { Authorization: "Bearer " + "a".repeat(40), "Sec-Fetch-Site": "same-origin" } }), env, {});
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const tagsSent = () => calls.filter((c) => /\/tags$/.test(c.url)).map((c) => c.body.tags).flat();

test("papDate reads the date formats GHL may send", () => {
  assert.equal(papDate("2027-06-30"), "2027-06-30");
  assert.equal(papDate("2027-6-3T00:00:00.000Z"), "2027-06-03");
  assert.equal(papDate("30/06/2027"), "2027-06-30");
  assert.equal(papDate("Jun 30th 2027"), "2027-06-30");
  assert.equal(papDate(""), "");
  assert.equal(papDate("soon"), "");
});

test("GHL tag hook: needs the secret, adds a PAP member with the GHL end date, emails the link, ignores a retry", async () => {
  assert.equal((await papHook({ email: "t@example.com", until: day(100) }, "wrong".repeat(8))).status, 401);
  calls.length = 0;
  let d = await (await papHook({ contact_id: "tagpap001", email: "T@example.com", first_name: "Terry", last_name: "Tag", until: day(100) })).json();
  assert.equal(d.ok, true); assert.equal(d.until, day(100)); assert.equal(d.sent, "Create your account"); assert.equal(d.note, "");
  assert.ok(tagsSent().includes("vs-account-setup"), "Create your account email sent");
  assert.ok(!tagsSent().some((t) => /pap member/.test(t)), "never adds a pap member tag, which would restart GHL workflow 11");
  const up = calls.find((c) => String(c.url).endsWith("/contacts/upsert"));
  assert.ok(!up || !up.body.tags, "no tag on the GHL contact upsert");
  const list = await (await admin("/admin/pap")).json();
  const row = list.members.find((m) => m.email === "t@example.com");
  assert.equal(row.until, day(100)); assert.equal(row.on, true); assert.equal(row.name, "Terry Tag");
  assert.match(row.log[0].by, /GHL tag/);
  calls.length = 0;
  d = await (await papHook({ contact_id: "tagpap001", email: "t@example.com", until: day(100) })).json();
  assert.equal(d.duplicate, true, "a GHL retry does nothing"); assert.equal(calls.length, 0);
});

test("GHL tag hook: no end date gives 12 months and says so; someone with a password gets a reset link", async () => {
  calls.length = 0;
  let d = await (await papHook({ contact_id: "tagpap002", email: "u@example.com", first_name: "Uma" })).json();
  const y = new Date(); y.setUTCFullYear(y.getUTCFullYear() + 1);
  assert.equal(d.until, y.toISOString().slice(0, 10)); assert.match(d.note, /no licence end date/);
  // Give them a password, then tag again later with a real date.
  const m = JSON.parse(env.USAGE._m.get("member:tagpap002")); m.pw = "x"; m.pap.log[m.pap.log.length - 1].t = new Date(Date.now() - 3600e3).toISOString();
  env.USAGE._m.set("member:tagpap002", JSON.stringify(m));
  calls.length = 0;
  d = await (await papHook({ contact_id: "tagpap002", email: "u@example.com", until: day(300) })).json();
  assert.equal(d.until, day(300)); assert.equal(d.sent, "Set a new password");
  assert.ok(tagsSent().includes("vs-login-link"));
});

test("GHL tag hook: a paying member is not switched to PAP", async () => {
  await worker.fetch(new Request("https://w/hooks/ghl", { method: "POST", headers: { "content-type": "application/json", "X-VS-Secret": HOOK }, body: JSON.stringify({ contact_id: "payer00001", email: "p@example.com", plan: "Pro", status: "active" }) }), env, {});
  const r = await papHook({ contact_id: "payer00001", email: "p@example.com", until: day(100) });
  assert.equal(r.status, 409);
});
