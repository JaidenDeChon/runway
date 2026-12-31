-- Issue #22: import transactions and a balance from a bank's own file.
--
-- The file is read in the browser and never stored. What arrives here is plain
-- transactions, and everything one import writes lands in one call or not at
-- all: the transactions, the days they cover, and the closing balance.

-- ── transactions.source_key ──────────────────────────────────────────────────
-- Names a transaction the same way every time a file containing it is read, so
-- overlapping exports and a file imported twice add nothing.
alter table public.transactions
  add column source_key text
    check (length(source_key) between 1 and 300);

comment on column public.transactions.source_key is
  'Which entry in a bank file this came from: the bank''s own id (ofx:…) or the row''s date, amount and description (csv:…). Null on anything no import created.';

-- Not partial: nulls are distinct, so rows without a key never collide, and
-- `on conflict` can name the columns without repeating a predicate.
create unique index transactions_source_key_per_account
  on public.transactions (user_id, account_id, source_key);

-- ── transaction_imports ──────────────────────────────────────────────────────
-- One row per import: the days on which `transactions` is a complete record of
-- the account. The projection uses the record on those days and leaves its own
-- forecast out, or rent would count once as the recurring bill and again as
-- the payment. See docs/database/schema.md, "What an import covers".
create table public.transaction_imports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  account_id uuid not null,
  covers_from date not null,
  covers_to date not null check (covers_to >= covers_from),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transaction_imports_account_fk
    foreign key (user_id, account_id)
    references public.accounts (user_id, id) on delete cascade
);

comment on table public.transaction_imports is
  'The days on which transactions is a complete record of an account because a bank file covering them was imported. Holds nothing about the file itself.';

create index transaction_imports_user_id_account_id_idx
  on public.transaction_imports (user_id, account_id);

create trigger transaction_imports_set_updated_at
  before update on public.transaction_imports
  for each row execute function private.set_updated_at();

alter table public.transaction_imports enable row level security;
grant select, insert, update, delete on public.transaction_imports to authenticated;

create policy transaction_imports_select_own on public.transaction_imports
  for select to authenticated using ((select auth.uid()) = user_id);
create policy transaction_imports_insert_own on public.transaction_imports
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy transaction_imports_update_own on public.transaction_imports
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy transaction_imports_delete_own on public.transaction_imports
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ── import_transactions ──────────────────────────────────────────────────────
-- Records one statement for one account and returns how many transactions were
-- new. Same posture as the other write functions: security invoker, `user_id`
-- from auth.uid(), PostgREST `PTxyz` codes, and nothing about the money in any
-- message.
--
-- The balance goes through `save_account_balances`, the same writer a typed
-- balance uses, so the reading it replaces is kept in `balance_readings`.
create function public.import_transactions(
  p_account_id uuid,
  p_covers_from date,
  p_covers_to date,
  p_occurred_on date[],
  p_amount_cents bigint[],
  p_descriptions text[],
  p_source_keys text[],
  p_balance_cents bigint default null,
  p_balance_as_of date default null
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_account public.accounts;
  v_rows integer := coalesce(cardinality(p_occurred_on), 0);
  v_added integer;
begin
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  -- `unnest` pads the shorter arrays with nulls. The columns would refuse most
  -- of what that produces, but a missing source key is allowed there and would
  -- quietly turn off duplicate detection.
  if coalesce(cardinality(p_amount_cents), 0) <> v_rows
     or coalesce(cardinality(p_descriptions), 0) <> v_rows
     or coalesce(cardinality(p_source_keys), 0) <> v_rows
     or array_position(p_source_keys, null) is not null then
    raise sqlstate 'PT400' using message = 'every transaction needs a date, amount, description and key';
  end if;

  if exists (
    select 1 from unnest(p_occurred_on) as d (occurred_on)
     where d.occurred_on is null
        or d.occurred_on not between p_covers_from and p_covers_to
  ) then
    raise sqlstate 'PT400' using message = 'a transaction falls outside the days this import covers';
  end if;

  if (p_balance_cents is null) <> (p_balance_as_of is null) then
    raise sqlstate 'PT400' using message = 'a balance needs the day it was read';
  end if;

  -- Locked so a balance saved at the same moment can't slip in between the
  -- check below and the write.
  select * into v_account
    from public.accounts
   where id = p_account_id
     and user_id = v_user_id
     and archived_on is null
     for update;

  if not found then
    raise sqlstate 'PT404' using message = 'account not found';
  end if;

  if p_balance_as_of < v_account.balance_as_of then
    raise sqlstate 'PT409' using message = 'the account already has a later balance';
  end if;

  insert into public.transaction_imports (user_id, account_id, covers_from, covers_to)
  values (v_user_id, p_account_id, p_covers_from, p_covers_to);

  insert into public.transactions
         (user_id, account_id, occurred_on, amount_cents, description, source_key)
  select v_user_id, p_account_id, t.occurred_on, t.amount_cents, t.description, t.source_key
    from unnest(p_occurred_on, p_amount_cents, p_descriptions, p_source_keys)
      as t (occurred_on, amount_cents, description, source_key)
      on conflict (user_id, account_id, source_key) do nothing;
  get diagnostics v_added = row_count;

  if p_balance_cents is not null then
    perform public.save_account_balances(
      array[p_account_id], array[p_balance_cents], p_balance_as_of
    );
  end if;

  return v_added;
end;
$$;

comment on function public.import_transactions(uuid, date, date, date[], bigint[], text[], text[], bigint, date) is
  'Records a bank statement on one account: its transactions, the days they cover and, optionally, its closing balance. Transactions already imported are skipped. Returns how many were added. All or nothing; user_id comes from auth.uid().';

revoke all on function public.import_transactions(uuid, date, date, date[], bigint[], text[], text[], bigint, date) from public;
grant execute on function public.import_transactions(uuid, date, date, date[], bigint[], text[], text[], bigint, date) to authenticated;
