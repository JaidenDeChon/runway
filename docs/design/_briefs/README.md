# Design briefs

A brief is what goes **into** Claude Design. A screen directory
(`docs/design/<slug>/`) is what comes **out**. Nothing here is a design, and
nothing here should be built from: a screen's UI waits until its export has
landed, per `CLAUDE.md` and [`../README.md`](../README.md).

The leading underscore keeps this folder from looking like a screen slug,
the same as `_assets/` and `_tokens.md`.

## The briefs

These cover the bank-connection work in
[ADR 0004](../../decisions/0004-plaid.md). Each one says which phase needs
which state, so the export can arrive in pieces.

| Brief | Screen | New or existing | Needed by |
|---|---|---|---|
| [`accounts.md`](./accounts.md) | Accounts | existing (`docs/design/accounts/`) | phase 1, plus one state in phase 4 |
| [`first-run.md`](./first-run.md) | First run | existing (`docs/design/first-run/`) | phase 1, plus one state in phase 4 |
| [`transactions.md`](./transactions.md) | Transactions | **new** (`docs/design/transactions/`) | phases 2 and 3 |
| [`dashboard.md`](./dashboard.md) | Home | existing (`docs/design/dashboard/`) | phases 1 and 3 |
| [`recurring-items.md`](./recurring-items.md) | Recurring items | existing (`docs/design/recurring-items/`) | phases 2 and 4 |

Phase 1 needs `accounts.md` and `first-run.md` first.

## How to use one

1. Paste **Shared context** (below) into Claude Design, then the brief.
2. Ask for the written specification as well as the screens. It does not
   produce one by default. Ask for: the shadcn component inventory, the
   layout at 375px and on desktop, every state the brief lists, interaction
   behaviour, copy, and any token decision that isn't obvious.
3. Export one PNG per state, named as the brief names it.
4. For an **existing** screen, put the new PNGs in that screen's `screens/`
   folder and add the new spec text to its `spec.md` under a heading
   `## Bank connections (ADR 0004)`. Replace `reference.html` with the new
   export.
5. For the **new** Transactions screen, follow "Adding a screen" in
   [`../README.md`](../README.md).

## Shared context

Paste this ahead of every brief.

> Runway is a personal cash-flow app with one question at its centre: given
> what's coming, when does my balance dip lowest, and does it stay above my
> safety cushion?
>
> It has five screens today. **Home** draws a balance line from two weeks
> back to a 30, 60 or 90-day horizon, with a "lowest projected balance" card
> (verdict: Covered, Tight or Short) and an Upcoming list of bills and
> paychecks; tapping a day opens a day-detail editor. **Will I Make It?**
> asks whether the money lasts until a bill or a date. **Recurring Items**
> lists bills and income. **Accounts** holds each account's balance and the
> safety cushion. **First run** collects one account and one recurring item.
>
> We are adding bank connections through Plaid. An account can be *linked*
> (balance and transactions arrive on their own) or *manual* (typed by hand,
> as today), and can switch either way without losing history. Linked
> accounts bring real transactions, which replace expected bills and
> paychecks once they happen.
>
> Plaid's own connect window ("Plaid Link") is Plaid's UI and is not ours to
> design. Design what comes before it and what comes after.
>
> Rules for every screen:
> - Build at 375px wide first, then desktop. Every state comes in light and
>   dark.
> - Use the existing design system and shadcn component names (Card, Badge,
>   Alert, Sheet on mobile and Dialog on desktop for editors, ToggleGroup,
>   Select, Checkbox, Switch, Button, Input, Separator, Skeleton, Popover).
> - Colour meanings already in use: `--chart-1` is the combined balance
>   line, `--chart-2` to `--chart-4` are the three account colours,
>   `--chart-5` marks what-if previews, `--chart-warning` is the amber of
>   "Tight" and of the old-balance alert, `--chart-negative` and
>   `--destructive` mean money short. Don't introduce new colours; if a
>   state seems to need one, say so in the spec.
> - Never carry meaning by colour alone. Pair it with an icon or a word.
> - Touch targets are at least 44px.
> - Every name, bank and amount is invented. Use made-up banks such as
>   "Harbor Bank" and "Northwind Credit Union", and made-up merchants such
>   as "Lumen Electric" and "Greenway Apartments".
