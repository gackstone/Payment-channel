# Payment-channel

A secure, PCI-compliant 4-stage checkout application (`Contact` → `Billing` → `Payment` → `Review`) with server-side hosted payment sessions (Stripe Checkout & PayPal Orders v2), authenticated webhook verification, Supabase PostgreSQL persistence, Row Level Security, and a Supabase Auth–protected administrator dashboard.

## Features

- **4-Stage Checkout (`/`)**
  - **Contact:** Email and full name validation with inline errors.
  - **Billing:** International address validation (postal-code rules adapted by country).
  - **Payment:** Hosted provider selection (Stripe Card Checkout and/or PayPal) — only enabled, configured providers are displayed. Raw card numbers and CVVs are never collected or stored.
  - **Review & Receipt:** Displays contact, billing, selected method, order reference, subtotal, applicable fees, total amount, and payment status; creates idempotent server-side sessions and displays verified receipts after authenticated webhook confirmation.
- **Payment Method Footer:** Crisp SVG brand assets (PayPal, Visa, Mastercard, American Express) dynamically rendered only for enabled providers across desktop, tablet, and mobile viewports.
- **Supabase Backend & RLS:**
  - `public.transactions`, `public.webhook_events`, `public.admin_users`, `public.admin_sessions`, and `public.redirects`.
  - Strict Row Level Security with `anon` and `authenticated` privileges revoked; only the server-side `service_role` client accesses tables.
- **Admin Dashboard (`/admin`):**
  - Authenticates against Supabase Auth + `public.admin_users` RBAC (ordinary Supabase users are denied `403`).
  - Persisted `HttpOnly`, `SameSite=Strict` (`Secure` over HTTPS/production) sessions with IP lockout protection.
  - View, search, filter by status, inspect details, export CSV, and manage active post-payment redirect URLs.
- **Production HTTPS:**
  - Enforces HTTPS redirects / `426` in `NODE_ENV=production` or `FORCE_HTTPS=true`, sets HSTS, strict CSP (`upgrade-insecure-requests`), and supports native TLS certificates (`TLS_KEY_PATH` / `TLS_CERT_PATH`) or reverse-proxy `X-Forwarded-Proto`.

## Setup

1. Install dependencies:

```bash
npm install
```

2. Configure environment variables:

```bash
cp .env.example .env
```

Fill in your Supabase credentials (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`), Stripe/PayPal credentials, and `SESSION_SECRET`.

3. Apply database migrations:

```bash
npm run migrate
```

4. Provision an administrator account in Supabase Auth + `public.admin_users`:

```bash
node scripts/create-admin.js admin@example.com "YourStrongPassword123!"
```

5. Start the server:

```bash
npm start
```

- Checkout: `http://localhost:3000/`
- Admin: `http://localhost:3000/admin`

## Testing

Run the integration and Supabase verification test suite:

```bash
npm test
```
