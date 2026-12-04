import { test } from "node:test";
import assert from "node:assert/strict";
import { billingSubs, billingPayments } from "../worker.js";

test("billing reads Stripe snapshots for names, dates and receipts", () => {
  const subs = billingSubs({ data: [{
    _id: "s1", status: "trialing", amount: 19, currency: "GBP", liveMode: false, entitySourceName: "Valuation Secrets Membership Checkout",
    createdAt: "2026-12-03T16:50:00.000Z",
    subscriptionSnapshot: { start_date: 1764780600, current_period_end: 1765385400, trial_end: 1765385400, cancel_at_period_end: false,
      items: { data: [{ price: { nickname: "Starter monthly", recurring: { interval: "month" }, product: { name: "Starter" } } }] } },
  }] });
  assert.equal(subs[0].name, "Starter monthly");
  assert.equal(subs[0].interval, "month");
  assert.equal(subs[0].next, new Date(1765385400 * 1000).toISOString());
  assert.equal(subs[0].trialEnd, new Date(1765385400 * 1000).toISOString());
  assert.equal(subs[0].test, true);
  const pays = billingPayments({ data: [{
    _id: "t1", status: "succeeded", amount: 5, currency: "GBP", liveMode: true, entitySourceName: "Funnel",
    fulfilledAt: "2026-12-04T10:00:00.000Z", paymentMethod: { card: { brand: "visa", last4: "4242" } },
    chargeSnapshot: { lines: { data: [{ description: "1 × Valuation top-up (at £5.00 / month)" }] }, hosted_invoice_url: "https://invoice.stripe.com/i/x", invoice_pdf: "https://pay.stripe.com/x.pdf" },
  }] });
  assert.equal(pays[0].name, "Valuation top-up");
  assert.equal(pays[0].receipt, "https://invoice.stripe.com/i/x");
  assert.equal(pays[0].pdf, "https://pay.stripe.com/x.pdf");
  assert.equal(pays[0].card.last4, "4242");
  assert.equal(pays[0].test, false);
});

test("billing uses GHL's own subscription record for name, interval and next charge", async () => {
  const { nextFromRule } = await import("../worker.js");
  const now = Date.parse("2026-12-04T12:00:00Z");
  assert.equal(nextFromRule({ intervalType: "monthly", interval: 1, startDate: "2026-11-06" }, null, now), "2026-12-06T00:00:00.000Z");
  assert.equal(nextFromRule({ intervalType: "yearly", interval: 1, startDate: "2026-03-01" }, null, now), "2027-03-01T00:00:00.000Z");
  assert.equal(nextFromRule({}, "2026-12-10T09:00:00Z", now), "2026-12-10T09:00:00.000Z");
  const subs = billingSubs({ data: [{ _id: "s2", status: "active", amount: 39, entitySourceName: "Valuation Secrets Membership Checkout",
    recurringProduct: { name: "Pro monthly" }, schedule: { rrule: { intervalType: "monthly", interval: 1, startDate: "2026-11-06" } } }] });
  assert.equal(subs[0].name, "Pro monthly");
  assert.equal(subs[0].interval, "month");
  assert.ok(subs[0].next);
});

test("next payment is worked out when GHL leaves it out", async () => {
  const { estimateNext } = await import("../worker.js");
  const now = Date.parse("2026-12-04T15:00:00Z");
  assert.equal(estimateNext({ status: "trialing", name: "Valuation Secrets Starter", started: "2026-12-03T16:53:16.000Z" }, "monthly", now).next, "2026-12-10T16:53:16.000Z");
  assert.equal(estimateNext({ status: "active", name: "Valuation Secrets Starter", started: "2026-11-06T14:59:00.000Z" }, "monthly", now).next, "2026-12-13T14:59:00.000Z");
  assert.equal(estimateNext({ status: "active", name: "Valuation Secrets Pro", started: "2026-11-06T14:59:00.000Z" }, "monthly", now).next, "2026-12-06T14:59:00.000Z");
  assert.equal(estimateNext({ status: "active", name: "Valuation Secrets Pro", started: "2026-03-01T10:00:00.000Z" }, "annual", now).next, "2027-03-01T10:00:00.000Z");
  assert.deepEqual(estimateNext({ status: "canceled", name: "Pro", started: "2026-11-06T14:59:00.000Z" }, "monthly", now), {});
});
