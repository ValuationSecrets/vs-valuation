import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { cleanBrand, jpegInfo, reportPdf, reportRecord, rpPalette } from "../worker.js";

function kv() { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), put: async (k, v) => { m.set(k, v); }, delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix || "")).map((name) => ({ name })), list_complete: true }) }; }
async function memberToken(env, id) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.MEMBER_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${exp}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${id}.${exp}.${sig}`;
}
const LOGO = readFileSync(new URL("./fixtures/brand-logo.jpg", import.meta.url)).toString("base64");
async function setup(plan) {
  const env = { USAGE: kv(), ALLOWED_ORIGINS: "https://valuationsecrets.co.uk", MEMBER_SECRET: "s".repeat(40), PRICING_V2: "1" };
  await env.USAGE.put("member:part01", JSON.stringify({ id: "part01", email: "a@b.co", plan, status: "active", active: true }));
  const H = { Origin: "https://valuationsecrets.co.uk", "X-Member-Token": await memberToken(env, "part01"), "content-type": "application/json" };
  const call = (path, b) => worker.fetch(new Request("https://w" + path, b ? { method: "POST", headers: H, body: JSON.stringify(b) } : { headers: H }), env, {});
  return { env, call };
}

test("brand details are cleaned and checked", () => {
  assert.equal(cleanBrand({ on: true, name: "" }).error, "Please add your company name.");
  assert.ok(cleanBrand({ name: "X", email: "nope" }).error);
  const r = cleanBrand({ name: " Northgate  Ltd ", web: "https://northgate.example/", colour: "#7a1f3d", accent: "bad" }).brand;
  assert.deepEqual([r.name, r.web, r.colour, r.accent, r.on], ["Northgate Ltd", "northgate.example", "#7A1F3D", "#7A1F3D", true]);
});

test("jpeg size is read from the frame header", () => {
  assert.deepEqual(jpegInfo(atob(LOGO)), { w: 600, h: 180, comps: 3 });
  assert.equal(jpegInfo("not a jpeg"), null);
});

test("only Partner members can set their branding", async () => {
  const { call } = await setup("pro");
  const r = await call("/auth/account/brand", { brand: { name: "Northgate" } });
  assert.equal(r.status, 403);
  assert.equal((await (await call("/auth/account")).json()).account.brandAllowed, false);
});

test("Partner sets branding and logo; reports and X-Ray requests carry it", async () => {
  const { env, call } = await setup("partner");
  let r = await call("/auth/account/brand", { brand: { name: "Northgate", phone: "0113 496 0000", colour: "#7A1F3D", accent: "#C08A2B" } });
  assert.equal(r.status, 200);
  r = await call("/auth/account/brand-logo", { logo: "data:image/png;base64,AAAA" });
  assert.equal(r.status, 400);
  r = await call("/auth/account/brand-logo", { logo: "data:image/jpeg;base64," + LOGO });
  const acc = (await r.json()).account;
  assert.equal(acc.brand.hasLogo, true);
  assert.equal(acc.brand.name, "Northgate");
  const got = await (await call("/auth/account/brand-logo")).json();
  assert.ok(got.logo.endsWith(LOGO));
  const m = JSON.parse(env.USAGE.m.get("member:part01"));
  assert.deepEqual([m.brand.logo.w, m.brand.logo.h], [600, 180]);
  // Changing the details keeps the logo.
  await call("/auth/account/brand", { brand: { name: "Northgate Partners", colour: "#7A1F3D" } });
  assert.ok(JSON.parse(env.USAGE.m.get("member:part01")).brand.logo);
  // Removing the logo.
  r = await call("/auth/account/brand-logo", { logo: null });
  assert.equal((await r.json()).account.brand.hasLogo, false);
  assert.equal(env.USAGE.m.has("brandlogo:part01"), false);
});

test("branded report PDF: Partner's logo and name, no Valuation Secrets", () => {
  const out = { postcode: "LS6 3HN", address: "10 Bennett Road", details: {}, saleValue: 395000, confidence: "medium" };
  const r = reportRecord(out, "a".repeat(20), "m1", "2026-12-04T10:00:00Z");
  const plain = Array.from(reportPdf(r), (c) => String.fromCharCode(c)).join("");
  assert.ok(/\/Subtype \/Image \/Width 640 \/Height 192/.test(plain), "Valuation Secrets logo on the plain report");
  r.brand = { name: "Northgate Property Partners", phone: "0113 496 0000", colour: "#7A1F3D", accent: "#C08A2B", logo: { b64: LOGO, w: 600, h: 180 } };
  const s = Array.from(reportPdf(r), (c) => String.fromCharCode(c)).join("");
  assert.ok(!/valuation secrets|wealth dragons|instant valuation/i.test(s));
  assert.ok(s.includes("/Subtype /Image /Width 600 /Height 180") && s.includes("/DCTDecode"));
  assert.ok(s.includes("Prepared by Northgate Property Partners"));
  const xref = Number(/startxref\n(\d+)/.exec(s)[1]);
  const offs = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(s.slice(o).startsWith(`${i + 1} 0 obj`)));
});

test("very light brand colours fall back to dark text", () => {
  assert.equal(rpPalette({ colour: "#FFEE99" }).deep, "#1F2D33");
  assert.equal(rpPalette({ colour: "#7A1F3D" }).deep, "#7A1F3D");
});
