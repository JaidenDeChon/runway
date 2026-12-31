# Performance

What issue #21 measured, what changed because of it, and the limits CI now
holds. Every figure here can be produced again with the command beside it.

## The forecast

The test household is ten accounts, fifty rules and two years of history: a
balance reading a week and two transactions a day on every account, 200 edited
occurrences (`domain/fixtures/large-household.ts`). Median, Node 22 on a Linux
container, after warm-up:

| Forecast | Before | After |
|---|---|---|
| 30 days | 19.0 ms | 1.7 ms |
| 90 days | 19.7 ms | 2.4 ms |
| 730 days | 42.8 ms | 9.1 ms |
| Shortfall outlook, 180 days | 22.1 ms | 2.9 ms |

Nearly all of it was history. Every past balance reading was walked from its own
day to the end of the window, so the cost grew with readings times days: a
hundred readings meant a hundred walks. A reading already contains everything
before it, so the walk now starts at the last one taken before the window opens
and goes once. Four years of history costs about 1.5 times what one year does.

Old and new gave identical output on 4,000 generated households with overlapping
readings, imports and edits, and the golden fixtures didn't change.

`tests/domain/benchmark.test.ts` holds the limits: 5 ms at an ordinary size, 25
ms at this one, and a cost that doesn't follow the length of the history. They
are loose on purpose. A shared CI machine is noisy, and what they catch is a
change in shape, not a slow afternoon.

## Not a worker

Projection stays on the main thread. At the size above, copying the household to
a worker takes 2.6 ms and copying the answer back about 1 ms more, against 2 ms
to compute it. A worker would be slower and would make every figure on screen
arrive late.

Look again if a 90-day forecast passes 16 ms, one frame, on a real phone.

## How often it runs

Every engine call in `app/` sits in a `computed`, so it runs again only when its
own inputs change. The dashboard made two calls, one for the chart and one for
the legend, which are the same work unless an account is hidden. It now makes one
until something is.

## The database

`tests/integration/query-plans.test.ts` fills the tables with twenty of these
households and reads the plan of every query the app sends. All of them use an
index that already existed, and the slowest took 2.3 ms, so this added none.

Two lists could pass the 1,000 rows the API silently stops at: balance readings
(just before two years at this size) and edited occurrences. Both are now read a
page at a time. Losing the newest past readings would have started the
look-back from the wrong balance.

Only transactions a forecast can depend on are read at all
(`transactionsNeededFrom`): 1,860 of 14,600 here.

## Download size

`bun run check:bundle` weighs what a first visit to each page fetches, gzipped,
and CI fails past **275 kB of script or 20 kB of style**. That is about 5% above
the heaviest page.

| Page | Script |
|---|---|
| Dashboard | 260.0 kB |
| Recurring items | 258.3 kB |
| Accounts | 243.8 kB |
| Will I make it? | 238.0 kB |
| Sign in | 184.8 kB |

Reading bank files was 16 kB of the accounts page. It is now fetched when Import
is first pressed.

The December 2026 package updates added 17 kB to the dashboard. Almost all of it
is reka-ui 2.13, the library under every dialog, menu and select: its keyboard and
screen reader support grew. It is used on every page, so the limit moved with it.

The largest single piece is the shared entry chunk at 150 kB, mostly Vue and the
Supabase client. The client brings storage and realtime code Runway never calls.
Leaving that out means replacing the client `@supabase/ssr` expects, which is
more risk than a one-time download is worth today.
