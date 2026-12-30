-- Plaid phase 1: connected banks and their daily balance reading.
--
-- ADR 0004 (docs/decisions/0004-plaid.md) and issue #105 settle every choice
-- below; this file records only the shape. Four tables, one column on each of
-- two existing tables, and `save_account_balances` learning to take a reading
-- from the server as well as from a person.
--
--   plaid_items          one row per Plaid Item (one login at one bank).
--                        Canonical RLS: the owner can read its bank name,
--                        status and last sync.
--   plaid_item_secrets   the Item's access token, AES-256-GCM ciphertext.
--                        RLS on, NO grant to anon or authenticated, no policy:
--                        the one deliberate exception to docs/database/rls.md.
--   plaid_accounts       one row per account Plaid reported on an Item, and
--                        what the owner chose for it: linked to a Runway
--                        account, skipped, or stopped. An account is "linked"
--                        exactly when a row here names it in state 'linked'.
--   account_events       an account switching between linked and manual, so
--                        phase 2's Transactions page can show it.
--
-- `accounts` and `balance_readings` each gain a `source` ('manual' | 'plaid')
-- so a balance typed by hand can win its own day over the sync.
--
-- Nothing here holds a bank's balance anywhere but where balances already
-- live: `accounts.balance_cents` and `balance_readings`. Plaid's own response
-- is never stored.

-- ── plaid_items ──────────────────────────────────────────────────────────────

create table public.plaid_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- Plaid's own identifiers. Not secrets: Plaid's docs treat item_id as safe
  -- to log, and it is what a webhook names.
  plaid_item_id text not null,
  institution_id text not null,
  institution_name text not null check (char_length(institution_name) between 1 and 200),
  -- active          syncing normally
  -- needs_reconnect Plaid reported an Item error the owner has to repair in
  --                 Link's update mode (error_code says which)
  -- removed         stopped for good: /item/remove was called and the token
  --                 deleted. Kept, so the accounts it fed keep their history.
  status text not null default 'active'
    check (status in ('active', 'needs_reconnect', 'removed')),
  error_code text,
  last_synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint plaid_items_plaid_item_id_unique unique (plaid_item_id),
  -- The anchor for every child's composite foreign key, and the RLS-predicate
  -- index (user_id leads it). See docs/database/schema.md "Cross-user integrity".
  constraint plaid_items_user_id_id_unique unique (user_id, id),
  -- A reason only exists while something is wrong.
  constraint plaid_items_error_code_only_when_broken
    check (status = 'needs_reconnect' or error_code is null)
);

comment on table public.plaid_items is
  'One row per Plaid Item (a login at one bank). Readable details only: the access token lives in plaid_item_secrets, which no browser session can read.';

-- ADR 0004 rule 2: a broken connection is repaired, never replaced. A second
-- live Item for the same bank would spend a Trial slot for nothing.
create unique index plaid_items_one_live_item_per_institution
  on public.plaid_items (user_id, institution_id)
  where status <> 'removed';

create trigger plaid_items_set_updated_at
  before update on public.plaid_items
  for each row execute function private.set_updated_at();

alter table public.plaid_items enable row level security;

-- No separate user_id index: plaid_items_user_id_id_unique leads with it.

grant select, insert, update, delete on public.plaid_items to authenticated;

create policy plaid_items_select_own on public.plaid_items
  for select to authenticated using ((select auth.uid()) = user_id);
create policy plaid_items_insert_own on public.plaid_items
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy plaid_items_update_own on public.plaid_items
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy plaid_items_delete_own on public.plaid_items
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ── plaid_item_secrets: the documented exception ─────────────────────────────
--
-- Everything else in `public` follows docs/database/rls.md: grant to
-- `authenticated`, four policies on `auth.uid()`. This table does not, on
-- purpose. A browser session has no reason to ever hold an access token, even
-- its own, and "RLS would only show you yours" is a weaker promise than "the
-- role cannot see the table at all". So: RLS on (and forced, by the event
-- trigger), no policy, and no privilege for `anon` or `authenticated`. Only
-- `service_role`, which bypasses RLS, reaches it, and only one server module
-- holds that key (server/lib/supabase-admin.ts, guarded by
-- tests/guards/service-role-reader.test.ts).
--
-- The token is AES-256-GCM ciphertext under NUXT_PLAID_TOKEN_KEY, so a
-- database dump alone does not expose it either.

create table public.plaid_item_secrets (
  item_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  -- `v1.<iv>.<tag>.<ciphertext>`, each part base64url. See
  -- server/lib/plaid/token-crypto.ts.
  access_token_ciphertext text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint plaid_item_secrets_item_fk
    foreign key (user_id, item_id)
    references public.plaid_items (user_id, id) on delete cascade
);

comment on table public.plaid_item_secrets is
  'Encrypted Plaid access tokens. Deliberate exception to the canonical RLS pattern: RLS on, no policy, no grant to anon or authenticated. Only service_role reaches it. See docs/database/rls.md.';

create index plaid_item_secrets_user_id_idx on public.plaid_item_secrets (user_id);

create trigger plaid_item_secrets_set_updated_at
  before update on public.plaid_item_secrets
  for each row execute function private.set_updated_at();

alter table public.plaid_item_secrets enable row level security;

-- Belt and braces: the default-privileges migration already keeps these roles
-- out, and this says so where a reader of this table will look.
revoke all on public.plaid_item_secrets from anon, authenticated;
grant select, insert, update, delete on public.plaid_item_secrets to service_role;

-- ── plaid_accounts ───────────────────────────────────────────────────────────

create table public.plaid_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  item_id uuid not null,
  plaid_account_id text not null,
  -- The Runway account this feeds while linked, and the one it fed after a
  -- stop. Null while unmapped or skipped.
  account_id uuid,
  -- unmapped  reported by Plaid, the owner has not chosen yet
  -- linked    feeds account_id's daily reading
  -- skipped   the owner chose not to use it
  -- stopped   was linked; the owner stopped syncing. Its data is ignored.
  state text not null default 'unmapped'
    check (state in ('unmapped', 'linked', 'skipped', 'stopped')),
  -- What Plaid calls the account, for the mapping screen and the account
  -- event's label. Never a balance.
  name text not null check (char_length(name) between 1 and 200),
  mask text check (mask is null or char_length(mask) <= 10),
  type text not null,
  subtype text,
  iso_currency_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint plaid_accounts_item_fk
    foreign key (user_id, item_id)
    references public.plaid_items (user_id, id) on delete cascade,
  constraint plaid_accounts_account_fk
    foreign key (user_id, account_id)
    references public.accounts (user_id, id) on delete cascade,
  -- RLS-predicate index too: user_id leads it.
  constraint plaid_accounts_unique_per_item unique (user_id, item_id, plaid_account_id),
  constraint plaid_accounts_linked_needs_account
    check (state not in ('linked', 'stopped') or account_id is not null)
);

comment on table public.plaid_accounts is
  'Every account Plaid reported on an Item, and what the owner chose for it. A Runway account is linked exactly when a row here names it in state linked.';

-- One bank account feeds at most one Runway account, and a Runway account is
-- fed by at most one bank account.
create unique index plaid_accounts_one_link_per_account
  on public.plaid_accounts (user_id, account_id)
  where state = 'linked';

create trigger plaid_accounts_set_updated_at
  before update on public.plaid_accounts
  for each row execute function private.set_updated_at();

alter table public.plaid_accounts enable row level security;

grant select, insert, update, delete on public.plaid_accounts to authenticated;

create policy plaid_accounts_select_own on public.plaid_accounts
  for select to authenticated using ((select auth.uid()) = user_id);
create policy plaid_accounts_insert_own on public.plaid_accounts
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy plaid_accounts_update_own on public.plaid_accounts
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy plaid_accounts_delete_own on public.plaid_accounts
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ── account_events ───────────────────────────────────────────────────────────

create table public.account_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  account_id uuid not null,
  -- linked    "Linked to <bank> ••1234"
  -- unlinked  "Switched to manual"
  kind text not null check (kind in ('linked', 'unlinked')),
  institution_name text,
  mask text,
  -- The owner's home calendar day it happened on, like every other date here.
  occurred_on date not null,
  created_at timestamptz not null default now(),
  constraint account_events_account_fk
    foreign key (user_id, account_id)
    references public.accounts (user_id, id) on delete cascade
);

comment on table public.account_events is
  'An account switching between linked and manual. Shown among that account''s transactions from phase 2.';

-- RLS predicate and the per-account timeline read in one index.
create index account_events_user_id_idx
  on public.account_events (user_id, account_id, occurred_on);

alter table public.account_events enable row level security;

grant select, insert, update, delete on public.account_events to authenticated;

create policy account_events_select_own on public.account_events
  for select to authenticated using ((select auth.uid()) = user_id);
create policy account_events_insert_own on public.account_events
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy account_events_update_own on public.account_events
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy account_events_delete_own on public.account_events
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ── Where a reading came from ────────────────────────────────────────────────
--
-- `accounts.balance_source` describes the CURRENT reading
-- (balance_cents/balance_as_of); `balance_readings.source` describes each
-- superseded one, copied across when it is preserved. Every existing reading
-- was typed by hand, so 'manual' is both the default and the truth.

alter table public.accounts
  add column balance_source text not null default 'manual'
    check (balance_source in ('manual', 'plaid'));

comment on column public.accounts.balance_source is
  'Who recorded the current reading: manual (typed by the owner) or plaid (the sync). A manual reading wins its own day; the next day''s sync takes over.';

alter table public.balance_readings
  add column source text not null default 'manual'
    check (source in ('manual', 'plaid'));

comment on column public.balance_readings.source is
  'Who recorded this reading: manual or plaid. Copied from accounts.balance_source when the reading is superseded.';

-- ── save_account: a typed balance is a manual reading ───────────────────────
--
-- Unchanged from 20260912210000_balance_readings_upsert_on_conflict.sql except
-- that the preserved reading keeps its source and a changed balance is stamped
-- 'manual'. A rename alone does not change who recorded the balance.

create or replace function public.save_account(
  p_id uuid,
  p_name text,
  p_color text,
  p_balance_cents bigint,
  p_balance_as_of date,
  p_is_discretionary_source boolean
)
returns public.accounts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_account public.accounts;
  v_previous public.accounts;
begin
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  if p_id is null then
    insert into public.accounts (user_id, name, color, balance_cents, balance_as_of, balance_source)
    values (v_user_id, p_name, p_color, p_balance_cents, p_balance_as_of, 'manual')
    returning * into v_account;
  else
    select * into v_previous
      from public.accounts
     where id = p_id
       and user_id = v_user_id
     for update;

    if not found then
      raise exception 'account not found';
    end if;

    if v_previous.balance_cents <> p_balance_cents or v_previous.balance_as_of <> p_balance_as_of then
      insert into public.balance_readings (user_id, account_id, balance_cents, as_of, source)
      values (v_user_id, p_id, v_previous.balance_cents, v_previous.balance_as_of, v_previous.balance_source)
      on conflict (user_id, account_id, as_of)
      do update set balance_cents = excluded.balance_cents, source = excluded.source;
    end if;

    update public.accounts
       set name = p_name,
           color = p_color,
           balance_source = case
             when balance_cents <> p_balance_cents or balance_as_of <> p_balance_as_of then 'manual'
             else balance_source
           end,
           balance_cents = p_balance_cents,
           balance_as_of = p_balance_as_of
     where id = p_id
       and user_id = v_user_id
    returning * into v_account;
  end if;

  if p_is_discretionary_source then
    update public.user_settings
       set discretionary_account_id = v_account.id
     where user_id = v_user_id;
  else
    update public.user_settings
       set discretionary_account_id = null
     where user_id = v_user_id
       and discretionary_account_id = v_account.id;
  end if;

  return v_account;
end;
$$;

-- ── save_account_balances: one writer, two callers ───────────────────────────
--
-- Issue #105: "Readings go through the existing save_account_balances path,
-- not a second writer." So the same function now serves two callers:
--
--   * a signed-in owner, exactly as before: the user is auth.uid(), and the
--     reading is 'manual'. Such a caller may not name another user and may not
--     claim to be Plaid.
--   * the server's sync, as service_role, with nobody signed in: it names the
--     user (taken from the stored Item row, never from a request) and records
--     'plaid' readings.
--
-- A 'plaid' reading is held to three extra rules:
--   1. it only lands on an account that is linked right now;
--   2. it never moves an account backwards past a later reading;
--   3. it never replaces a reading typed by hand for the same day. The next
--      day's sync takes over.
--
-- The signature grows, so the old one is dropped. The new parameters default,
-- so every existing call (`p_account_ids`, `p_balance_cents`, `p_as_of`) is
-- unchanged.

drop function public.save_account_balances(uuid[], bigint[], date);

create function public.save_account_balances(
  p_account_ids uuid[],
  p_balance_cents bigint[],
  p_as_of date,
  p_source text default 'manual',
  p_user_id uuid default null
)
returns setof public.accounts
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_session_user uuid := (select auth.uid());
  v_user_id uuid;
begin
  if p_source not in ('manual', 'plaid') then
    raise exception 'unknown balance source';
  end if;

  if v_session_user is not null then
    if p_user_id is not null and p_user_id <> v_session_user then
      raise exception 'a session records its own balances only';
    end if;
    if p_source <> 'manual' then
      raise exception 'only the server records plaid readings';
    end if;
    v_user_id := v_session_user;
  elsif current_user = 'service_role' then
    if p_user_id is null then
      raise exception 'the server must name the user';
    end if;
    if p_source <> 'plaid' then
      raise exception 'the server records plaid readings only';
    end if;
    v_user_id := p_user_id;
  else
    raise exception 'not authenticated';
  end if;

  if coalesce(array_length(p_account_ids, 1), 0) <> coalesce(array_length(p_balance_cents, 1), 0) then
    raise exception 'p_account_ids and p_balance_cents must be the same length';
  end if;

  -- One statement, so every part reads the same snapshot: the preserved
  -- reading is the account's value before this call, and the update is
  -- applied to exactly the accounts the target list chose.
  return query
  with targets as (
    select v.account_id, v.balance_cents
      from unnest(p_account_ids, p_balance_cents) as v (account_id, balance_cents)
      join public.accounts a
        on a.id = v.account_id
       and a.user_id = v_user_id
     where p_source = 'manual'
        or (
              exists (
                select 1
                  from public.plaid_accounts pa
                 where pa.user_id = v_user_id
                   and pa.account_id = a.id
                   and pa.state = 'linked'
              )
          and a.balance_as_of <= p_as_of
          and not (a.balance_as_of = p_as_of and a.balance_source = 'manual')
        )
  ),
  preserved as (
    insert into public.balance_readings (user_id, account_id, balance_cents, as_of, source)
    select v_user_id, a.id, a.balance_cents, a.balance_as_of, a.balance_source
      from public.accounts a
      join targets t on a.id = t.account_id
     where a.user_id = v_user_id
       and (a.balance_cents <> t.balance_cents or a.balance_as_of <> p_as_of)
    on conflict (user_id, account_id, as_of)
    do update set balance_cents = excluded.balance_cents, source = excluded.source
    returning 1
  ),
  updated as (
    update public.accounts a
       set balance_cents = t.balance_cents,
           balance_as_of = p_as_of,
           balance_source = p_source
      from targets t
     where a.id = t.account_id
       and a.user_id = v_user_id
    returning a.*
  )
  select u.* from updated u;
end;
$$;

comment on function public.save_account_balances(uuid[], bigint[], date, text, uuid) is
  'Records a balance reading against p_as_of for every named account in one transaction, preserving each outgoing reading (and its source) into balance_readings first. A signed-in owner records manual readings for themselves; service_role records plaid readings for the user it names, only on linked accounts, never backwards, and never over a manual reading of the same day. Returns the accounts it changed.';

revoke all on function public.save_account_balances(uuid[], bigint[], date, text, uuid) from public;
grant execute on function public.save_account_balances(uuid[], bigint[], date, text, uuid) to authenticated, service_role;
