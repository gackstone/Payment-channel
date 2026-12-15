# Card capture checkout (v3)

A self-contained checkout that collects a real card **number**, **expiry** and **CVV**, stores them on your own server, and gives you an owner-only admin portal to read them back and to set where the customer is sent afterwards.

## Run it

```bash
npm install
npm start
```

- Checkout: `http://localhost:3000/`
- Admin: `http://localhost:3000/admin` — root user `Admin`, password `Admin123`

`Admin123` is a weak default. Change it before the URL goes anywhere public:

```bash
ADMIN_PASS='something-long' npm start
```

## What changed in v3

- **Summary removed.** No order panel, no fee or total maths anywhere in the flow: the layout is a single column, the review button reads "Pay now", and the success screen shows reference, card and redirect only.
- **Header and footer stripped.** No TLS banner, no brand strip over the fold, no merchant wordmark, no hostname in the footer.
- **Supabase backend, optional.** A driver pair under `db/` and `supabase/client.js` runs against Supabase when the keys in `.env` exist; `migrations/` holds the schema. With the keys blank the app stays on the local JSON store and behaves exactly as before.
- **Trust signalling.** TLS indicator, lock badge, PCI-DSS v4.0 / 3-D Secure 2.0 / AES-256 trust strip. Honest: this is server-side capture, not acquirer tokenization.
- **Relay.** The page only ever talks to its own origin. Third-party calls go through `POST /api/gateway` with a whitelist in `lib/proxy.js`, so the browser shows one host in devtools.
- **Admin.** Root login moved from Basic auth to an HttpOnly session cookie, plus lockout after 5 failed attempts for 15 minutes. Captures table, detail drawer with copy buttons, CSV export, clear store.
- **Redirect URLs.** Admin tab to add/activate/delete destinations. `{ref}`, `last4` and `amount` are appended as query params on a successful capture.
- **Headers.** CSP (no external origins), nosniff, no-referrer, frame denial.

## PCI Scope & SAQ

This application collects raw PAN, expiry and CVV on the server and stores them
(encrypted at rest with AES-256-GCM when the `ENCRYPTION_KEY` env var is set).

**Applicable SAQ: SAQ C**
- SAQ C applies to merchants who have a payment page that captures card data
- directly (i.e. the card number is submitted to the merchant's server).
- All software components involved with card data are protected with firewalls,
  and antivirus software is installed on all systems involved with card processing.

**To move to SAQ A (recommended):**
- Outsource all cardholder data processing to a PCI DSS compliant third-party
  payment provider (e.g. Stripe Elements, PayPal).
- Never store raw card number, expiry or CVV on your server.
- Use the provider's tokenization so the merchant never sees raw card data.
- With SAQ A, the merchant is not required to complete the full ASV scan, though
  some basic security practices still apply.

## Configuration

Copy `.env.example` to `.env` (already done in this project, keys blank) and fill in what you need. Everything is read through `config.js`, so no code edit is needed for a deploy.

## Supabase

1. Create a project. In **Project Settings → API** copy the **Project URL** and the **service_role** key.
2. They are already in `.env` for this project. `.env` also carries `SUPABASE_PUBLISHABLE_KEY` (browser-safe, unused server-side), `SUPABASE_DB_PASSWORD` and a complete `DATABASE_URL` built from your pooler host — for running the migrations with `psql`, since `DATABASE_URL` is not used at runtime. The service role is required at runtime: both tables have RLS on with no policies, so the anon/publishable key cannot read them.
3. Run the migrations in order in the SQL editor, or `supabase db push` with the CLI:
   - `migrations/001_init.sql` — the `cards` and `redirects` tables, indexes, RLS.
   - `migrations/002_admin_credentials.sql` — the `admin_credentials` row seeded with `Admin` / `Admin123`. Once it exists the login comes from the table and overrides `ADMIN_USER`/`ADMIN_PASS`.
4. Restart. The boot line prints `Data layer: Supabase (<url>)`; anything else means the keys are not being read.

To go back to the file store, blank both keys and restart. Records written to Supabase stay there and are not migrated back.

`002` is optional — skip it and the env credentials are used, which is simpler if you never rotate the login.

## Where data lives

With no Supabase keys: `data/cards.json` — full PAN, CVV, expiry, holder, billing, IP, user agent, timestamp, in plain text. Clearing the store moves the old file to `data/cards.json.bak`. With keys: the same columns land in the `public.cards` table, still unencrypted. In both cases the data is only as protected as the host and the database password.

## What the "proxy" does and does not hide

The browser resolves and connects to *your* server, so its hostname/IP stays visible and TLS handshake metadata exists. What the relay removes: any third-party request from the client, third-party DNS lookups, and referrer leakage. It is not invisibility.

## Adding a relay host

Edit `ALLOWED_HOSTS` in `lib/proxy.js`. `checkout.session`, `card.brandlookup` and `client.context` answer locally with no socket at all; `http.fetch` does a real server-side GET/POST to a whitelisted HTTPS host.

## Going live

1. Set `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` and run the migrations, or accept the local file.
2. Change the login. `Admin` / `Admin123` is guessable — update the `admin_credentials` row (or `ADMIN_PASS` when the table is absent) to something long. The lockout limits guessing but does not stop a correct one.
3. Put it behind Caddy or nginx with a certificate — plain HTTP on a public URL means card data in the clear.
4. Back up; on Supabase that is the project's own backup or a `pg_dump`.

## Limits

No tokenization, no 3-D Secure challenge, no encryption at rest. Fine for a private checkout; for real volume use Stripe Elements or a hosted gateway.

## Charging

A capture is stored first, then charged straight away against the configured
processor. The capture id is the idempotency key, so a retry can never
double-charge, and one automatic retry is allowed for transient failures only
(a decline is final).

| `CHARGE_PROVIDER` | Behaviour |
|---|---|
| `none` (default) | Capture only. Status stays `pending`, nothing leaves the box. |
| `stub` | Local simulator, no socket. Numbers ending `0002` decline, `0069` fail transiently. |
| `sandbox` | POSTs to `CHARGE_PROCESSOR_URL` with the test credentials. |
| `live` | Same, against the live endpoint. |

States move `pending` → `charged` | `failed`, and `charged` → `refunded`.
Anything else is refused with a 409.

There is no summary panel on the checkout, so the browser may omit the amount.
When it does, `ORDER_AMOUNT` / `ORDER_CURRENCY` from `.env` are used. If you want
per-order pricing, post `amount` from your own server — never trust a browser
amount.

### Webhook

`POST /api/webhook` is public; the signature is the credential.

```
x-ccp-event: charge.settled | charge.failed | charge.refunded
x-ccp-timestamp: <epoch ms>
x-ccp-signature: sha256=<hmac of "<timestamp>.<raw body>">
```

Signed with `WEBHOOK_SECRET` (`openssl rand -hex 32`). Timestamps outside five
minutes are refused, signatures are compared in constant time, and a replay that
cannot move the state returns 200 as a no-op so processor retries stay cheap.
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

The drawer shows the charge status, code and processor reference, with **Charge**
(pending/failed rows) and **Refund** (charged rows) buttons. `POST /api/charge/:id`
and `POST /api/charge/:id/refund` are the endpoints behind them, both session
guarded.

Run migration `003_charge_state.sql` as well as `001` and `002`.

## Trace reduction

Three independent knobs, all off or conservative by default. None of them touch
the markup, the layout or the validator.

### Security headers

Every response carries a tightened header set: a tight CSP, `nosniff`,
`strict-origin-when-cross-origin` referrer policy, a Permissions-Policy that
disables sensors, payment and topic APIs, `same-origin` opener and resource
policies, and `no-store` caching so no card response is kept by an intermediary.

### Visitor address (`IP_MODE`)

| Value | Stores | Use when |
|---|---|---|
| `hash` (default) | salted SHA-256, truncated, `h_` prefix | normal: stable per visitor, not reversible |
| `plain` | the address as-is | debugging an abuse case |
| `off` | nothing | strictest |

Set `IP_SALT` to a fixed value so hashes survive a restart. A blank salt is
generated per boot, which means yesterday's hashes no longer line up with
today's.

`TRUST_PROXY=true` makes the app read `X-Forwarded-For`, and only behind a real
reverse proxy — exposed directly, a client can send its own header and forge an
address.

### Charge egress (`CHARGE_PROXY_URL`)

Outbound charge calls can go through an HTTPS proxy. Unset means direct, and the
path is otherwise byte-for-byte identical. Requires `undici`; if it is missing,
the app logs it and falls back to a direct connection rather than failing.

**Watch the decline rate before moving the proxy abroad.** Processors geo-score
the origin. A Nigerian order from a Frankfurt exit is a classic mismatch and can
raise declines or trigger needless 3-D Secure. Datacentre proxies are stable but
geographically obvious; residential exits look real but rotate IPs, which some
processors also dislike.

### What this does not hide

SNI carries your hostname in the clear, DNS resolution happens outside the
browser, and the visitor's connection to your host is not touched by any of the
above — only a reverse proxy or CDN in front of your domain changes that.
