# vs-valuation

Cloudflare Worker behind valuationsecrets.co.uk: live checks, Equity X-Ray requests, PropertyData valuations and our own AVM.

- `worker.js` is the whole Worker (paste into the Cloudflare editor, or deploy with Wrangler).
- Tests: `node --test test/*.test.mjs` (no install needed, Node 20+).

## AVM settings (Worker variables)
- `AVM_ENABLED=1` adds refinance (GDV) and resale (flip) values to `/pd/value` (+2 PropertyData credits per new postcode, cached 30 days).
- `AVM_ASIS=1` also uses our own as-is value as the headline figure. Leave off until the back-test is signed off.
- `AVM_TEST_OPEN=1` opens `GET /avm-test?postcode=...` and `GET /avm-test/summary` for back-testing (no addresses returned; max `AVM_TEST_DAILY`, default 30, new areas a day). Switch off after testing.
- `AVM_CALIBRATION` (default 0.96, from the 3 Dec 2026 back-test) scales all three values. `/avm-test/summary?cal=1` recomputes the cached back-test without it. Price ranges are now ±12% (high), ±17% (medium), ±25% (low confidence).
