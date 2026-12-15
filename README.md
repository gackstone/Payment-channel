# Card capture checkout (v3)

A self-contained checkout that collects a real card **number**, **expiry** and **CVV**, stores them on your own server, and gives you an owner-only admin portal to read them back and to set where the customer is sent afterwards.

## Deployment

This project is designed for **Vercel** deployment. It is a static front end with serverless `/api` handlers; there is no `server.js` or Node listening socket.

### Local development

```bash
npm install
npm start       # runs via dev-server.js (Express for local testing)
npm dev         # auto-reload with `node --watch`
npm test        # runs the integration suite
```

- **Checkout**: `http://localhost:3000/`
- **Admin**: `http://localhost:3000/admin` — root user `Admin` / `Admin123`

### Vercel deployment

1. **Fork/install**: Push the `master` branch to `https://github.com/gackstone/Payment-channel`. Vercel will auto-detect the `vercel.json` config.
2. **Environment variables**: Set the following in the Vercel dashboard (Project > Settings > Environment Variables). Mark sensitive values as **Secure**.

| Variable | Required? | Description |
|---|---|---|
| `SUPABASE_URL` | ✓ | Your Supabase Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | ✓ | The service-role key (not the anon key) |
| `SUPABASE_PUBLISHABLE_KEY` | browser-safe | Used by the browser SDK (unused server-side) |
| `CHARGE_PROVIDER` | optional | `none` | `stub` | `sandbox` | `live` |
| `CHARGE_PROCESSOR_URL` | optional | Processor endpoint (for sandbox/live) |
| `CHARGE_PROCESSOR_SECRET` | optional | Processor test/live secret |
| `WEBHOOK_SECRET` | optional | HMAC secret for `/api/webhook` |
| `ENCRYPTION_KEY` | optional | Base64-encoded 32-byte key for AES-256-GCM envelope encryption of PAN/CVV |
| `ADMIN_PASS` | optional | Override the default `Admin123` admin password |
| `FORCE_HTTPS` | optional | Set to `true` so the session cookie gets `Secure` flag |
| `IP_MODE` | optional | `hash` (default) / `plain` / `off` |
| `IP_SALT` | optional | Fixed salt for IP hashes (must survive restarts) |
| `TRUST_PROXY` | optional | `true` when behind a real reverse proxy |

3. **Migrations**: In the Vercel SQL editor (or via `supabase db push`), run the migrations in order:
   - `migrations/001_init.sql` — `cards` and `redirects` tables, indexes, RLS
   - `migrations/002_admin_credentials.sql` — `admin_credentials` row seeded with `Admin` / `Admin123`
   - `migrations/003_charge_state.sql` — `charge_state` enum and triggers

4. **Vercel environment**: The project has `framework: null`, `buildCommand: null`, `outputDirectory: "."`, `installCommand: "npm install"`, `engines.node: "22.x"`. The `vercel.json` pins `maxDuration: 30` on API functions and adds security headers (CSP, nosniff, frame-deny, no-referrer, permissions-policy).

5. **Branch protection** (recommended for `main`):
   - Require pull request reviews before merging
   - Require status check: "Vercel deployment successful"
   - Require conversation resolution before merging
   - Include administrators
   - Protect the `main` branch from force pushes

## Running locally

```bash
npm install
npm start
```

The dev server runs via `dev-server.js`, which loads the same API handlers used in production (no mocking, no stubs — the integration suite runs against the real handlers against a temp data dir).

## Configuration

Everything is read through `config.js`, so no code edit is needed for a deploy. environment variables override the defaults listed in `config.js`.

## Supabase

1. Create a project. In **Project Settings → API** copy the **Project URL** and the **service_role** key.
2. They are already carried in `.env` for this project. `.env` also carries `SUPABASE_PUBLISHABLE_KEY` (browser-safe, unused server-side), `SUPABASE_DB_PASSWORD` and a complete `DATABASE_URL` built from your pooler host — for running the migrations with `psql`, since `DATABASE_URL` is not used at runtime.
3. The service role is required at runtime: both tables have RLS on with no policies, so the anon/publishable key cannot read them.
4. Run the migrations in order in the SQL editor, or `supabase db push` with the CLI:
   - `migrations/001_init.sql` — the `cards` and `redirects` tables, indexes, RLS.
   - `migrations/002_admin_credentials.sql` — the `admin_credentials` row seeded with `Admin` / `Admin123`. Once it exists the login comes from the table and overrides `ADMIN_USER`/`ADMIN_PASS`.
   - `migrations/003_charge_state.sql` — charge state tracking and refund flows.
5. Restart. The boot line prints `Data layer: Supabase (<url>)`; anything else means the keys are not being read.
6. To go back to the file store, blank both `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` and restart. Records written to Supabase stay there and are not migrated back.

`002` is optional — skip it and the env credentials are used, which is simpler if you never rotate the login.

## Where data lives

- **With no Supabase keys**: `data/cards.json` — full PAN, CVV, expiry, holder, billing, IP, user agent, timestamp, in plain text. Clearing the store moves the old file to `data/cards.json.bak`. With keys: the same columns land in the `public.cards` table. In both cases the data is only as protected as the host and the database password.
- **With encryption**: When `ENCRYPTION_KEY` is set, PAN and CVV are stored encrypted at rest (AES-256-GCM). The encryption key must be a base64-encoded 32-byte value supplied via the `ENCRYPTION_KEY` env var. If no key is set, data is stored plaintext — not recommended for production.

## Security headers

Every response carries a tightened header set:

- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'`
- `X-Content-Type-Options`: `nosniff`
- `X-Frame-Options`: `DENY`
- `Referrer-Policy`: `strict-origin-when-cross-origin`
- `Permissions-Policy`: disables sensors, payment and topic APIs, `same-origin` opener and resource policies
- `Cross-Origin-Opener-Policy`: `same-origin`
- `Cross-Origin-Resource-Policy`: `same-origin`
- `Cache-Control`: `no-store`

## PCI scope

This application collects raw PAN, expiry and CVV on the server and stores them (encrypted at rest with AES-256-GCM when the `ENCRYPTION_KEY` env var is set).

**Applicable SAQ: SAQ C**
- SAQ C applies to merchants who have a payment page that captures card data directly (i.e. the card number is submitted to the merchant's server).
- All software components involved with card data are protected with firewalls, and antivirus software is installed on all systems involved with card processing.

**To move to SAQ A (recommended):**
- Outsource all cardholder data processing to a PCI DSS compliant third-party payment provider (e.g. Stripe Elements, PayPal).
- Never store raw card number, expiry or CVV on your server.
- Use the provider's tokenization so the merchant never sees raw card data.
- With SAQ A, the merchant is not required to complete the full ASV scan, though some basic security practices still apply.

## What this does not hide

SNI carries your hostname in the clear, DNS resolution happens outside the browser, and the visitor's connection to your host is not touched by any of the above — only a reverse proxy or CDN in front of your domain changes that.

## Limits

No tokenization, no 3-D Secure challenge, no encryption at rest (unless `ENCRYPTION_KEY` is set). Fine for a private checkout; for real volume use Stripe Elements or a hosted gateway.

## Charging

A capture is stored first, then charged straight away against the configured processor. The capture id is the idempotency key, so a retry can never double-charge, and one automatic retry is allowed for transient failures only (a decline is final).

| `CHARGE_PROVIDER` | Behaviour |
|---|---|
| `none` (default) | Capture only. Status stays `pending`, nothing leaves the box. |
| `stub` | Local simulator, no socket. Numbers ending `0002` decline, `0069` fail transiently. |
| `sandbox` | POSTs to `CHARGE_PROCESSOR_URL` with the test credentials. |
| `live` | Same, against the live endpoint. |

States move `pending` → `charged` | `failed`, and `charged` → `refunded`.
Anything else is refused with a 409.

There is no summary panel on the checkout, so the browser may omit the amount.
When it does, `ORDER_AMOUNT` / `ORDER_CURRENCY` from `.env` are used. If you want per-order pricing, post `amount` from your own server — never trust a browser amount.

### Webhook

`POST /api/webhook` is public; the signature is the credential.

```
x-ccp-event: charge.settled | charge.failed | charge.refunded
x-ccp-timestamp: <epoch ms>
x-ccp-signature: sha256=<hmac of "<timestamp>.<raw body>">
```

Signed with `WEBHOOK_SECRET` (`openssl rand -hex 32`). Timestamps outside five minutes are refused, signatures are compared in constant time, and a replay that cannot move the state returns 200 as a no-op so processor retries stay cheap.
Only a fresh settle dispatches to the active redirect URL.

```bash
body='{"captureId":"c_abc","code":"ok"}'
ts=$(date +%s000)
sig=$(printf '%s.%s' "$ts" "$body" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" -hex | sed 's/^.* //')
curl -X POST localhost:3000/api/webhook -H "content-type: application/json" \
  -H "x-ccp-event: charge.settled" -H "x-ccp-timestamp: $ts" \
  -H "x-ccp-signature: sha256=$sig" -d "$body"
```

### Admin actions

The drawer shows the charge status, code and processor reference, with **Charge** (pending/failed rows) and **Refund** (charged rows) buttons. `POST /api/charge/:id` and `POST /api/charge/:id/refund` are the endpoints behind them, both session guarded.

Run migration `003_charge_state.sql` as well as `001` and `002`.

## Trace reduction

Three independent knobs, all off or conservative by default. None of them touch the markup, the layout or the validator.

### Visitor address (`IP_MODE`)

| Value | Stores | Use when |
|---|---|---|
| `hash` (default) | salted SHA-256, truncated, `h_` prefix | normal: stable per visitor, not reversible |
| `plain` | the address as-is | debugging an abuse case |
| `off` | nothing | strictest |

Set `IP_SALT` to a fixed value so hashes survive a restart. A blank salt is generated per boot, which means yesterday's hashes no longer line up with today's.

`TRUST_PROXY=true` makes the app read `X-Forwarded-For`, and only behind a real reverse proxy — exposed directly, a client can send its own header and forge an address.

### Charge egress (`CHARGE_PROXY_URL`)

Outbound charge calls can go through an HTTPS proxy. Unset means direct, and the path is otherwise byte-for-byte identical. Requires `undici`; if it is missing, the app logs it and falls back to a direct connection rather than failing.

**Watch the decline rate before moving the proxy abroad.** Processors geo-score the origin. A Nigerian order from a Frankfurt exit is a classic mismatch and can raise declines or trigger needless 3-D Secure. Datacentre proxies are stable but geographically obvious; residential exits look real but rotate IPs, which some processors also dislike.

## What this does not hide

SNI carries your hostname in the clear, DNS resolution happens outside the browser, and the visitor's connection to your host is not touched by any of the above — only a reverse proxy or CDN in front of your domain changes that.
