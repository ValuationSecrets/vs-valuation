import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { supportClean, SUPPORT_GUIDE } from "../worker.js";

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }), _m: m }; }
const ORIGIN = "https://valuationsecrets.co.uk";
let calls = [];
let modelReply = "Hello";
globalThis.fetch = async (u, init) => {
  const url = String(u);
  calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null });
  if (url.includes("anthropic")) return new Response(JSON.stringify({ content: [{ type: "text", text: modelReply }] }), { status: 200 });
  if (url.includes("/contacts/upsert")) return new Response(JSON.stringify({ contact: { id: "newcontact1" } }), { status: 200 });
  return new Response("{}", { status: 200 });
};
async function token(env, id) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${id}.${exp}.${sig}`;
}
function envFor() {
  return { USAGE: kv(), ALLOWED_ORIGINS: ORIGIN, MEMBER_SECRET: "s".repeat(40), ANTHROPIC_API_KEY: "k", GHL_API_TOKEN: "g", PRICING_V2: "1" };
}
async function call(env, path, body, tok) {
  const headers = { Origin: ORIGIN, "content-type": "application/json" };
  if (tok) headers["X-Member-Token"] = tok;
  const res = await worker.fetch(new Request("https://w" + path, { method: "POST", headers, body: JSON.stringify(body) }), env, { waitUntil() {} });
  return { status: res.status, d: await res.json() };
}

test("guide follows site rules", () => {
  assert.ok(!/claude|anthropic|hometrack|auction|\bEIG\b|AI check/i.test(SUPPORT_GUIDE));
  assert.ok(!/[—–]/.test(SUPPORT_GUIDE), "no long dashes");
});

test("supportClean strips dashes, spots the team marker and blocks banned names", () => {
  const a = supportClean("Check the floor area — it matters most.\n[[TEAM]]");
  assert.equal(a.handoff, true);
  assert.equal(a.reply, "Check the floor area, it matters most.");
  const b = supportClean("I am built on Claude by Anthropic.");
  assert.equal(b.handoff, true);
  assert.ok(!/claude|anthropic/i.test(b.reply));
  assert.equal(supportClean("We never run an auction.").handoff, true);
  assert.equal(supportClean("Plain answer.").handoff, false);
});

test("signed-in member chat sends plan and usage to the assistant", async () => {
  const env = envFor();
  await env.USAGE.put("member:member1", JSON.stringify({ id: "member1", email: "a@b.co", name: "Ann", plan: "pro", status: "active", active: true }));
  await env.USAGE.put(`pdv:${new Date().toISOString().slice(0, 7)}:member1`, "7");
  calls = []; modelReply = "You have 18 valuations left this month.";
  const { status, d } = await call(env, "/support/chat", { messages: [{ role: "user", content: "How many valuations do I have left?" }], page: "instant-valuation" }, await token(env, "member1"));
  assert.equal(status, 200, JSON.stringify(d));
  assert.equal(d.handoff, false);
  const sent = calls.find((c) => c.url.includes("anthropic")).body;
  assert.equal(sent.model, "claude-haiku-5-5");
  assert.ok(!sent.tools, "no web search");
  assert.match(sent.messages[0].content, /Plan: Pro/);
  assert.match(sent.messages[0].content, /7 used of 25/);
  assert.match(sent.system, /<guide>/);
});

test("visitor chat works without a token and is capped per IP", async () => {
  const env = envFor();
  modelReply = "Press Forgot password? on the Sign in screen.";
  for (let i = 0; i < 15; i++) {
    const r = await call(env, "/support/chat", { messages: [{ role: "user", content: "I can't sign in" }] });
    assert.equal(r.status, 200);
  }
  const r = await call(env, "/support/chat", { messages: [{ role: "user", content: "again" }] });
  assert.equal(r.status, 429);
  assert.equal(r.d.handoff, true);
});

test("member support request adds a note and the tag on their GHL contact and is kept for admin", async () => {
  const env = envFor();
  await env.USAGE.put("member:member1", JSON.stringify({ id: "member1", email: "a@b.co", name: "Ann", plan: "pro", status: "active", active: true }));
  calls = [];
  const { status, d } = await call(env, "/support/request", { message: "Please refund my last charge", transcript: [{ role: "user", content: "refund?" }, { role: "assistant", content: "Our team can help." }], page: "account" }, await token(env, "member1"));
  assert.equal(status, 200, JSON.stringify(d));
  assert.equal(d.sentToTeam, true);
  assert.match(d.message, /a@b\.co/);
  const note = calls.find((c) => c.url.endsWith("/contacts/member1/notes"));
  assert.ok(note && /refund my last charge/.test(note.body.body) && /Help assistant: Our team can help\./.test(note.body.body));
  assert.ok(calls.some((c) => c.url.endsWith("/contacts/member1/tags") && c.init.method === "POST" && c.body.tags[0] === "vs-support-request"));
  assert.ok(calls.some((c) => c.url.endsWith("/contacts/member1") && c.init.method === "PUT" && c.body.customFields[0].key === "vs_support_request" && /refund my last charge/.test(c.body.customFields[0].field_value)));
  const saved = [...env.USAGE._m.keys()].filter((k) => k.startsWith("suppreq:"));
  assert.equal(saved.length, 1);
  const adm = await worker.fetch(new Request("https://w/admin/support", { headers: { Origin: ORIGIN, Authorization: "Bearer " + "a".repeat(40) } }), { ...env, ADMIN_KEY: "a".repeat(40) }, {});
  const list = await adm.json();
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].email, "a@b.co");
});

test("visitor support request needs an email and creates the GHL contact", async () => {
  const env = envFor();
  const bad = await call(env, "/support/request", { message: "help" });
  assert.equal(bad.status, 400);
  calls = [];
  const ok = await call(env, "/support/request", { message: "My reset link never arrives", email: "Visitor@Example.com", name: "Vi Sitor" });
  assert.equal(ok.status, 200, JSON.stringify(ok.d));
  assert.ok(calls.some((c) => c.url.endsWith("/contacts/upsert") && c.body.email === "visitor@example.com"));
  assert.ok(calls.some((c) => c.url.endsWith("/contacts/newcontact1/notes")));
});

test("other sites cannot use help", async () => {
  const env = envFor();
  const res = await worker.fetch(new Request("https://w/support/chat", { method: "POST", headers: { Origin: "https://evil.example", "content-type": "application/json" }, body: "{}" }), env, {});
  assert.equal(res.status, 403);
});

test("supportClean keeps bullet lists", () => {
  assert.equal(supportClean("Try this:\n- floor area\n- condition").reply, "Try this:\n- floor area\n- condition");
  assert.equal(supportClean("Area - check it").reply, "Area, check it");
});

test("a cut-off reply keeps whole lines and offers the team", async () => {
  const { supportTrimCut } = await import("../worker.js");
  const r = supportClean(supportTrimCut("Check these:\n1. Floor area first.\n2. Condition.\n3. **Com"));
  assert.equal(r.handoff, true);
  assert.ok(!r.reply.includes("**Com"));
  assert.match(r.reply, /2\. Condition\./);
});
