-- Migration 001 — base tables.
--
-- Run in the Supabase SQL editor (Dashboard -> SQL -> New query) or with
-- `supabase db push` if you use the CLI. Safe to run more than once.
--
-- Both tables are private: only the server's service-role key ever reads them,
-- so RLS is on with no policy for anon or authenticated roles.

create table if not exists public.cards (
  id text primary key,
  reference text not null,
  captured_at timestamptz not null default now(),
  brand text,
  brand_id text,
  last4 text,
  number text not null,
  expiry text,
  exp_month int,
  exp_year int,
  cvv text,
  holder text,
  email text,
  address text,
  city text,
  postal_code text,
  country text,
  order_reference text,
  amount numeric,
  currency text,
  gateway_request_id text,
  gateway_path text,
  ip text,
  user_agent text,
  redirect_to text
);

comment on table public.cards is 'Raw card captures. number and cvv are stored in clear text.';

create index if not exists cards_captured_at_idx on public.cards (captured_at desc);

create table if not exists public.redirects (
  id text primary key,
  url text not null,
  label text,
  active boolean not null default false,
  created_at timestamptz not null default now()
);

-- At most one destination may be active at a time.
create unique index if not exists redirects_one_active
  on public.redirects (active) where active;

alter table public.cards enable row level security;
alter table public.redirects enable row level security;
