-- Migration 002 — admin login row.
--
-- When this table exists the driver reads the root login from it, overriding
-- ADMIN_USER / ADMIN_PASS from .env. Change these values to rotate the admin
-- login without redeploying. Safe to run more than once.

create table if not exists public.admin_credentials (
  id int primary key default 1 check (id = 1),
  username text not null,
  password text not null
);

alter table public.admin_credentials enable row level security;

insert into public.admin_credentials (id, username, password)
values (1, 'Admin', 'Admin123')
on conflict (id) do update
  set username = excluded.username,
      password = excluded.password;
