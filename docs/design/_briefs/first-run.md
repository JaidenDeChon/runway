# Brief: First run, with a bank connection

**Screen:** First run (`/first-run`), existing design in `docs/design/first-run/`.
**Decision behind it:** [ADR 0004](../../decisions/0004-plaid.md).

## What changes

First run asks for two things today: one account balance (step 1) and one
recurring bill or paycheck (step 2). Step 1 gains a second way in:
connecting a bank instead of typing a balance.

## Step 1 (phase 1)

Offer both paths: **Connect a bank** and **Enter a balance yourself**.
Which one leads is the designer's call. Connecting gives a better first
picture, but some people won't want to.

The connect path:

1. The time zone step from the accounts brief ("Which time zone do your
   banks use?", prefilled from the device).
2. Plaid's own window. Not designed here.
3. A short list of the accounts that came back, each with a checkbox, all
   checked except investment and loan accounts. A new user has no existing
   accounts to match, so this is simpler than the accounts screen's version.
4. Continue to step 2 as today.

The typed path stays exactly as it is now.

When connecting isn't available (deploy previews, or a user who isn't
allowed to link), step 1 shows only the typed path. No message is needed.

## Step 2 (phase 4)

Once Runway can spot repeating payments in a bank's history, step 2 can
open with them: "We found these repeating payments", each with a checkbox,
name, amount and how often it happens, plus a way to add one by hand
instead. This only appears after a bank was connected in step 1.

## States to export

| File | State |
|---|---|
| `step-1-choose.png` | Step 1 offering both paths |
| `step-1-choose-dark.png` | Same, dark |
| `step-1-accounts.png` | After connecting: the accounts that came back, with checkboxes |
| `step-1-desktop.png` | Step 1 offering both paths, desktop |
| `step-2-suggestions.png` | Phase 4: step 2 opening with found repeating payments |

## Out of scope

- Plaid's own window.
- Any change to the progress dots or the done card, unless the extra step
  needs one. If it does, say so in the spec.
