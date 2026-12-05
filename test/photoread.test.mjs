import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { photoReadStats } from "../worker.js";

function kv() { const m = new Map(); return { get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }), _m: m }; }
async function memberToken(env) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`member1.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `member1.${exp}.${sig}`;
}

const IMG = { media_type: "image/jpeg", data: "QUJD" };
const reply = JSON.stringify({ condition: 3, finishQuality: "average", conditionNotes: ["tidy"], bedrooms: 3 });
let plan = [];
globalThis.fetch = async () => { const r = plan.shift() || "ok"; if (r === "busy") return new Response("overloaded", { status: 529 }); if (r === "bad") return new Response("nope", { status: 400 });
  if (r === "cut") return new Response(JSON.stringify({ content: [{ type: "text", text: '{"condition": 3, "finishQuality": "av' }], stop_reason: "max_tokens" }), { status: 200 });
  return new Response(JSON.stringify({ content: [{ type: "text", text: reply }], stop_reason: "end_turn" }), { status: 200 }); };
async function read(env, tok) { return worker.fetch(new Request("https://w/pd/listing-read", { method: "POST", headers: { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": tok }, body: JSON.stringify({ images: [IMG], postcode: "BA21 3NH" }) }), env, {}); }
async function logs(env) { const l = await env.USAGE.list({ prefix: "lreadlog:" }); return Promise.all(l.keys.map(async (k) => JSON.parse(await env.USAGE.get(k.name)))); }

test("listing read retries once when busy or cut off, and logs every read", async () => {
  const env = { USAGE: kv(), ANTHROPIC_API_KEY: "k", ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40) };
  const tok = await memberToken(env);
  plan = ["busy", "ok"]; let res = await read(env, tok); assert.equal(res.status, 200);
  plan = ["cut", "ok"]; res = await read(env, tok); assert.equal(res.status, 200);
  plan = ["busy", "busy"]; res = await read(env, tok); assert.equal(res.status, 502);
  plan = ["bad", "ok"]; res = await read(env, tok); assert.equal(res.status, 502); // a 400 is not retried
  const L = await logs(env);
  assert.equal(L.length, 4);
  assert.equal(L.filter((x) => x.ok).length, 2);
  assert.ok(L.every((x) => x.images === 1 && x.pc === "BA21 3NH"));
  assert.equal(L.filter((x) => x.ok && x.tries === 2).length, 2);
  // failed reads don't use up the member's or the global daily count
  const day = new Date().toISOString().slice(0, 10);
  assert.equal(await env.USAGE.get(`lread:${day}:member1`), "2");
  assert.equal(await env.USAGE.get(`lread:${day}:all`), "2");
  const st = photoReadStats(L, Date.now());
  assert.equal(st.day.total, 4); assert.equal(st.day.failed, 2); assert.equal(st.day.retried, 2); assert.equal(st.day.failRate, 50);
  assert.equal(st.recentFailures.length, 2);
});
