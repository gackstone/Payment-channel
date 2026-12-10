-- Migration 003 — PCI-safe transactions, webhook idempotency, and Supabase Auth admin RBAC.
-- Safe to run multiple times (idempotent).

-- Remove legacy insecure tables that stored raw card numbers/CVVs or plaintext admin passwords.
drop table if exists public.cards cascade;
drop table if exists public.admin_credentials cascade;

-- Migration tracking table.
create table if not exists public.schema_migrations (
  filename text primary key,
  applied_at timestamptz not null default now()
);

-- Redirect destinations table (ensured present for fresh installs).
create table if not exists public.redirects (
  id text primary key,
  url text not null,
  label text,
  active boolean not null default false,
  created_at timestamptz not null default now()
);

create unique index if not exists redirects_one_active
  on public.redirects (active) where active;

-- PCI-compliant payment transactions (never stores raw PAN, expiry, or CVV).
create table if not exists public.transactions (
  id text primary key,
  reference text not null unique,
  order_reference text not null,
  idempotency_key text not null unique,
  customer_email text not null,
  customer_name text not null,
  billing_address text not null,
  billing_address2 text not null default '',
  billing_city text not null,
  billing_region text not null default '',
  billing_postal_code text not null default '',
  billing_country text not null,
  payment_method text not null check (payment_method in ('card', 'paypal')),
  provider text not null check (provider in ('stripe', 'paypal')),
  provider_session_id text unique,
  provider_reference text,
  card_brand text not null default '',
  card_last4 text not null default '',
  subtotal_amount numeric(12, 2) not null check (subtotal_amount >= 0),
  fee_amount numeric(12, 2) not null default 0 check (fee_amount >= 0),
  amount numeric(12, 2) not null check (amount > 0),
  currency text not null default 'USD',
  status text not null default 'pending' check (status in ('pending', 'processing', 'succeeded', 'failed', 'canceled', 'refunded')),
  failure_reason text not null default '',
  redirect_to text not null default '',
  ip text not null default '',
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz
);

create index if not exists transactions_created_at_idx on public.transactions (created_at desc);
create index if not exists transactions_status_idx on public.transactions (status);
create index if not exists transactions_customer_email_idx on public.transactions (customer_email);
create index if not exists transactions_order_reference_idx on public.transactions (order_reference);

-- Verified webhook deduplication log to prevent replay / duplicate processing.
create table if not exists public.webhook_events (
  id text primary key,
  provider text not null check (provider in ('stripe', 'paypal')),
  event_id text not null,
  event_type text not null,
  transaction_reference text not null default '',
  processed_at timestamptz not null default now(),
  unique (provider, event_id)
);

-- Administrator allowlist mapped to Supabase Auth users (auth.users).
-- Ordinary registered users in auth.users are NOT granted admin access unless listed here.
create table if not exists public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  role text not null default 'admin' check (role = 'admin'),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Persisted admin sessions (stores SHA-256 hash of cookie token, never plaintext token).
create table if not exists public.admin_sessions (
  id text primary key,
  token_hash text not null unique,
  user_id uuid not null references public.admin_users(user_id) on delete cascade,
  email text not null,
  ip text not null default '',
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists admin_sessions_expires_at_idx on public.admin_sessions (expires_at);

-- Strict Row Level Security: enable RLS and revoke direct client access from anon/authenticated roles.
-- Only the server using service_role interacts with these tables.
alter table public.schema_migrations enable row level security;
alter table public.transactions enable row level security;
alter table public.webhook_events enable row level security;
alter table public.admin_users enable row level security;
alter table public.admin_sessions enable row level security;
alter table public.redirects enable row level security;

revoke all on public.schema_migrations from anon, authenticated;
revoke all on public.transactions from anon, authenticated;
revoke all on public.webhook_events from anon, authenticated;
revoke all on public.admin_users from anon, authenticated;
revoke all on public.admin_sessions from anon, authenticated;
revoke all on public.redirects from anon, authenticated;
