# Brief: Recurring items, with transfers and suggestions

**Screen:** Recurring items (`/recurring-items`), existing design in
`docs/design/recurring-items/`. Its income-prediction sections were dropped
by ADR 0003 and stay dropped; nothing here brings them back.
**Decision behind it:** [ADR 0004](../../decisions/0004-plaid.md),
"Transactions" and "Detection".

## Transfers (phase 2)

A recurring item can be a bill, income, or now a **transfer**: money moving
between two of the user's own accounts, such as a monthly credit card payment
or a move into savings. Transfers have to be their own kind. Counting a card
payment as a bill would count the card spending twice once the card is
linked.

- The editor's Bill / Income control gains **Transfer**. A transfer has a
  **From** account and a **To** account instead of one account, plus the
  usual amount, cadence and next date.
- The list's filter gains **Transfers**. A transfer row names both accounts,
  such as "Checking → Visa".

## Suggestions (phase 4)

Runway reads the bank history and spots payments that repeat. Show them in
their own group at the top of the list, such as "Suggested · 3". Each one
shows:

- the merchant as the name, the account, and bill or income
- the amount, or a range when it varies ("$54–$61")
- how often it repeats and the next expected date
- the evidence: "Seen 6 times since June"

**Add** opens the normal editor prefilled. **Dismiss** removes it, and it
won't come back.

## Last paid (phase 3, optional)

Once transactions are matched, a row could show "Last paid Dec 1 · $57.12".
Include it if it earns its space at 375px. Leave it out if it doesn't, and
say so in the spec.

## States to export

| File | State |
|---|---|
| `edit-transfer.png` | Editor with Transfer selected, mobile |
| `edit-transfer-dialog.png` | Same, desktop |
| `filter-transfers.png` | List filtered to transfers |
| `suggestions.png` | Phase 4: suggestions group above the list |
| `suggestions-dark.png` | Same, dark |
| `suggestion-add.png` | Phase 4: editor prefilled from a suggestion |
| `last-paid.png` | Phase 3, optional: rows with "Last paid" |
