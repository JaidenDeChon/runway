# Brief: Home, with real transactions

**Screen:** Home (`/`), existing design in `docs/design/dashboard/`.
**Decision behind it:** [ADR 0004](../../decisions/0004-plaid.md),
"Balances and history" and "Matching".

## What changes

Today everything left of the today marker is worked out from typed balances
and the recurring items. With a linked account the left side is the real
balance on each day, and the right side is the forecast running on from it.
Expected bills and paychecks are replaced by what actually happened once it
happens. Home needs to show that, and to point at anything Runway couldn't
sort out on its own.

## Additions

**1. Needs review card (phase 3).** Shown only when something needs the
user, such as "2 possible matches · 1 late bill", with **Review**, which
opens Transactions filtered to Needs review. Choose its placement with the
existing mobile order (chart, lowest balance, Upcoming) and the desktop grid
in mind.

**2. Past days show what happened (phase 3).** For days before today, the
chart tooltip and the day-detail Sheet/Dialog list the real transactions,
each with its matched bill as a chip where there is one, instead of
forecast items. A past day's transactions can't be edited here. One action,
**Link to a bill**, opens the same linking flow as on Transactions. Future
days keep today's day editor unchanged.

**3. Late bills in Upcoming (phase 3).** A bill that was expected but hasn't
appeared sits at the top of Upcoming: "Rent, expected Dec 1, 3 days late",
in the amber warning style with a word or icon, not colour alone. It's still
counted in the forecast. Tapping it offers **Link a transaction** and
**Mark as skipped**.

**4. Freshness and reconnecting (phase 1).** A quiet line near the chart:
"Balances synced 2 hours ago". When a bank needs the user to sign in again,
an Alert above the chart names the bank, with **Reconnect**. It sits where
the old-balance alert sits now. The old-balance alert stays for manual
accounts only and only ever names manual accounts. Design both appearing
at once.

## States to export

| File | State |
|---|---|
| `freshness.png` | Default with the "synced" line, all accounts linked |
| `reconnect-alert.png` | Reconnect Alert, plus the old-balance alert for a manual account |
| `needs-review.png` | Needs review card shown |
| `needs-review-desktop.png` | Same, desktop grid |
| `past-day-tooltip.png` | Desktop tooltip on a past day listing real transactions |
| `day-detail-past.png` | Day-detail Sheet for a past day |
| `upcoming-late.png` | Upcoming with a late bill at the top |
| `upcoming-late-dark.png` | Same, dark |

## Out of scope

- The chart's shape, axes, density panel and what-if mode.
- A separate "recent activity" card. Transactions covers that.
