# Balance payments: the headless layer

Tips from a reader's balance, and the reader's and writer's money views, as
plain data behind four hooks. A UI renders these hooks and nothing else: it
never imports Convex, the wallet kit, `lib/stellar` or the files below the
line. Stellar testnet only; every screen says so.

```tsx
import { useBalance } from '@/hooks/payments/useBalance'
import { useTip } from '@/hooks/payments/useTip'
import { useActivity } from '@/hooks/payments/useActivity'
import { useEarnings } from '@/hooks/payments/useEarnings'
```

Types are in `types.ts`; money formatting in `money.ts`; tip targets from a
string article id in `target.ts`.

## Hooks

### `useBalance(): BalanceView`

The signed-in reader's balance.

| `status`      | Meaning                             | Figures                                                                                                                         |
| ------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `loading`     | auth or the first answer is pending | `available`, `pending`, `limits` are `null`; `amounts` is empty                                                                 |
| `signed-out`  | no reader                           | as loading                                                                                                                      |
| `none`        | signed in, answered, no balance yet | an exact zero ("$0.00", not converted; `exact` and `price` null)                                                                |
| `ready`       | answered                            | `available` (converted at today's price: `converted: true`), `pending` (accepted tips not yet paid, exact), `limits`, `amounts` |
| `closing`     | the balance is being withdrawn      | figures as ready; tips are refused                                                                                              |
| `unavailable` | payments could not load or answer   | `null`; reading is unaffected                                                                                                   |

Also: `device` (`loading`, `ready`, `needs-setup`, `unavailable`): whether
this device can tip without a prompt; `online`; `settlement.expectedWithinMs`;
`exact` (`{ token: 'XLM', available }`: spendable in base units, the token
amount behind the converted figure, null until read); `price` (`{ perToken,
asOf }`: the dollar price of one XLM the conversion used, exact to four
decimals, "1 XLM is $0.1273 now", and when it was read; null when there is
no converted figure or no price); `asOf` (client time the figures were last
known current: it follows the clock while online and stops when offline, so
a screen can say "as of 4 minutes ago"; null until read).

**No price known.** With a balance but no cached price to convert it with,
`status` stays `ready` (or `closing`) and the dollar value is unknown, never
"≈ $0.00": `available` is `null`, `price` is `null`, `exact` holds the token
amount, `amounts` is empty and `noAmountReason` is `'price'` (a control's
`blocked` is `'price'`). Show `exact` with "Dollar amounts are not available
right now, so tipping is paused." With a price too old for a tip the server
sends no `limits`: the balance still reads, `amounts` is empty and the reason
is `'price'` too. Tip-time figures (`pending`, `limits`) are unaffected. The price per
token is floored to four decimals ($0.12735 reads "$0.1273").

If the reader spent from the balance outside the app, spendable can be
below zero on the ledger: `available` reads "$0.00" and no amount fits
(`noAmountReason: 'balance'`).

Never: prints a placeholder zero, asks for a wallet signature, or moves money.

### `useTip(target, meta): TipController`

One control for an article or a passage. `target` names what is tipped;
`meta` labels the optimistic row ("Sending") before the server answers.

`TipTarget.articleId` is an `Id<'articles'>`. An article view that holds the
id as a string from the server HTML makes the target with `tipTargetOf(id,
passage?)` (or the id alone with `articleIdOf(id)`) from `target.ts`: each
checks the string's shape and returns `null` when it is not a document id,
so render no control. The server checks that the id is an article's; one
that is not fails the tip, with nothing charged.

- `ready` false: the balance, the device or the article check is loading.
  Show nothing, or the control disabled; `amount` is `null`. Signed out
  (`unavailable` is `'signed-out'`): the price has not been read here yet, so
  a host keeps the price the page came with.
- `warming` true: signed in and the payments code is still loading. Show the
  control; a tap is kept (`queued`) and sent once, when ready. The kept tap
  holds what was pressed: the target, the amount (the button's $1) and a
  request id, fixed at the press. A later change of target (the reader
  selects another line) or of amount does not change it, and a second press
  while it waits is ignored. It is sent only at the amount pressed: if the
  reader's ladder does not offer that amount when the controller is ready,
  nothing is sent and `missed` is true. A press never sends another
  amount, lower or higher. It waits at most 3 s: past that it is dropped, nothing is sent, and `missed`
  is true until the control is pressed again. Say so in place ("Nothing
  sent. Tap to tip.").
- `unavailable` (not `null`): this reader cannot tip here from the balance
  (`signed-out`, `no-balance`, `closing`, `device`, `own-article`,
  `not-tippable`, `settlement-off`, `not-loaded`, `absent`). Keep any other
  tip path the page has; `absent` means no payments shell is mounted.
- `amount`: what the button states and sends ("Tip this line $0.10");
  `amounts`: the quick choices within every limit; `setAmount(cents)`.
  Write the button's and the choices' text with
  `formatMoney(cents, { short: true })` ("$1", "$0.50"); `display` is the
  row form ("$1.00").
- `blocked`: `cap`, `daily`, `balance`, `price` (no price known) or
  `choose`, with no token figure.
- `signedOut`: always present. For a signed-out visitor, `{ signedOut: true,
amount, amounts }`: the default and the ladder from public data only (the minimum
  tip, the per-tip cap and the current price; never a balance or a daily
  remainder), so the button states an amount ("Tip Tomás $0.10") and opens
  sign-in. `amount` and `amounts` stay null and empty while signed out.
  `null` once signed in. A choice made while signed out carries into the
  signed-in amounts and is never raised. Do not hard-code "$1": at today's
  cap the offer is 10¢, 25¢ and 50¢.
- A tip intent carried through sign-in: pass its `amount` (a ceiling) to
  `setAmount` on return. It is checked against the reader's own ladder and
  never raised: the amount if offered, else the largest offered amount
  below it, else none (`clampIntent` in `views.ts`; $1 at a cap near 64¢
  gives 50¢).
- `tip()`: sends at once, no wallet prompt. `state.phase` goes `sending`, then
  `sent` only after the server accepted (final: there is no Undo), or
  `failed` (nothing charged), `offline` (checked first, nothing sent),
  `needs-funds`. A second tap in the same tick, while sending, or while the
  last tip still shows as sent is ignored synchronously (not queued).
  `reset()` returns to `idle`.

Never: sends twice for one tap or a double tap, says "Sent" before the
server accepted, follows the writer, saves a highlight, or shares anything.

### `useActivity(role): ActivityView`

`role` `reader`: tips sent; `writer`: tips received. Newest first, paged
(`canLoadMore`, `loadMore()`, `loadingMore` while a further page loads;
`canLoadMore` is false while one loads, so render "Show more" when either
is true); `status` `loading` (the first page), `ready` or `unavailable`.
Each `ActivityItem`:

- `amount`: the tip as the reader sent it, whole cents ("−$1.00" on a
  reader's row).
- `net`: the writer's exact share, up to six decimals ("+$0.0975" on a
  writer's row, then "from a $0.10 tip" from `amount`). Both are on the
  item; a screen never computes one from the other.
- `status`: `sending` (reader only, not answered), `sent` (accepted, on its
  way), `on-chain` ("Added to earnings"), `not-paid` with `reason`
  (`shortfall`: on hold until the reader adds money; others final).
  `paid`, `paidNet`: what reached the writer of a tip paid in part.
- `fee`: the platform's 2.5% of the tip (`amount - net`); `unpaid`,
  `unpaidNet`: what is not paid yet, and the writer's share of it. All
  exact, from the server: a screen never subtracts amounts. A sending row
  has `net`, `fee` and `unpaidNet` null and `exact` null: they are unknown
  until the tip is accepted, so a screen must not print them.
- `lagging`: accepted and older than settlement normally takes.
- Readers can match their `requestId` to a receipt and use `txHash` to
  check a settled payment when the transaction is available.
- Writers identify each entry by its receipt or credit `id`. Their
  `counterparty` is always "A reader". Both `requestId` and `txHash` are null.

### `useEarnings(): EarningsView`

The signed-in writer's money. Figures exist only when `status` is `ready`.
`status: 'none'`: signed in, never published and never received a tip:
there are no earnings to show (not earnings of zero). `isWriter` says the
same in every state: true when `ready`, false when `none`, null while not
known (loading, signed out, unavailable). `asOf` as on the balance. `oldestPendingAt`: when the oldest tip still on its way was
accepted (server time; null when none), so a screen applies the lag rule
("taking longer than usual" after 5 minutes) without scanning rows;
`lagging` is that rule applied.

- `available`: paid on chain and collectable now ("Ready to withdraw").
- `pending`: accepted, not yet paid ("On its way").
- `collected`: already in the writer's wallet ("Paid to your wallet"); the
  only figure that may say "paid to your wallet".
- `onHold`, `notPaid` with `counts`; `lagging`; `exact` token amounts.
- A tip paid in part counts its paid part as available (once, as one tip)
  and the rest as on hold or not paid.

`useNow(everyMs)` gives the time for "4 min ago" and lag notices.

## A tip on hold (shortfall)

When a tip is paid out and the reader's balance is short, the tip is on hold
until the reader adds money. Where it sits:

|              | Reader (`useBalance`, `useActivity('reader')`)                          | Writer (`useEarnings`, `useActivity('writer')`)                                        |
| ------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Figure       | inside `pending` (its unpaid part stays reserved); never in `available` | in `onHold` (its unpaid share) with `counts.onHold`; never in `pending` or `available` |
| Row          | `not-paid`, `reason: 'shortfall'`, `unpaid`                             | `not-paid`, `reason: 'shortfall'`, `unpaidNet`                                         |
| Told         | the balance was short; add money and it goes through                    | waiting on a reader's balance                                                          |
| Paid in part | the paid part has left the balance; `unpaid` stays reserved             | the paid part is in `available`; the rest in `onHold`                                  |

A tip can be accepted for a reader whose balance later empties (spent
outside the app): until the payout is attempted it reads "on its way"
(`pending`) on the writer's side; at the payout it moves to on hold.

## Showing money

One formatter, `formatMoney(cents, options)` in `money.ts`, writes every
amount; a `Money`'s `display` is its output with the defaults.

- **Exact always:** two decimals, more only for fractions of a cent, up to
  six ("$1.00", "$0.0975", "$2.925"); trailing zeros after the second
  decimal dropped; nothing rounded for display. An amount below the sixth
  decimal reads "$0.00", with its exact token amount (`exact`) one tap away.
  "<$0.01" is never used on these figures.
- **A top figure is the sum of its rows**, so a list never contradicts it.
- **Options:** `sign: 'minus' | 'plus'` for a row's direction ("−$1.00",
  "+$1.95"); `converted` and `convertedStyle: 'plain' | 'approx'` for a
  figure converted at today's price; `short: true` for the tip button and
  the amount choices, which drops ".00" from whole dollars and keeps cents
  otherwise ("$1", "$0.50", "$2.50"). Receipts and rows keep two decimals
  ("−$1.00"): write a button's text with
  `formatMoney(amount.cents, { short: true })`, a row's with `display`.
- **Which figures are conversions** (`converted` is the only source for
  "≈", per figure):

  | Figure                                           | Kind                                                                                    | `converted` |
  | ------------------------------------------------ | --------------------------------------------------------------------------------------- | ----------- |
  | Reader `available` (Ready to tip)                | today's price applied to the XLM held                                                   | `true`      |
  | Reader `pending`                                 | sum of tips' cents fixed at tip time                                                    | `false`     |
  | Writer `available` (Ready to withdraw, arrived)  | sum of shares' cents fixed at tip time                                                  | `false`     |
  | Writer `pending` (On its way)                    | sum of shares' cents fixed at tip time                                                  | `false`     |
  | Writer `collected` (Paid to your wallet)         | collected shares' cents (tip time, average cost) plus wallet tips' cents at their quote | `false`     |
  | Writer `onHold`, `notPaid`, `total`              | sums of tip-time cents                                                                  | `false`     |
  | A row's `amount`, `net`, `paid`, `fee`, `unpaid` | tip-time cents                                                                          | `false`     |
  | A tip button's amount and the ladder             | cents chosen at tip time                                                                | `false`     |

  A screen writes "≈" wherever a figure's `converted` is true, the bar's
  balance item included: `display` is that form ("≈ $18.40", two decimals),
  and `spoken` says "about 18 dollars 40" for a screen reader
  (`spokenMoney`).

- **Spoken form** (`spokenMoney(cents, { converted, sign })`, and a
  `Money`'s `spoken`): under one dollar it is said in cents, never as a
  decimal of a dollar ("9.75 cents", "50 cents", "10 cents"); from one
  dollar up, dollars then cents ("1 dollar", "2 dollars 50", "18 dollars
  40"). "about" for a converted figure; "plus" or "minus" for a signed one
  ("plus 9.75 cents" for a writer's row, "minus 1 dollar" for a reader's).
  A `Money`'s `spoken` has no sign: a row label passes the row's `sign`.

- **Converted figures:** a `Money` converted from a token amount at today's
  price (the reader's spendable `available`) has `converted: true`; its
  price time is the view's `asOf` and its token amount the view's `exact`.
  Figures stored at tip time have `converted: false`. A converted figure is
  written to the cent, floored (never more than it buys), with "≈" (the balance
  is held in XLM, so its dollar figure moves with the price): `CONVERTED_STYLE` is `'approx'` ("≈ $2.54"); `'plain'` writes
  "$2.54". Change it there, not in a surface.
- `null` means "not read yet": show a skeleton, never "$0.00".
- There is no `formatExactCents` (it was removed): every amount goes through
  `formatMoney`.
- `money-samples.ts` exports `MONEY_TEXT_SAMPLES` (plain, six decimals,
  cents, signed, converted, zero, short, dust): sample outputs of
  `formatMoney` (`text`) and `spokenMoney` (`spoken`) that a component
  parsing or speaking the text imports in its own tests.

## Without a backend: `fake.ts`

```tsx
import { PaymentsRuntimeContext } from '@/lib/payments/runtime'
import { fakeRuntime } from '@/lib/payments/fake'
;<PaymentsRuntimeContext.Provider value={fakeRuntime('lagging')}>
  <Screen />
</PaymentsRuntimeContext.Provider>
```

Scenarios (`FAKE_SCENARIOS`): `ready`, `sending`, `sent`, `pending`,
`available`, `lagging`, `failed`, `partly-paid`, `empty`, `loading`,
`unavailable`, `offline`, `signed-out`, `signed-out-dollar`. Each is a fixed snapshot; the hooks' actions do
nothing. `fakePayments(name)` returns the raw views for tests.

`signed-out` (an offer of 10¢, 25¢, 50¢, 10¢ by default) and
`signed-out-dollar` ($1, $2, $3, $5, $1 by default) show the signed-out
offer.

`fakeRuntime(name, { role })`: `both` (default; tips sent to another writer
on the reader side, tips received on the writer side), `reader` (earnings
`none`) or `writer` (balance `none`, tips unavailable: `no-balance`).

---

## Below the line (do not import from a UI)

- `runtime.ts`: `PaymentsRuntimeContext` and `shellRuntime`, the default
  runtime over `store.ts`, with the blank views and the controller a control
  shows before the engine has written its own. It loads with the screens.
- `store.ts`: the store the shell and engine share; the only payments code in
  a first load, so it holds state only (a view the engine has not written is
  `null`). Counts mounted shells; queues taps made before the engine.
- `components/payments/PaymentsShell.tsx`: in the root layout; loads
  `PaymentsEngine` after first paint for a signed-in reader, inside its own
  boundary, and retries after a failure. Payments failing never takes the
  page with them.
- `outbox.ts`: tips not yet answered, per user, in `localStorage`; a signed
  submit is resent unchanged after a reload and accepted once. An unsigned
  tip resumes in the session where the reader pressed Send. After a new
  sign-in, or if an older entry has no session recorded, it waits in Balance
  for the reader to press Send again.
- `send-queue.ts`, `tip-machine.ts`, `tip.ts`, `live/signer.ts`: sending.
- `views.ts`: server answers to the view types above.
- `copy.ts`: the provisional screens' words.
