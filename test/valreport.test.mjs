import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { valrepAssess, valrepClean, valrepHouse, valrepRules } from "../worker.js";

function kv() {
  const m = new Map(), meta = new Map();
  return {
    get: async (k) => (m.has(k) ? m.get(k) : null),
    getWithMetadata: async (k) => ({ value: m.has(k) ? m.get(k) : null, metadata: meta.get(k) || null }),
    put: async (k, v, o) => { m.set(k, v); if (o && o.metadata) meta.set(k, o.metadata); },
    delete: async (k) => { m.delete(k); },
    list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }),
    _m: m,
  };
}
const SITE = "https://valuationsecrets.co.uk";
const ADMIN = "a".repeat(40);
let reply = {};
globalThis.fetch = async (u) => {
  if (String(u).includes("anthropic")) return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(reply) }] }), { status: 200 });
  return new Response("{}", { status: 200 });
};
async function memberToken(env) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`member1.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `member1.${exp}.${sig}`;
}
const pdf = (extra) => Buffer.from("%PDF-1.4 test report " + (extra || "")).toString("base64");
const goodRead = {
  isValuationDocument: true, documentType: "lender_valuation", address: "14 High Street", postcode: "ls6 3hn", valuationDate: "2026-12-01",
  marketValue: 235000, lender: "Example Bank", valuerFirm: "Example Surveyors", ricsRegulated: true, borrower: "Jane Smith",
  comparables: [{ address: "10 High Street", postcode: "LS6 3HN", price: 230000, date: "2026-06" }],
};
function setup(vars) {
  const env = { USAGE: kv(), ALLOWED_ORIGINS: SITE, MEMBER_SECRET: "s".repeat(40), ANTHROPIC_API_KEY: "k", ADMIN_KEY: ADMIN, VALREPORTS: "1", ...vars };
  env.USAGE._m.set("pdrecent:member1", JSON.stringify([{ key: "pd:a", at: "2026-11-20T10:00:00Z", postcode: "LS6 3HN", address: "14 High Street", saleValue: 240000, confidence: "Medium" }]));
  return env;
}
async function upload(env, body) {
  const H = { Origin: SITE, "X-Member-Token": await memberToken(env), "content-type": "application/json" };
  const res = await worker.fetch(new Request("https://w/pd/valreport", { method: "POST", headers: H, body: JSON.stringify(body) }), env, {});
  return { status: res.status, d: await res.json() };
}
const admin = (env, path, body) => worker.fetch(new Request("https://w" + path, { method: body ? "POST" : "GET", headers: { Origin: "https://w", Authorization: "Bearer " + ADMIN, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), env, {});

test("house matching tells flats and numbers apart", () => {
  assert.equal(valrepHouse("14 High Street"), "14");
  assert.equal(valrepHouse("Flat 2, 14 High Street"), "2/14");
  assert.equal(valrepHouse("Rose Cottage, Mill Lane"), "rose cottage");
});

test("the reader's reply keeps no names or loan details", () => {
  const c = valrepClean({ ...goodRead, loanAmount: 150000, borrower: "Jane Smith" });
  assert.equal(c.postcode, "LS6 3HN");
  assert.ok(!JSON.stringify(c).includes("Jane"));
  assert.equal(c.loanAmount, undefined);
});

test("a full report on a valued home is credited at once; the same home can't be rewarded twice", async () => {
  const env = setup();
  reply = goodRead;
  let r = await upload(env, { key: "pd:a", consent: true, files: [{ name: "val.pdf", data: pdf() }] });
  assert.equal(r.status, 200, JSON.stringify(r.d));
  assert.equal(r.d.status, "approved");
  assert.equal(r.d.reward, 5);
  const t = JSON.parse(env.USAGE._m.get("topup:member1"));
  assert.equal(t.grants[0].left, 5);
  assert.equal(t.grants[0].product, "Valuation report reward");
  r = await upload(env, { key: "pd:a", consent: true, files: [{ name: "val.pdf", data: pdf("2") }] });
  assert.equal(r.status, 409);
  // Admin takes it back: credits removed.
  const list = await (await admin(env, "/admin/valreports")).json();
  assert.equal(list.reports.length, 1);
  assert.equal(list.benchmark.n, 1);
  const res = await admin(env, "/admin/valreports/decide", { rid: list.reports[0].rid, action: "revoke", reason: "test" });
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(env.USAGE._m.get("topup:member1")).grants[0].left, 0);
});

test("needs the consent tick and a home from Saved Properties", async () => {
  const env = setup();
  reply = goodRead;
  assert.equal((await upload(env, { key: "pd:a", files: [{ name: "v.pdf", data: pdf() }] })).status, 400);
  assert.equal((await upload(env, { key: "pd:zz", consent: true, files: [{ name: "v.pdf", data: pdf() }] })).status, 404);
  assert.equal((await upload(env, { key: "pd:a", consent: true, files: [{ name: "v.txt", data: Buffer.from("hello").toString("base64") }] })).status, 400);
});

test("a different house or a figure far from ours waits for review; figure-only earns the smaller reward", async () => {
  let env = setup();
  reply = { ...goodRead, address: "16 High Street" };
  let r = await upload(env, { key: "pd:a", consent: true, files: [{ name: "v.pdf", data: pdf() }] });
  assert.equal(r.d.status, "pending");
  assert.equal(env.USAGE._m.get("topup:member1"), undefined, "no credits until approved");
  const list = await (await admin(env, "/admin/valreports")).json();
  await admin(env, "/admin/valreports/decide", { rid: list.reports[0].rid, action: "approve" });
  assert.equal(JSON.parse(env.USAGE._m.get("topup:member1")).grants[0].left, 5);

  env = setup();
  reply = { ...goodRead, documentType: "mortgage_offer", comparables: [] };
  r = await upload(env, { key: "pd:a", consent: true, files: [{ name: "offer.pdf", data: pdf() }] });
  assert.equal(r.d.status, "approved");
  assert.equal(r.d.reward, 2);

  env = setup();
  reply = { ...goodRead, marketValue: 400000 };
  r = await upload(env, { key: "pd:a", consent: true, files: [{ name: "v.pdf", data: pdf() }] });
  assert.equal(r.d.status, "pending");
});

test("not a valuation document is turned down; switched off answers 404", async () => {
  let env = setup();
  reply = { isValuationDocument: false, documentType: "other" };
  const r = await upload(env, { key: "pd:a", consent: true, files: [{ name: "v.pdf", data: pdf() }] });
  assert.equal(r.d.status, "rejected");
  env = setup({ VALREPORTS: undefined });
  assert.equal((await upload(env, { key: "pd:a", consent: true, files: [{ name: "v.pdf", data: pdf() }] })).status, 404);
});

test("monthly cap and rules from vars", () => {
  const rules = valrepRules({ VALREP_FULL: "10", VALREP_CAP: "1" });
  assert.equal(rules.full, 10);
  const a = valrepAssess(valrepClean(goodRead), { postcode: "LS6 3HN", address: "14 High Street", at: "2026-11-20T10:00:00Z", saleValue: 240000 }, rules, { monthCount: 1, now: Date.parse("2026-12-05") });
  assert.equal(a.status, "no_reward");
  assert.equal(a.reward, 0);
});

test("avm-stats carries report counts only", async () => {
  const env = setup();
  reply = goodRead;
  await upload(env, { key: "pd:a", consent: true, files: [{ name: "v.pdf", data: pdf() }] });
  const res = await worker.fetch(new Request("https://w/avm-stats?fresh=1"), env, {});
  const d = await res.json();
  assert.deepEqual(d.valReports, { total: 1, autoCredited: 1, approved: 1, awaitingReview: 0, rejected: 0, noReward: 0 });
  assert.ok(!JSON.stringify(d.valReports).includes("member1"));
});
