# vs-valuation

Cloudflare Worker behind valuationsecrets.co.uk: live checks, Equity X-Ray requests, PropertyData valuations and our own AVM.

- `worker.js` is the whole Worker (paste into the Cloudflare editor, or deploy with Wrangler).
- Tests: `node --test test/*.test.mjs` (no install needed, Node 20+).

## AVM settings (Worker variables)
- `AVM_ENABLED=1` adds refinance (GDV) and resale (flip) values to `/pd/value` (+2 PropertyData credits per new postcode, cached 30 days).
- `AVM_ASIS=1` also uses our own as-is value as the headline figure. Leave off until the back-test is signed off.
- `AVM_TEST_OPEN=1` opens `GET /avm-test?postcode=...` and `GET /avm-test/summary` for back-testing (no addresses returned; max `AVM_TEST_DAILY`, default 30, new areas a day). Switch off after testing.
- `AVM_CALIBRATION` (default 0.96, from the 3 Dec 2026 back-test) scales all three values. `/avm-test/summary?cal=1` recomputes the cached back-test without it. Price ranges are now ±12% (high), ±17% (medium), ±25% (low confidence).
- `GET /avm-test/repeat` (same switch) checks GDV and resale against homes that sold twice with a big jump (likely refurbished), from cached data only. `?min=0.15` sets the jump; `?wide=1&pc=POSTCODE` adds three floor-area bands of sold prices for that area (3 credits, cached).

## Members and sign-in (GHL)
GHL takes payments and sends emails; the Worker keeps the member list and signs members in with email and password (PBKDF2 hash in KV). New members get a "Create your account" email after checkout; "Forgot password?" emails a one-hour link. Routes and settings are listed at the top of the "Members" section at the end of `worker.js`.
- New secrets: `GHL_WEBHOOK_SECRET` (also typed into the GHL webhook header `X-VS-Secret`), `GHL_API_TOKEN` (GHL private integration, contacts read/write).
- New vars: `GHL_LOGIN_FIELD_ID` (contact custom field "VS login link"), optional `GHL_LOGIN_TAG` (reset email workflow, default `vs-login-link`), optional `GHL_SETUP_TAG` (create-account email workflow, default `vs-account-setup`), `SITE_URL`.
- Per-plan monthly allowances (`PLAN_LIMITS`) replace `PD_MONTHLY_LIMIT` and `MONTHLY_LIMIT` for members with a record; tokens made by `/admin/sign` for ids without one keep the old limits.

## Admin Dashboard
Private page at `https://<worker>/admin`, behind `ADMIN_KEY` (kept in the browser tab only). Tabs: Overview, Members, Valuations, Plans. Routes are listed at the top of the "Admin Dashboard" section near the end of `worker.js`.
- The page source is `admin/admin.html`. After editing it, run `node scripts/embed-admin.mjs` to copy it into `worker.js` (a test fails if they differ).
- Each new Instant Valuation is logged as `vlog:` (kept 400 days). Older ones come from each member's last 50.
- Extra allowance for one member this month: `bonus:<YYYY-MM>:<id>`, added to the plan allowance.
- Billing stays in Stripe through GHL; the dashboard changes access, not billing.
