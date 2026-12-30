# 0004 — Connect banks through Plaid, on its Trial plan

**Status:** **decided — adopting Plaid.** Settled by the owner on 2026-12-17.
**Date:** 2026-12-17
**Supersedes:** [ADR 0002](./0002-bank-aggregator.md)'s "no aggregator" outcome,
for Plaid on its free Trial plan. 0002's evidence and its cost reasoning still
stand for every paid option.
**Bears on:** [#22](https://github.com/JaidenDeChon/runway/issues/22) (CSV and OFX import),
[#25](https://github.com/JaidenDeChon/runway/issues/25) (Aggregator integration, closed),
[#26](https://github.com/JaidenDeChon/runway/issues/26) (Actuals reconciliation),
[#56](https://github.com/JaidenDeChon/runway/issues/56) (Fold transfers into ordinary transactions)

---

## Context

ADR 0002 declined every bank aggregator because each one cost someone money
every month, and Runway has no way to pay for that. Plaid was never part of
that evaluation: issue #24 asked for non-Plaid options only.

Plaid now offers a **Trial plan**: production access, real bank data, no
charge, capped at 10 connections. That meets 0002's own cost threshold of
$0 a year. Runway has one user, the owner, who wants their balances and
transactions to arrive on their own, and is willing to work inside the cap.

This document records that decision and the scope the owner settled
alongside it, so each phase can be planned without re-asking.

---

## Decision

Runway connects bank accounts through Plaid. **Production uses the owner's
Trial plan. Everything else uses Plaid's Sandbox:** local development, CI,
and Netlify deploy previews (which get no Plaid keys at all; see
[Environments](#environments)).

Connecting a bank is **per account**. A linked account and a manual one sit
side by side, and any account can move between the two without losing its
history.

Plaid stays at the edge. Mapping Plaid's responses into Runway's shapes
happens in `server/`. The domain, the projection engine and the new
transactions model know nothing about Plaid beyond an external id and a
source column, so the same structures can be fed by CSV/OFX import (#22) if
Plaid ever goes away.

---

## The Trial plan, and the rules it forces

Checked against Plaid's own pages on 2026-12-16:

- **Eligibility.** US and Canada teams created on or after 2026-04-15. An
  older team gets *Limited Production* instead, which cannot connect Bank of
  America, Chase or Wells Fargo.
  ([What is the Plaid Trial plan](https://support.plaid.com/hc/en-us/articles/39994173227159-What-is-the-Plaid-Trial-plan))
- **10 Items, for good.** An Item is one login at one bank; it can hold
  several accounts. Calling `/item/remove` does **not** give the slot back,
  and every production access token counts.
- **Products.** Transactions (including Recurring Transactions and
  Transactions Refresh) and Balance are included.
- **Upgrading is one-way.** Once on a paid production plan, a team cannot
  return to Trial.
  ([Plaid pricing and billing](https://plaid.com/docs/account/billing/))
- `/accounts/get` is free and returns cached balances.
  `/accounts/balance/get` asks the bank live and is billed in production.
  ([Balance](https://plaid.com/docs/balance/))

Because a slot can never be recovered, these hold everywhere:

1. **Nothing but production touches production.** Tests, local development
   and deploy previews use Sandbox. A test run whose Plaid environment is not
   `sandbox` fails, the same way `tests/support/stack.ts` refuses a database
   that is not on loopback.
2. **A broken connection is repaired, never replaced.** Reconnecting uses
   Plaid Link's update mode on the existing Item. A fresh link for a bank
   that is already connected is refused.
3. **Linking is allowlisted in production.** Sign-up is open
   (`supabase/config.toml` `enable_signup = true`), and any signed-in user who
   links a bank spends one of the owner's 10 slots and makes Runway the
   custodian of a stranger's bank tokens. In production, the server refuses
   to create a link token unless the caller's user id is in
   `NUXT_PLAID_ALLOWED_USER_IDS`. An empty or missing list means nobody can
   link. Sandbox is not allowlisted.
4. **The production encryption key is backed up.** Losing
   `NUXT_PLAID_TOKEN_KEY` means re-linking every bank, and every re-link uses
   a slot.

---

## Scope

### Accounts and modes

- **Per account.** Every existing screen keeps working for manual accounts.
- **Linking can adopt an existing account.** After Plaid Link returns, each
  Plaid account can be matched to an existing Runway account (keeping its id,
  colour, recurring items and readings), created as a new account, or
  skipped.
- **Every Plaid account type can be linked**, subject to two rules:
  - Credit cards and loans are stored with a negative balance: money owed.
  - Investment and loan accounts are hidden from the dashboard's combined
    line by default (a `dashboard_hidden_accounts` row written at link
    time), because their balances move with the market or with
    amortization rather than with spending. The owner can show them.
- **Only US dollars.** Runway has no currency field. An account whose
  `iso_currency_code` is not `USD` cannot be linked, and the mapping screen
  says why.
- **A linked account stays fully editable.** Name, colour and the spending
  settings work as they do today. A balance typed by hand on a linked
  account is recorded as that day's reading and wins for that day. The next
  day's sync takes over from there.
- **Switching modes keeps everything.** Readings, transactions, recurring
  items and matches all stay. Each switch appears as an event row in that
  account's transactions ("Linked to <bank> ••1234", "Switched to manual").
- **Stopping sync on one account** marks it manual and ignores its data in
  later syncs. **Stopping sync on the last linked account of an Item** calls
  `/item/remove` and deletes the stored token. The confirmation says that
  linking that bank again later uses a new Trial slot.

### Balances and history

- **One reading per linked account per day.** A daily job records the
  balance even when nothing changed, so the chart's past is the real balance
  on every day.
- **Which balance:** depository accounts use `available` when Plaid gives
  one, otherwise `current`. Credit and loan accounts use `current`, negated.
  Everything else uses `current`.
- `balance_readings` gains a `source` column (`manual` or `plaid`) so a hand
  typed reading can win its day.
- **The past is drawn from readings plus real transactions.** Between two
  readings, and before the oldest one, the engine walks actual transactions
  rather than forecast items. Nothing invents and stores readings for days
  Plaid did not report. Phase 2 makes this engine change.
- **Old-balance warnings change.** Linked accounts leave the drift alert
  (`StaleBalancesAlert.vue`) and the `balance_stale_after_days` flag. They
  get a *needs reconnect* state instead, driven by Plaid's Item errors.

### Transactions

- **Stored in Supabase.** Re-asking Plaid for the same data every time a page
  opens is what this avoids.
- `/transactions/sync` with a stored cursor. Added, modified and removed are
  applied as Plaid reports them. A pending transaction's match moves to the
  posted one that replaces it (`pending_transaction_id`).
- **Two years of history on first link** (`days_requested: 730`, set when
  the link token is created). This gives matching and detection something to
  learn from. An Item's history depth is fixed when it is linked, so phase 1's
  link tokens already request Transactions this way. Otherwise phase 2 would
  need re-links, and each one spends a Trial slot.
- **Amounts** are converted to integer cents at the server edge, by parsing
  the decimal text, never by multiplying a float. Plaid's sign is the
  opposite of Runway's (Plaid: positive means money out), and the mapper
  flips it once, in one place, under test.
- **Calendar days.** A transaction's `date` is already `YYYY-MM-DD`. A
  balance reading's day is today in the owner's time zone (see
  [Time zone](#time-zone)).
- **A new `/transactions` page** lists every account's activity, including
  event rows for mode switches and balances typed by hand on manual accounts.
- **Transfers are two transactions** sharing a transfer group (#56). Card
  payments and moves into savings are transfers, never bills, so a card
  charge and the payment that clears it are not both counted against the
  owner. Recurring rules gain a `transfer` kind with a source and a
  destination account.

### Matching (#26)

The goal: once something actually happens, it replaces what was expected,
and the app gets the match right on its own as often as it can.

- **Signals.** Amount (wider tolerance when the rule `is_variable`), days
  early or late scaled to the rule's cadence, merchant (Plaid's
  `merchant_entity_id` and `merchant_name`, compared with the rule's name and
  with what the rule has learned), account, direction (money in or out),
  Plaid's `personal_finance_category`, and whether one candidate fits or
  several do.
- **Confident and unique: matched automatically.** Otherwise the
  transaction goes to a *Needs review* queue with its likely bills ranked
  and the reasons shown.
- **Linking by hand** is available from any transaction and any occurrence,
  and so is unmatching. Unmatching remembers "not this one" so the same pair
  is not matched again.
- **It learns.** Each confirmed or hand-made link stores the merchant on the
  rule as a hint, along with how early or late and how far off in amount it
  tends to land. After one hand-made link, the next one should match on its
  own.
- **A match settles the occurrence.** `status = 'confirmed'`, with the
  transaction's date and amount in `actual_date` and `actual_amount_cents`.
  It leaves the forecast; the transaction is now part of the past. In this
  version one transaction pays one occurrence; split payments are out of
  scope.
- **Late is not missed.** An expected occurrence whose date has passed with
  no match stays in the forecast, counted on the first day after the latest
  reading, until it is matched or the owner marks it skipped. After 3 days
  late it joins *Needs review*. Nothing is dropped silently.
- **No AI service.** Transaction descriptions stay between Plaid and
  Runway. Matching is a scored, deterministic function in `domain/`, tested
  like the rest of the engine.

### Detection

- **Recurring suggestions from Runway's own analysis**, not Plaid's
  Recurring Transactions endpoint, so it survives any Plaid plan change and
  is tested in `domain/`. It groups transactions by merchant, account and
  direction, reads the gaps (about 7, 14, 30 or 365 days) and how steady the
  amounts are, and needs 3 sightings (2 for annual). Suggestions show on
  `/recurring-items` to accept or dismiss; dismissals are remembered.
  Accepting one seeds its matching hints.
- **Spending is measured, per account.** Each linked account's monthly
  spending rate comes from its last 90 days of money out that is neither
  matched to a rule nor a transfer. Anything over 3× that account's typical
  purchase (the median) is flagged so the owner can exclude it. A typed
  figure overrides the measured one, and manual accounts keep a typed
  figure. This replaces the single
  `user_settings.monthly_discretionary_cents` / `discretionary_account_id`
  pair with per-account values.

  This is not the feature [ADR 0003](./0003-drop-income-prediction.md)
  dropped. 0003 declined predicting a recurring item's *amount* from its
  history. This measures the spending no recurring item describes, which
  had no data source until now.

### Sync and custody

- **One sync function, three triggers.** Locally: on page load and from a
  Refresh button. In production, also Plaid's webhook
  (`SYNC_UPDATES_AVAILABLE`, Item errors) and a daily scheduled job for the
  balance reading. Plaid cannot reach a laptop, so local development has no
  webhook.
- **The service-role key gets its first reader.** A webhook and a scheduled
  job run with nobody signed in, so RLS has no `auth.uid()` to check. The
  key is confined:
  - One server module creates the admin client, and a guard test (in the
    style of `tests/guards/occurrence-write-sites.test.ts`) fails if
    anything else imports it. It is never imported under `app/`.
  - The sync function takes a user id from its trigger: `requireUser(event)`
    for the Refresh button, the stored Item row for the webhook and the
    daily job. It never comes from a request body or query string.
  - Every query filters on that user id. Composite foreign keys still make a
    cross-user row a constraint violation even with RLS bypassed
    (`docs/database/schema.md`, "Cross-user integrity").
  - Everything the owner does by hand (linking a transaction, unmatching,
    excluding a purchase) still goes through RPCs under the owner's own
    session and RLS, like `override_occurrence` does today.
- **Access tokens are encrypted at rest** (AES-256-GCM under
  `NUXT_PLAID_TOKEN_KEY`, so a database dump alone does not expose them) and
  stored where no browser session can read them: RLS enabled, no grant to
  `anon` or `authenticated`. That is a deliberate exception to the canonical
  pattern in `docs/database/rls.md`, and phase 1 documents it there. The
  Item's readable details (bank name, status, last sync) live in an ordinary
  table that follows the canonical pattern.
- **Webhooks are verified** with Plaid's `Plaid-Verification` JWT and the
  key from `/webhook_verification_key/get`. An unverified or stale request
  is rejected before anything is read.
- **No balance, amount or description reaches a log.** Errors name Item
  ids, account ids, Plaid error codes and counts.

### Time zone

A scheduled job has no device to ask what day it is. When the owner links
their first bank, Runway asks for their home time zone, prefilled from the
device, and saves it as `user_settings.time_zone`. That column already
exists for exactly this: budgeting on home dates whatever device is in
hand. Bank dates are home dates.

---

## Environments

| | Plaid environment | Keys | Webhook | Daily job |
|---|---|---|---|---|
| Local `.env` | Sandbox | Sandbox secret | none | run by hand |
| GitHub Actions | Sandbox | Sandbox secret (Actions **and** Dependabot secrets) | none | not run |
| Netlify deploy previews | none | none: the connect button shows as unavailable | none | none |
| Netlify production | Production (Trial) | Production secret | yes | yes |

Deploy previews get nothing because they read and write the same hosted
database as production. A Sandbox link there would put fake bank data into
the owner's real account, and a production key there would spend Trial
slots on preview testing.

The variables, with placeholders, are in `.env.example`.

---

## Phases

Each phase's screens wait for their design export in `docs/design/`. The
briefs for Claude Design are in `docs/design/_briefs/`.

0. **This ADR, the design briefs and `.env.example`.**
1. **Connect and balances** ([#105](https://github.com/JaidenDeChon/runway/issues/105)). Link, update mode, adopt or create accounts,
   per-account mode switching, the allowlist, the daily reading, needs
   reconnect, the stale-warning changes, the time zone prompt, and
   onboarding's connect path.
2. **Transactions** ([#106](https://github.com/JaidenDeChon/runway/issues/106)). Storage and sync, two years of history, `/transactions`,
   the engine drawing the past from real transactions, and transfers (#56)
   with the recurring `transfer` kind.
3. **Matching** ([#107](https://github.com/JaidenDeChon/runway/issues/107), delivering #26). Scoring, automatic matches, *Needs review*, linking and
   unmatching by hand, learned hints, late occurrences, and the dashboard
   additions.
4. **Detection** ([#108](https://github.com/JaidenDeChon/runway/issues/108)). Recurring suggestions and per-account spending rates.

---

## Consequences

- **#25 stays closed.** The phase issues (#105 to #108) replace it.
- **#26 is delivered by phase 3** and closes when that phase lands.
- **#56 moves into phase 2.** Card payments make it necessary now:
  without transfers, linking a credit card counts its spending twice.
  *Update, 2026-12-29:* its storage half landed ahead of phase 2, as
  `public.transactions` (`docs/database/schema.md`). The recurring `transfer`
  kind and everything Plaid-specific are still phase 2's.
- **#22 (CSV/OFX import) is no longer the automation story.** It still has
  a use, for an institution Plaid cannot reach, and because Plaid stays at
  the edge it would feed the same transactions model. Its priority is the
  owner's call.
- **`docs/auth.md`, `.env.example`, `docs/database/rls.md` and
  `docs/database/schema.md`** change when phase 1 lands: the service-role
  key gains its reader, the secrets table is the documented exception to the
  canonical pattern, and the new tables join the schema doc and its mapping
  table.
- **New runtime dependency** in phase 1: Plaid's Node SDK, server-only.
- **The GLBA question in ADR 0002 gets sharper.** Runway becomes the
  custodian of live aggregator tokens, for the owner's own accounts only,
  which the allowlist is there to keep true. 0002's note that this deserves
  counsel before any other user links a bank still holds. This is not legal
  advice.

---

## The strongest argument against this

**The Trial plan is a ceiling, and a lot is being built under it.** Ten
connections can never be recovered. A bank that forces a fresh link, a
mistake during testing, or a few new banks over the years, and the feature
stops unless the owner moves to a paid plan, which ADR 0002 already decided
against and which cannot be undone. Plaid can also change or end the Trial
plan whenever it likes. Phases 2 to 4 are large, and all of it rests on a
free tier the project does not control.

**Why the decision still stands:** the cap is managed rather than ignored.
Sandbox handles everything that is not real use, broken connections are
repaired in place, linking is allowlisted, and the key is backed up. One
person's banks fit in 10 with room to spare. More importantly, phases 2 to 4
do not depend on Plaid. Transactions, matching, detection and measured
spending are built on a source-agnostic model, so if Plaid goes away, CSV/OFX
import (#22) feeds the same structures and none of that work is lost. What is
lost is automatic delivery, which is exactly where things stand today.

---

## What still needs a human

1. **Confirm the Plaid team is on the Trial plan**, not Limited Production,
   in the Plaid Dashboard.
2. **Fill in the app name and logo** that Plaid Link shows.
3. **Set the variables** in `.env.example` on each platform it names, and
   save the production `NUXT_PLAID_TOKEN_KEY` somewhere safe.
4. **Consider turning off sign-ups** on the hosted Supabase project.
   The allowlist protects Plaid either way, but nobody else needs an account.
5. **Run the briefs in `docs/design/_briefs/` through Claude Design** and
   commit the exports, phase 1's first.
6. **Decide #22's priority** now that it is no longer the automation story.
