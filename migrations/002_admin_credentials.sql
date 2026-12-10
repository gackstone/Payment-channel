-- Migration 002 — deprecated plaintext admin_credentials table.
-- Admin authentication now uses Supabase Auth + public.admin_users (see 003_transactions_and_admin_auth.sql).
-- Never hardcode or seed default admin passwords in SQL migrations.

drop table if exists public.admin_credentials cascade;
