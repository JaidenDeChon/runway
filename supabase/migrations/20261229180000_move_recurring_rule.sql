-- Issue #69: move a recurring item to a different account.
--
-- `occurrences_rule_fk` carries `account_id`, so a rule's account can't be
-- edited in place while it has occurrences (docs/database/schema.md, "Why the
-- rule FK carries account_id"). A move is therefore a rule split: close the
-- rule the day before the move, open a successor on the new account.
--
-- Two things differ from `split_recurring_rule`, both because a move must not
-- change *what* is projected, only *which account* it lands on:
--
-- 1. The successor keeps the original `anchor_date` and only gains
--    `starts_on = p_effective_from`. Every cadence is computed from the
--    anchor, and both bounds are inclusive, so `ends_on = from - 1` on one
--    rule and `starts_on = from` on the other cut one date series in two:
--    no gap, no duplicate, for any date the user picks. Re-anchoring on the
--    move date would shift a biweekly rule's phase whenever that date is not
--    itself an occurrence, and would turn a rule on the 31st into one on the
--    28th when the move lands in February.
-- 2. Hand edits (`is_overridden`, still `projected`) on or after the move are
--    copied to the successor. Left behind they would go inert, and the
--    forecast would silently fall back to the rule's own amount.
--
-- The closed rule's own occurrence rows are never written here, so its
-- overridden and settled rows survive untouched. As with
-- `split_recurring_rule`, the caller regenerates both rules afterwards.
--
-- Same posture as 20260913090000's functions: security invoker, `user_id` from
-- auth.uid(), PostgREST `PTxyz` codes, and no name or amount in any message.
create or replace function public.move_recurring_rule(
  p_rule_id uuid,
  p_account_id uuid,
  p_effective_from date
)
returns table (closed_rule_id uuid, successor_rule_id uuid)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user_id uuid := (select auth.uid());
  v_rule public.recurring_rules;
  v_keeps_history boolean;
  v_successor_id uuid;
begin
  if v_user_id is null then
    raise exception 'not authenticated';
  end if;

  -- Every comparison below is null for a null date, and none of them would
  -- stop the split: both halves would end up unbounded, billed twice.
  if p_effective_from is null then
    raise sqlstate 'PT400' using message = 'a move needs a date';
  end if;

  select * into v_rule
    from public.recurring_rules
   where id = p_rule_id
     and user_id = v_user_id
     for update;

  if not found then
    raise sqlstate 'PT404' using message = 'recurring rule not found';
  end if;

  if v_rule.account_id = p_account_id then
    raise sqlstate 'PT400' using message = 'the rule is already on this account';
  end if;

  perform 1
     from public.accounts
    where id = p_account_id
      and user_id = v_user_id
      and archived_on is null;

  if not found then
    raise sqlstate 'PT404' using message = 'account not found';
  end if;

  if v_rule.ends_on is not null and p_effective_from > v_rule.ends_on then
    raise sqlstate 'PT409' using message = 'the move date falls after this rule ends';
  end if;

  -- False when the whole rule moves: nothing precedes the date, so there is no
  -- history for a closed rule to hold.
  v_keeps_history := p_effective_from > greatest(v_rule.anchor_date, v_rule.starts_on);

  -- A settled occurrence is a record of money that left the old account. It
  -- can't follow the rule, and removing the rule would delete it.
  if not v_keeps_history and exists (
    select 1
      from public.occurrences
     where rule_id = v_rule.id
       and user_id = v_user_id
       and status <> 'projected'
  ) then
    raise sqlstate 'PT409' using message = 'this rule has settled occurrences';
  end if;

  insert into public.recurring_rules
         (user_id, account_id, name, kind, amount_cents, is_variable, cadence,
          days_of_month, days_of_week, anchor_date, starts_on, ends_on)
  values (v_user_id, p_account_id, v_rule.name, v_rule.kind, v_rule.amount_cents,
          v_rule.is_variable, v_rule.cadence, v_rule.days_of_month, v_rule.days_of_week,
          v_rule.anchor_date,
          case when v_keeps_history then p_effective_from else v_rule.starts_on end,
          v_rule.ends_on)
  returning id into v_successor_id;

  insert into public.occurrences
         (user_id, account_id, rule_id, projected_date, projected_amount_cents,
          actual_amount_cents, actual_date, is_overridden)
  select v_user_id, p_account_id, v_successor_id, o.projected_date, o.projected_amount_cents,
         o.actual_amount_cents, o.actual_date, true
    from public.occurrences o
   where o.rule_id = v_rule.id
     and o.user_id = v_user_id
     and o.is_overridden
     and o.status = 'projected'
     and o.projected_date >= p_effective_from
     and (v_rule.ends_on is null or o.projected_date <= v_rule.ends_on);

  if not v_keeps_history then
    delete from public.recurring_rules
     where id = v_rule.id
       and user_id = v_user_id;

    return query select null::uuid, v_successor_id;
    return;
  end if;

  -- `from - 1`, not `from`: both bounds are inclusive.
  update public.recurring_rules
     set ends_on = p_effective_from - 1
   where id = v_rule.id
     and user_id = v_user_id;

  return query select v_rule.id, v_successor_id;
end;
$$;

comment on function public.move_recurring_rule(uuid, uuid, date) is
  'Moves a recurring rule to another of the caller''s active accounts from p_effective_from on: closes it the day before and opens a successor on p_account_id with the same schedule, carrying hand-edited future occurrences across. closed_rule_id is null when nothing preceded the date and the whole rule moved. user_id is derived from auth.uid(), never a parameter.';

revoke all on function public.move_recurring_rule(uuid, uuid, date) from public;
grant execute on function public.move_recurring_rule(uuid, uuid, date) to authenticated;
