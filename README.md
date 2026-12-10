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
