-- Migration 001 — base redirects table (legacy raw card table removed for PCI-DSS compliance).
-- Safe to run multiple times.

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

alter table public.redirects enable row level security;
