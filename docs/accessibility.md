# Accessibility

What issue #20 audited, what it found, how the results are held, and what still
needs a person with a phone. The bar is WCAG 2.2 AA in both themes.

## What CI checks

`tests/e2e/accessibility.spec.ts`, at desktop and phone size:

| Check | Covers |
|---|---|
| axe, WCAG 2.2 A and AA plus its best practices | Every screen, every editor, the chart's table, a what-if preview, and households that are full, short and empty. In light and dark. |
| Touch targets of at least 44px | Every control on every screen and in the main editors, at phone size |
| Skip link | The first Tab reaches it and it moves focus past the menu |
| Rows read their figures | An account's row says its balance, not only its name |
| Chart and table agree | Today's balances, as the chart reads them out and as the table lists them |
| Less motion | A dialog opens without its animation when the device asks for that |

A new screen or dialog belongs in the first two. Reduced motion is on during the
axe checks, so a colour is never measured halfway through a fade.

axe finds roughly the mechanical half: contrast, names, roles, structure. It
can't tell whether a name is the right one or an order makes sense.

## What the audit found

| Found | Now |
|---|---|
| Muted text on grey, badges, warnings and dark-theme links were under 4.5:1 | Darker light-theme text colors, and `--link` and `--what-if` for the two fills that were being used as text |
| An unticked checkbox, radio or switch had an edge of about 1.3:1 | `--control`, at 3:1 or more |
| The focus ring faded into the page | The ring is the theme's foreground color |
| The date field's calendar button was black on black in the dark theme | `color-scheme` follows the theme |
| Many phone controls were 28 to 36px tall | 44px below `lg`; small ones like a checkbox keep their looks and stretch their touch area |
| Account and recurring rows were announced by name only, so their balance, schedule and amount were never read | The row reads "Edit", its name, then everything it shows |
| Signed amounts and the "Est." badge had their spoken form in an `aria-label` that screen readers ignore on plain text | Written as hidden text |
| No `lang`, no `main` landmark on sign-in and first run, no way past the menu | All three added |
| The chart's figures were only reachable one day at a time | **View as table** under the chart: every day, account and amount, open to everyone |
| Animation ignored the device's setting | `prefers-reduced-motion` cuts it across the app |
| Changing a column during an import changed the preview silently | How many rows can be read is announced |

## Left as it is

- **The edge of a text field** is about 1.3:1. Its label and its place in the form
  identify it, so this isn't counted as a failure, but a stronger edge would help.
  It is shadcn's default and changes the look of every form: a design decision.
- **The arrow keys on the chart** still read one day at a time. The table is the
  equivalent, and the keys are quicker for a single day.
- **Links inside a sentence** aren't 44px tall. WCAG exempts them, since padding
  one would push its line apart.

## On real devices

Nothing below has been done yet. Emulated phones can't show how a screen reader
speaks, what the keyboard covers, or how a thumb lands.

| Try | iPhone, Safari and VoiceOver | Android, Chrome and TalkBack |
|---|---|---|
| Sign in with a password manager | | |
| Swipe through the dashboard: the summary, the table button, each upcoming item | | |
| Open **View as table** and move by row and by column | | |
| Open an account, change its balance, save. Focus returns to the row | | |
| Type a negative balance with the sign button | | |
| Move a slider in the chart's display settings | | |
| Edit a date with the keyboard open: the field and **Save** stay reachable | | |
| Turn on Reduce Motion and open an editor | | |
| Set text to its largest size: nothing is cut off | | |

Write the device, its version, the date and what happened in the cell.
