# Brief: Accounts, with bank connections

**Screen:** Accounts (`/accounts`), existing design in `docs/design/accounts/`.
**Decision behind it:** [ADR 0004](../../decisions/0004-plaid.md), "Accounts
and modes" and "Balances and history".

## What changes

Today every account is typed by hand, and a disabled "Connect a bank" card
with a "Coming soon" badge sits under the list. That card becomes the way in.
After this work an account is either **linked** to a bank, so its balance
arrives every day on its own, or **manual**, as today. The list mixes the
two, and any account can switch either way without losing its history.

## The connect flow (phase 1)

1. **Connect a bank.** The card turns into a real action.
2. **Time zone, first connection only.** "Which time zone do your banks use?"
   with a Select prefilled from the device and one sentence on why: bank
   dates are counted in this zone. Continue opens Plaid's own window, which
   we don't design.
3. **Choose what to add.** After Plaid returns, list the bank's accounts:
   name, type (checking, savings, credit card, loan, investment), last four
   digits, current balance. Each row picks one of:
   - **Add as a new account**, the default when nothing matches.
   - **Use for an existing account**, with a Select of the user's manual
     accounts. This keeps the existing account's colour, recurring items and
     history.
   - **Don't add.**

   Two special rows:
   - An investment or loan account, with a note: "Hidden from your forecast
     at first. You can show it from the chart's legend."
   - An account not in US dollars, disabled, with the reason.

   One primary button, "Add accounts".
4. **First sync.** Back on the list, new linked rows show a syncing state
   while two years of history arrive.

## The list (phase 1)

A **linked row** shows the colour swatch, the account name, the bank name
with the last four digits, "Synced 2 hours ago", and the balance. A
**manual row** stays as it is today, with "Balance as of …".

A linked row can need attention: **needs reconnect** when the bank asks the
user to sign in again. Show it on the row with a word and an icon (not
colour alone) and a "Reconnect" action. Reconnect repairs the existing
connection.

## The editor for a linked account (phase 1)

The same Sheet (mobile) and Dialog (desktop) as today, with:

- Name, line colour, and the spending settings, as now.
- **Balance stays editable**, with help text: "A balance you type counts for
  today. Tomorrow's sync takes over from there."
- A read-only line naming the bank, the last four digits and the last sync.
- **Stop syncing**, which turns this account back into a manual one and
  keeps its history. It needs a confirmation, in two versions:
  - Other accounts at the same bank are still linked: a plain confirmation.
  - This is the last linked account at that bank: the confirmation also
    says "This ends the connection to Harbor Bank. Connecting it again later
    uses one of your 10 bank connections."
- Archive, as today.

A **manual** account's editor gains **Link to a bank**, which runs the
connect flow with this account preselected under "Use for an existing
account".

## When connecting isn't available (phase 1)

On deploy previews, and for anyone not allowed to link banks, the card
can't connect. Design a quiet unavailable state: "Bank connections aren't
available here." Not an error.

## Spending, per account (phase 4)

Today one card holds a single monthly spending figure drawn from one
account. It becomes per account:

- A **linked** account shows a measured monthly figure: "Measured from the
  last 90 days", with an option to type a figure instead.
- A **manual** account shows a typed figure, as today.
- When large one-off purchases were found, a line such as "2 large purchases
  flagged" opens a list where each can be left in or taken out of the
  measurement.

## States to export

| File | State |
|---|---|
| `connect-available.png` | List of two manual accounts; the bank card is now an action |
| `connect-time-zone.png` | First-connection time zone step |
| `connect-choose.png` | Choosing what to add: one new, one "use for existing", one investment, one non-USD disabled |
| `connect-syncing.png` | List right after: linked rows syncing |
| `mixed.png` | List mixing linked and manual accounts |
| `mixed-dark.png` | Same, dark |
| `mixed-desktop.png` | Same, desktop |
| `needs-reconnect.png` | A linked row that needs reconnecting |
| `edit-linked.png` | Editor for a linked account, mobile Sheet |
| `edit-linked-dialog.png` | Same, desktop Dialog |
| `stop-syncing.png` | Confirmation, other accounts still linked |
| `stop-syncing-last.png` | Confirmation, last account at that bank |
| `connect-unavailable.png` | Connecting not available here |
| `spending-per-account.png` | Phase 4: per-account spending with a measured figure and flagged purchases |

## Out of scope

- Plaid's own window.
- Bank logos. Use the bank's name.
- Any change to the safety cushion card.
