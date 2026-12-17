# Brief: Transactions (new screen)

**Screen:** Transactions (`/transactions`), new. Its export goes in
`docs/design/transactions/`.
**Decision behind it:** [ADR 0004](../../decisions/0004-plaid.md),
"Transactions" and "Matching".

## Purpose

Show what actually happened in each account, and connect it to what Runway
expected. When a bank transaction is the rent payment Runway forecast, the
two get linked, and from then on the forecast uses the real date and amount.
Runway links them on its own when it's sure. When it isn't, this screen asks.

It sits in the sidebar's "My money" group, after Home.

## Layout

- **Header:** title, "Synced 12 minutes ago", and a Refresh button.
- **Filters:** account (all, or one), and status: All, Needs review,
  Matched, Not matched.
- **List**, grouped by day, newest first, with each date as a header.

## Rows

**A bank transaction row** shows:

- merchant or description, with the account's colour swatch and name below
- the amount. Money in and money out must read differently by more than
  colour: a sign at least.
- one status, at most:
  - **Matched**: a chip naming the bill or paycheck, such as "Rent"
  - **Needs review**: Runway found likely bills but wasn't sure
  - **Pending**: the bank hasn't posted it yet
  - **Transfer**: a chip naming the other account, such as "To Savings"
  - no chip: not matched to anything, which is normal for everyday spending

**An event row** is visually quieter, with an icon instead of an amount
column:

- "Linked to Harbor Bank ••4321"
- "Switched to manual"
- "Balance set by hand: $1,240.00", for a manual account or a hand-typed
  balance on a linked one. This also gives a manual account a history here.

## Transaction detail

Tapping a row opens a Sheet on mobile and a Dialog on desktop: date, posted
or pending, account, merchant, the bank's category, and the amount. Then
one of:

- **Matched:** what was expected (bill, expected date, expected amount),
  what happened, and the difference, such as "2 days late, $3.12 more".
  Action: **Unmatch**.
- **Not matched:** **Link to a bill or paycheck**, and **This is a
  transfer** (pick the other account).

## Linking to a bill or paycheck

The most important interaction on the screen. A list of candidates, best
first. Each shows the bill's name, expected date and expected amount, plus
short reasons: "Amount matches", "2 days late", "Same merchant as last
time". There's a way to search every bill when the right one isn't listed.

Choosing one links them and says what Runway learned: "Runway will
recognise Lumen Electric as this bill from now on."

## Needs review

The Needs review filter shows three kinds of item, grouped:

1. **Possible matches.** A transaction with its best guess:
   **Confirm**, **Choose another**, or **Not a bill**.
2. **Late bills.** A bill or paycheck that was expected 3 or more days ago
   and hasn't appeared: "Rent, expected Dec 1, not seen yet". Actions:
   **Link a transaction**, **Mark as skipped**, **Keep waiting**.
3. **Large purchases** (phase 4). One-off spending big enough to skew the
   monthly spending figure: **Count it** or **Leave it out**.

## Other states

- **No linked accounts:** explain what this screen does and link to
  Accounts to connect a bank. Manual accounts' event rows still show.
- **First sync running:** "Getting two years of history from Harbor Bank…"
  with a Skeleton list.
- **Nothing needs review:** a short, calm empty state for that filter.
- **Needs reconnect:** an Alert above the list naming the bank, with
  **Reconnect**.
- **Sync failed:** an Alert with **Try again**.
- **Loading.**

## States to export

| File | State |
|---|---|
| `default.png` | Mixed list: matched, unmatched, pending, transfer and event rows |
| `default-dark.png` | Same, dark |
| `desktop.png` | Same, desktop |
| `detail-matched.png` | Detail of a matched transaction |
| `detail-unmatched.png` | Detail of an unmatched transaction |
| `link-to-bill.png` | Choosing a bill, with ranked candidates and reasons |
| `link-to-bill-dialog.png` | Same, desktop Dialog |
| `needs-review.png` | Needs review: possible matches and late bills |
| `needs-review-empty.png` | Nothing needs review |
| `no-linked-accounts.png` | No linked accounts yet |
| `first-sync.png` | First sync running |
| `reconnect.png` | Needs reconnect alert |
| `large-purchases.png` | Phase 4: the large-purchases group in Needs review |

## Out of scope

- Editing a bank transaction's amount, date or description. They come from
  the bank.
- Adding transactions by hand.
- Splitting one transaction across two bills.
- Charts or spending breakdowns by category.
