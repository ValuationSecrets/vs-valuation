import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { papInviteState, papFieldDate, papStrictDate } from "../worker.js";

function kv() { const m = new Map(); return { _m: m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
const ORIGIN = "https://valuationsecrets.co.uk";
const env = { USAGE: kv(), MEMBER_SECRET: "s".repeat(40), ALLOWED_ORIGINS: ORIGIN, GHL_API_TOKEN: "pit-test", GHL_LOGIN_FIELD_ID: "fld123", ADMIN_KEY: "a".repeat(40), PRICING_V2: "1" };
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
// Fake GHL: list = emails with a licence end date.
const LIST = { "on@list.com": day(300), "old@list.com": day(-5) };
let nextId = 1;
const calls = [];
globalThis.fetch = async (u, init = {}) => {
  u = String(u); calls.push({ url: u, method: init.method, body: init.body ? JSON.parse(init.body) : null });
  if (u.includes("/customFields")) return new Response(JSON.stringify({ customFields: [{ id: "papf1", fieldKey: "contact.pap_licence_end_date", name: "PAP licence end date" }] }));
  if (u.includes("/contacts/search/duplicate")) {
    const e = decodeURIComponent(u.split("email=")[1]);
    if (!(e in LIST)) return new Response(JSON.stringify({ contact: null }));
    return new Response(JSON.stringify({ contact: { id: "c_" + e.split("@")[0], customFields: [{ id: "papf1", value: LIST[e] }] } }));
  }
  if (u.endsWith("/contacts/upsert")) return new Response(JSON.stringify({ contact: { id: "ct" + String(nextId++).padStart(6, "0") } }));
  return new Response("{}");
};
const call = (path, { method = "POST", body, headers = {} } = {}) =>
  worker.fetch(new Request("https://w" + path, { method, headers: { Origin: ORIGIN, "content-type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }), env, {});
const admin = { Authorization: "Bearer " + "a".repeat(40), Origin: "", "Sec-Fetch-Site": "same-origin" };
const adm = async (path, body, method = "POST") => { const r = await call(path, { method, body, headers: admin }); return { status: r.status, d: await r.json() }; };
const join = async (body, ip = "1.1.1.1") => { const r = await call("/pap/join", { body, headers: { "CF-Connecting-IP": ip } }); return { status: r.status, d: await r.json() }; };

test("helpers", () => {
  assert.equal(papInviteState(null, "2026-12-04").reason, "unknown");
  assert.equal(papInviteState({ expires: "2026-12-03" }, "2026-12-04").reason, "expired");
  assert.ok(papInviteState({ expires: "2026-12-04" }, "2026-12-04").open, "last day included");
  assert.equal(papInviteState({ expires: "2027-01-01", max: 1, signups: [{}] }, "2026-12-04").reason, "full");
  assert.equal(papInviteState({ off: true, expires: "2027-01-01" }, "2026-12-04").reason, "off");
  assert.equal(papFieldDate("2027-06-30"), "2027-06-30");
  assert.equal(papFieldDate(Date.parse("2027-06-30T00:00:00Z")), "2027-06-30");
  assert.equal(papStrictDate("1930"), ""); assert.equal(papStrictDate("3"), ""); assert.equal(papStrictDate("https://x/#login=abc"), "");
  assert.equal(papStrictDate("2027-12-31"), "2027-12-31"); assert.equal(papStrictDate(Date.parse("2027-12-31T00:00:00Z")), "2027-12-31");
});

test("invite link: list member in at once, others pending, approve, reject, expiry, off, new link", async () => {
  assert.equal((await call("/admin/pap/invite", { body: { expires: day(30) }, headers: { Origin: "", "Sec-Fetch-Site": "same-origin" } })).status, 401);
  let r = await adm("/admin/pap/invite", { expires: day(30), max: "" });
  assert.equal(r.status, 200, JSON.stringify(r.d));
  const code = r.d.invite.code;
  assert.ok(r.d.invite.link.startsWith("https://valuationsecrets.co.uk/pap-join#" + code));
  let st = await (await call("/pap/invite?c=" + code, { method: "GET" })).json();
  assert.equal(st.open, true);

  // On the PAP list: Partner straight away, until their licence end date, invite tag, setup email.
  calls.length = 0;
  r = await join({ c: code, name: "Lisa List", email: "On@List.com" });
  assert.equal(r.d.status, "approved", JSON.stringify(r.d));
  const up = calls.find((c) => c.url.endsWith("/contacts/upsert"));
  assert.deepEqual(up.body.tags, ["pap member - vs invite"]);
  assert.ok(calls.some((c) => c.url.includes("/tags") && c.body && c.body.tags && c.body.tags[0] === "vs-account-setup"), "Create your account email");
  const lisa = JSON.parse(env.USAGE._m.get("member:ct000001"));
  assert.equal(lisa.status, "pap"); assert.equal(lisa.pap.until, day(300)); assert.equal(lisa.pap.via, code);

  // Again: friendly "already signed up", no second member.
  r = await join({ c: code, name: "Lisa List", email: "on@list.com" });
  assert.match(r.d.message, /already signed up/);

  // Not on the list, or licence already ended: pending, GHL contact with the waiting tag, no access.
  calls.length = 0;
  r = await join({ c: code, name: "Fred Forward", email: "fred@x.com" });
  assert.equal(r.d.status, "pending");
  assert.deepEqual(calls.find((c) => c.url.endsWith("/contacts/upsert")).body.tags, ["pap invite - waiting approval"]);
  r = await join({ c: code, name: "Olive Old", email: "old@list.com" });
  assert.equal(r.d.status, "pending");
  r = await join({ c: code, name: "X", email: "bad" });
  assert.equal(r.status, 400);

  // Admin sees all three, approves Fred with a date, rejects Olive.
  let list = (await adm("/admin/pap", null, "GET")).d;
  const inv = list.invites.find((i) => i.code === code);
  assert.equal(inv.count, 3); assert.equal(inv.pending, 2);
  assert.ok(list.members.find((m) => m.email === "on@list.com" && m.via === code));
  r = await adm("/admin/pap/invite/approve", { code, email: "fred@x.com", until: day(100) });
  assert.equal(r.status, 200, JSON.stringify(r.d));
  assert.equal(r.d.invite.signups.find((s) => s.email === "fred@x.com").status, "approved");
  r = await adm("/admin/pap/invite/reject", { code, email: "old@list.com" });
  assert.equal(r.d.invite.signups.find((s) => s.email === "old@list.com").status, "rejected");
  list = (await adm("/admin/pap", null, "GET")).d;
  const fred = list.members.find((m) => m.email === "fred@x.com");
  assert.equal(fred.on, true); assert.equal(fred.until, day(100));

  // Remove access from someone who shouldn't have it (End access now).
  r = await adm("/admin/pap/end", { id: fred.id });
  assert.equal(r.d.member.on, false);

  // Expired link: friendly message, no sign-up.
  await adm("/admin/pap/invite/update", { code, expires: day(-1) });
  st = await (await call("/pap/invite?c=" + code, { method: "GET" })).json();
  assert.equal(st.open, false); assert.equal(st.reason, "expired"); assert.match(st.message, /expired/);
  r = await join({ c: code, name: "Late Larry", email: "larry@x.com" });
  assert.equal(r.status, 410);

  // Max sign-ups, turning off, and a new link turning the old one off.
  await adm("/admin/pap/invite/update", { code, expires: day(10), max: 3 });
  r = await join({ c: code, name: "Fourth Person", email: "four@x.com" });
  assert.equal(r.status, 410); assert.match(r.d.error, /limit/);
  r = await adm("/admin/pap/invite", { expires: day(60), max: 50 });
  const code2 = r.d.invite.code;
  st = await (await call("/pap/invite?c=" + code, { method: "GET" })).json();
  assert.equal(st.reason, "off");
  r = await adm("/admin/pap/invite/update", { code: code2, off: true });
  assert.equal(r.d.invite.open, false);
  st = await (await call("/pap/invite?c=nonsense1", { method: "GET" })).json();
  assert.equal(st.reason, "unknown");
  // Other websites can't use the join routes.
  assert.equal((await call("/pap/join", { body: { c: code2 }, headers: { Origin: "https://evil.example" } })).status, 403);
});

test("rate limit per connection", async () => {
  const { d } = await adm("/admin/pap/invite", { expires: day(5) });
  let last;
  for (let i = 0; i < 11; i++) last = await join({ c: d.invite.code, name: "Spam Person", email: `s${i}@x.com` }, "9.9.9.9");
  assert.equal(last.status, 429);
});

test("list check works without the field list scope (uses the contact's date value)", async () => {
  const env2 = { ...env, USAGE: kv() };
  const saved = globalThis.fetch;
  globalThis.fetch = async (u, init) => {
    u = String(u);
    if (u.includes("/customFields")) return new Response("{}", { status: 401 });
    if (u.includes("/contacts/search/duplicate")) return new Response(JSON.stringify({ contact: { id: "cz1", customFields: [{ id: "a", value: "1930" }, { id: "b", value: "https://x/#login=1" }, { id: "c", value: Date.parse(day(400) + "T00:00:00Z") }] } }));
    if (u.endsWith("/contacts/upsert")) return new Response(JSON.stringify({ contact: { id: "cz1" } }));
    return new Response("{}");
  };
  const a = await worker.fetch(new Request("https://w/admin/pap/invite", { method: "POST", headers: { ...admin, "content-type": "application/json" }, body: JSON.stringify({ expires: day(5) }) }), env2, {});
  const code = (await a.json()).invite.code;
  const r = await worker.fetch(new Request("https://w/pap/join", { method: "POST", headers: { Origin: ORIGIN, "content-type": "application/json", "CF-Connecting-IP": "7.7.7.7" }, body: JSON.stringify({ c: code, name: "No Scope", email: "ns@x.com" }) }), env2, {});
  const d = await r.json();
  globalThis.fetch = saved;
  assert.equal(d.status, "approved", JSON.stringify(d));
  assert.equal(JSON.parse(env2.USAGE._m.get("member:cz1")).pap.until, day(400));
});
