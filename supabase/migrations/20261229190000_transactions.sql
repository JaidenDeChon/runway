-- Issue #56: a transfer is two ordinary transactions.
--
-- Runway never moves money. It observes that some left one account and arrived
-- in another, which is two entries on two accounts — the same two rows a bank
-- file or feed would carry. `public.transactions` holds such entries, and
-- `public.transfers`, which modelled the pair as one special row, is folded
-- into it and dropped. See docs/database/schema.md, "Two transactions, not a
-- transfer".

-- ── transactions ─────────────────────────────────────────────────────────────
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  account_id uuid not null,
  -- The calendar day it happened, in the user's own frame. Never an instant.
  occurred_on date not null,
  -- Signed: money in is positive, money out negative. Mirrors
  -- occurrences.projected_amount_cents. Zero moves nothing, so it is not a
  -- transaction.
  amount_cents bigint not null check (amount_cents <> 0),
  description text not null check (length(btrim(description)) between 1 and 200),
  -- Set on both halves of a transfer, null on everything else. Nothing the
  -- projection does depends on it; it is what lets a screen say "to Savings"
  -- and reconciliation (#26) leave a transfer out of spending.
  transfer_group_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transactions_user_id_id_key unique (user_id, id),
  constraint transactions_account_fk
    foreign key (user_id, account_id)
    references public.accounts (user_id, id) on delete cascade
);

comment on table public.transactions is
  'Money that moved on one account on one day, signed. A transfer between two of the user''s own accounts is two of these sharing a transfer_group_id.';

-- What a transfer still can't be, held structurally rather than by whichever
-- code pairs the rows: at most one half leaves and one arrives, never both on
-- the same account. That the two halves are equal is deliberately not
-- enforced: a bank fee can land on one side.
create unique index transactions_one_transfer_half_per_direction
  on public.transactions (user_id, transfer_group_id, (amount_cents > 0))
  where transfer_group_id is not null;
create unique index transactions_one_transfer_half_per_account
  on public.transactions (user_id, transfer_group_id, account_id)
  where transfer_group_id is not null;

-- The read pattern: one account's activity, newest first. Leads with user_id,
-- so the account foreign key's cascade is covered too.
create index transactions_user_id_account_id_occurred_on_idx
  on public.transactions (user_id, account_id, occurred_on desc);

create trigger transactions_set_updated_at
  before update on public.transactions
  for each row execute function private.set_updated_at();

alter table public.transactions enable row level security;
grant select, insert, update, delete on public.transactions to authenticated;

create policy transactions_select_own on public.transactions
  for select to authenticated using ((select auth.uid()) = user_id);
create policy transactions_insert_own on public.transactions
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy transactions_update_own on public.transactions
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy transactions_delete_own on public.transactions
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ── fold transfers in ────────────────────────────────────────────────────────
-- The transfer's own id becomes the group id, so every pair can be traced back
-- to the row it came from.
insert into public.transactions
       (user_id, account_id, occurred_on, amount_cents, description, transfer_group_id, created_at)
select t.user_id, leg.account_id, t.occurs_on, leg.amount_cents, 'Transfer', t.id, t.created_at
  from public.transfers t
  cross join lateral (
    values (t.from_account_id, -t.amount_cents),
           (t.to_account_id, t.amount_cents)
  ) as leg (account_id, amount_cents);

-- The table below is about to be gone for good, so prove the copy first. A
-- failure here aborts the whole migration and leaves `transfers` as it was.
do $$
begin
  if exists (
    select 1
      from public.transfers t
      left join public.transactions x
        on x.transfer_group_id = t.id and x.user_id = t.user_id and x.occurred_on = t.occurs_on
     group by t.id, t.amount_cents, t.from_account_id, t.to_account_id
    having count(x.id) <> 2
        or sum(x.amount_cents) filter (where x.account_id = t.from_account_id)
           is distinct from -t.amount_cents
        or sum(x.amount_cents) filter (where x.account_id = t.to_account_id)
           is distinct from t.amount_cents
  ) then
    raise exception 'transfers were not folded into transactions intact';
  end if;
end;
$$;

drop table public.transfers;
