-- Migration 003 — charge state.
--
-- Every capture starts `pending` and is then charged through the configured
-- processor. `charged` and `failed` are terminal outcomes per attempt; a
-- charged row may move to `refunded`. `processor_ref` is the gateway's own
-- identifier and is what you quote back to them on a dispute.
--
-- Safe to run more than once.

alter table public.cards
  add column if not exists status text not null default 'pending',
  add column if not exists processor_ref text,
  add column if not exists charge_code text,
  add column if not exists charge_message text,
  add column if not exists settled_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'cards_status_check') then
    alter table public.cards
      add constraint cards_status_check
      check (status in ('pending', 'charged', 'failed', 'refunded'));
  end if;
end $$;

create index if not exists cards_status_idx on public.cards (status);
