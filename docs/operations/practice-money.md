# Practice money: caps, alerts and the treasury key

Testnet practice money (`convex/practice.ts`, `convex/practiceStore.ts`)
comes from the practice treasury through the Tab's grant entry points. A
granted key spends gift only, so a grant never reaches a reader's own money.
What a grant puts at stake is the treasury's money. These settings bound it.

## Caps and budgets

Every value is a positive integer, written in digits only. The reservation
(`practiceStore.reserve`) checks the reader caps and shared budgets in
the transaction that records the grant, before the treasury signs. First
gifts also share a limit on the connection they come from. The floor and
ceiling are readiness checks.

| Setting                             | Default                 | First contact (one synthetic reader)                        | What it bounds                               |
| ----------------------------------- | ----------------------- | ----------------------------------------------------------- | -------------------------------------------- |
| `PRACTICE_GIFT_CENTS`               | 500                     | `ceil(125 × price)`: at least 1 XLM                         | each gift                                    |
| `PRACTICE_KEY_DAYS`                 | 7 (at most 7)           | 2: no tip in a key's last day                               | a granted key's life                         |
| `PRACTICE_READER_DAILY_STROOPS`     | 1000000000 (100 XLM)    | one gift at a 25% lower price (g)                           | one reader, per UTC day                      |
| `PRACTICE_READER_TOTAL_STROOPS`     | 3000000000 (300 XLM)    | g                                                           | one reader, in all (by user and by address)  |
| `PRACTICE_DAILY_BUDGET_STROOPS`     | 5000000000 (500 XLM)    | g                                                           | everyone, per UTC day                        |
| `PRACTICE_TOTAL_BUDGET_STROOPS`     | 20000000000 (2,000 XLM) | g                                                           | everyone, in all                             |
| `PRACTICE_DAILY_FEE_BUDGET_STROOPS` | 750005000 (75 XLM)      | 45000300: three grants                                      | grant fees, everyone, per UTC day            |
| `PRACTICE_MIN_TREASURY_STROOPS`     | 100000000 (10 XLM)      | 100000000                                                   | the floor: below it plus one gift, not ready |
| `PRACTICE_MAX_TREASURY_STROOPS`     | 5000000000 (500 XLM)    | the funding (floor + 2g + 1 XLM), rounded up to a whole XLM | the ceiling: above it, a warning and a sweep |

The settings must hold together: the ceiling above the floor, a reader's
daily cap at most the reader's total, the daily budget at most the total
budget. Otherwise every grant answers `PRACTICE_CONFIG_INVALID`.

A reader past the cap in all gets `PRACTICE_CAP_REACHED`. A later gift past
the reader's daily cap gets `PRACTICE_TODAY_USED`. A budget that is used up
gives `PRACTICE_BUSY`.

### Practice money again

A reader whose practice money is below one whole gift can ask again on the
same UTC day, until the reader's daily cap. On the phone that holds the newest
live granted key no approval is needed: the gift raises that key. On any other
phone the gift comes with a new key.

- **The offer.** `balance.session` gives `practice.refillKeyId` and
  `refillFor` only when a press would be given now. It makes the checks the
  reservation makes: the share below, the budgets, the reader's caps, the
  fees, a current price, no open alert, a passing readiness check, and the
  Tab's own grant limits as that check read them. A setting or a limit too
  small for one more gift therefore means no offer, never a button that can
  only be refused, and the offer comes back by itself within one readiness
  check (10 minutes) once the limit is raised. Only the phone that holds that
  key can spend the gift. There is no offer while a new or renewed key is
  being registered: the Tab caps that key at the gift it finds, so a gift
  landing after it on the older key could not be spent. The page sends
  `refillFor` back with the press (`practice.grantDaily`), and sends the same
  value on a retry.
- **On a phone without that key.** After a sign-out, after 7 days away, on a
  new phone, or where the key is at the Tab's `key_cap`, the page uses
  `practice.refillNew`. It holds its own `refillFor`, and the press sends it
  with a new device key. The checks are the same, and the new key can spend
  all the practice money the reader has. The Tab caps that key at the whole
  gift, so `key_cap` must hold what is left and the new gift. The server does
  not know which phone asks, so both offers can be there. The new key needs a
  passkey sign-in of the last ten minutes
  ([below](#a-new-device-key-the-passkeys-session)): `signedInUntil` is the
  end of that time for this session, or null. After it the answer is
  `SIGN_IN_AGAIN`, with nothing counted. An account with another way to sign
  in gets no `refillNew`.
- **A lost answer.** The page asks again with the same device key and the
  same `refillFor`, on any day, and gets the first answer. A key that already
  has practice money gets `PRACTICE_KEY_USED` with any later offer. An ask
  that failed can go again with the same key and the offer the balance then
  shows.
- **One press, one gift.** `refillFor` names the account, the reader's last
  grant, the key and the gift's size. The reservation compares it in the
  same write that reserves the gift. A press whose reply was lost, a second
  tab and a second phone cannot give a second gift, even after the reader
  has spent the first one: the answer is `PRACTICE_REFILL_CHANGED`, and the
  balance shows the current offer.
- **A whole gift is already there.** The answer is ready, and nothing is
  given.
- **A money grant is still open.** The answer is `PRACTICE_INDEX_WAITING`
  until its cents are counted.
- **The share.** Later gifts of all readers together take at most one
  quarter of `PRACTICE_DAILY_BUDGET_STROOPS` per UTC day, rounded down: 125
  XLM with the default. The rest stays for first gifts. When a quarter is
  smaller than one top-up, no later gift that sends tokens is offered. A day
  with more than 1,000 grant records (`REFILL_DAY_ROWS`) gives no later gift.
- **Is there room?** `npx convex run practiceStore:refillRoom` (an internal
  read) answers yes or no, never a value: whether a quarter of the day, one
  reader's day, one reader's amount in all, and the Tab's limits for one key
  and one reader each hold what one more gift needs at the current price.
  Null means practice money is off or there is no current price.
- **A call without `refillFor`** (an older page) keeps the earlier limit: one
  gift per UTC day.

The fee budget counts every grant that signs, key grants too, at the most
its envelope may cost: the grant fee cap plus the inclusion fee, 15,000,100
stroops. The default fits 50 first grants a day. A deployment that sets
`PRACTICE_DAILY_FEE_BUDGET_STROOPS` keeps its own value: raise it with the
cap. A cap is a ceiling, not the price paid: on 15 December 2026 a first grant
simulated at about 0.53 XLM. A grant closed before it was signed gives its fee back,
and so does one the node did not queue (`txBadSeq` or `TRY_AGAIN_LATER`). Asking
again makes a new grant with its own fee. First
grants may use the whole fee budget. Later grants (a daily gift, a new or
renewed key) may together commit at most half of it, so an account renewing
keys, or a few opened accounts, cannot leave the day's newcomers without a
first grant. The signed-out offer checks the same rule (`feeBudgetAllows`
in `convex/lib/practiceConfig.ts`). One reader's later grants may commit a
fee at most 3 times a UTC day (`LATER_FEES_PER_DAY`); the fourth answers
`PRACTICE_TODAY_USED`.

The Tab also limits grants made through it, per reader, per key and per UTC
day (below). A granted key lives at most 7 days. How many keys a reader gets,
and re-keying a gift with no money, are limited by the server only.

### First gifts on a shared connection

Each IPv4 address or IPv6 /64 can reserve up to one quarter of
`PRACTICE_DAILY_BUDGET_STROOPS` each UTC day, rounded down. With the
default budget that is 125 XLM. The first gift on an unused connection
can exceed that share if all the other budgets allow it. Count the actual
principal reserved in stroops. Daily renewals, additional keys and tips
from an existing balance use none of this allowance.

The site sends the signed-in request through `POST /api/practice/first`.
New hosted reservations require the site's trusted caller header and the
existing passkey gate secret on both services. The production check reads
`GET /api/practice/first` on the new build. A bare `true` verifies agreement
without reading either secret or requesting a gift.
The proof is specific to first gifts and the current UTC day. The two
temporary tables retain a daily group identifier and the grant's link to
its counter, without the raw address. The passkey limits job prunes past
days after a 20-minute grace period for a late hold and its retry. A page
opened before the account rule ([below](#each-ask-names-its-account)) must be
loaded again before it can ask.

An identical retry gets the existing outcome before the limit is checked.
An unsigned failure or a transfer the node did not queue frees its share
once. A new ask that straddles UTC midnight waits for a fresh proof.
A page retry with a matching live hold keeps the original connection,
principal day and fee day, even across midnight. This also applies while
the hold awaits a signature. A scheduled retry requires the original live
signed hold. The request ID binds a late hold to the same press if the
gift failed before the hold arrived. Once the hold ends, or if another
press owns the live hold, the page needs a fresh connection proof. A lost
reply leaves the reservation counted until its outcome is known.

The public offer checks shared readiness and cannot predict whether this
connection has room. A refusal (`PRACTICE_CONNECTION_LIMIT`) says that the
reader can tip over another connection, and offers **Keep reading**. It shows
the next UTC midnight in local time only for a current-day limit. A hold still
using yesterday's counter has no future reset to show. A reset does not
guarantee a gift. Never ask a reader to repeat an uncertain payment.

### An account whose first gift never came

`balance.session` gives `practice.first` (the id of the account's own passkey)
to a reader who may start their first tip again:

- their account belongs to a passkey and never had a balance. It is open, or it
  did not open and no automatic retry is to come. One that has not started 20
  minutes after the failure before it is lost, and not to come, unless it waits
  in the sponsor's line (`passkeyAccountStore.retryToCome`);
- no gift ever reached it, and none is on its way;
- a first gift would be given now (`practiceOffer.firstTipAgain`).

The article bar then offers **Tip $1** again. That press asks for the gift, so
it counts against the connection and the day like any other, and then sends its
own tip. A sign-in older than ten minutes asks for the passkey once. The word
goes when a gift is asked for. If that gift can no longer land, the reconciler
closes it and the word comes back.

With an account that did not open, `accountAddress` is null in the same answer.
The press then asks for the deploy first (`passkeyAccountStore.retryMyAccount`,
at most five times an hour for one reader) and for the gift after it. The gift
waits for that deploy, whatever stopped the one before.

## A grant before the passkey account is deployed

A first grant can be reserved while the reader's passkey account is still
being deployed. `practice.sendWhenDeployed` sends it beside that deploy, so
that one ledger close can confirm both:

1. The first check runs at once. It makes every check below and simulates the
   grant, then waits up to 6 seconds (`PRACTICE_DEPLOY_SEND_WAIT_MS`, 0 to 15000) until the sponsor has signed the deploy of that address.
2. It checks again what can change during the wait: the reservation, the
   account's address and stage, open alerts, and the session that consented.
3. It reads the treasury's sequence number again, because another grant can
   land during the wait, then signs and sends the grant. With no signed deploy within the wait it
   signs nothing, and the reservation stays open.

Later checks come every 2 seconds (5 of them), then every 15 seconds: 41
checks, 541 seconds in all, inside the reconciler's 10 minutes for a grant
never signed.

The treasury sends one gift at a time
([Several accounts opened at once](chain-runbook.md#several-accounts-opened-at-once)).
A gift asks for its turn once its account's deploy is signed, so a gift that
waits for its account holds up no other. While another gift has the turn, it
signs nothing and its reservation stays open; its turn then starts
`sendWhenDeployed` with `attempt` 0. An account that itself waited to be opened
starts its gift the same way.

Why a grant may go before the deploy is recorded:

- The account's address is known before the deploy. The Tab credits an
  address, and needs no contract at it.
- Only the granted device key can spend the gift, and a withdrawal pays out
  at most the balance without the gift.
- No tip is accepted until the deploy is recorded. Until then the address is
  not the reader's verified address.
- A deploy that fails after the grant was sent leaves the gift at that
  address. The retry deploys the same address, and the reader then has that
  gift. There is never a second one. Until the retry, the reader gets
  `PRACTICE_ACCOUNT_FAILED` or `PRACTICE_ACCOUNT_FEE`, not "ready".

The index can see the grant before the deploy is recorded. It then finds the
reader by the grant's own row: the same transaction hash, the same address,
and a passkey account of that reader at that address.

Two answers, two meanings:

- `PRACTICE_PENDING`: the grant is reserved and the server sends it by
  itself, or it is sent and the deploy is not recorded yet. The same device
  asking again gets the same answer until the account is open or the grant is
  closed.
  A first gift that the node did not queue gets this answer too. That grant is
  closed with nothing sent, and the page's next ask makes a new one.
- `PRACTICE_ACCOUNT_WAITING` ("Your account is still being set up."):
  nothing is held. Ask again once the account is deployed.

- Only for an account whose deploy is `pending` or `deploying` and that was
  written at most 10 minutes ago (`UNDEPLOYED_ACCOUNT_MS`). An older one has
  stalled: `PRACTICE_ACCOUNT_WAITING`.
- At most 3 such grants are pending at once (`UNDEPLOYED_RESERVATIONS`).
  Past that, `PRACTICE_ACCOUNT_WAITING`. With the default daily
  budget (about 12 gifts), at least 9 stay for readers whose account is
  deployed.
- A deploy that failed with no automatic retry left gets
  `PRACTICE_ACCOUNT_FAILED` ("Your account did not open. Try again."). A
  waiting send whose deploy fails that way closes at the next check with the
  same code and gives its amount back.
- A deploy refused because its fee is over the sponsor's cap
  (`SPONSOR_FEE_OVER_CAP`) gets `PRACTICE_ACCOUNT_FEE` at once, though a retry
  is to come: the retries meet the same fee. A waiting send closes with the
  same code and gives its amount back. The sheet names the fee as the reason
  and offers one Try again, which asks for the deploy once more.
- Any other failed deploy with an automatic retry still to come (`retryToCome`; the
  retries come after 5 s, 30 s, 2 min and 10 min) is not the end: a new
  request gets `PRACTICE_ACCOUNT_WAITING` and holds nothing, and a waiting
  send keeps waiting. The retries can take longer than the send's 9 minutes:
  then the send closes as `PRACTICE_DEPLOY_WAIT` and gives its amount back,
  and the caller sees no change (the sheet follows the account's stage).
  Once the retry opens the account, a new request is sent at once (a
  deployed account has no age limit), if its session still passes the
  passkey's session rule below; otherwise it gets `SIGN_IN_AGAIN`.
- At the send, the server checks again what may have changed while it
  waited: practice money switched off, the Tab's old setting, a shared
  treasury key, open alerts (read directly, not from the readiness row), the
  treasury's floor, the account's address, and the session that consented
  to the new key: if the reader signed out meanwhile, or stopped tips from
  that device (below), the reservation closes with `SIGN_IN_AGAIN`, its
  amount goes back, and nothing is sent.

## Each ask names its account

One browser can hold two sign-ins at almost the same moment: a passkey's
answer in one tab, and another account's in a second one. So the session that
carries a request does not prove who pressed. Each call that starts something
for the reader who pressed therefore names that reader, as `forAccount` (a
user id):

- `practice.grantFirst`, `practice.grantDaily` and `practice.grantKey`;
- `practiceStore.renewalChallenge`, the one-time value of a key's renewal;
- `firstTips.hold` and `savedTips.save`;
- `POST /api/practice/first` and `POST /api/practice/save`, which pass it on.

The server compares it with the caller before it counts, writes, schedules or
sends anything. Another account's name, an empty one, or none at all is
refused with `WRONG_ACCOUNT`, and neither account gets anything. (With no name,
`practice.grantKey` answers `PRACTICE_PAUSED`: a page from before the rule has a
sentence for that code at this press, and none for the other.) The page takes
the name from the passkey's own answer or from the account it was loaded for,
never from what another tab stored since.

`forAccount` is optional in the argument check, so a page opened before this
rule reaches the refusal. It says that nothing was sent and does not ask again
by itself; the reader loads the page again. Between the backend's release and
the site's, no page can start a first tip, for the same reason. A site from
before the rule answers 400 to a page that names its account: **take the site
and the backend back together.**

What belongs to something already accepted needs no name, since its owner is
on the row: a gift under way, a tip already saved or signed, a receipt and its
settlement.

## A new device key: the passkey's session

A grant that registers a new device key lets that key spend the gift
without the reader's own signature. That is the first grant
(`practice.grantFirst`), a gift that comes with a new key
(`practice.grantDaily` with `refillNew`, or from an older page with no live
key), and a new key for the unspent gift
(`practice.grantKey`) that is not a proven renewal. The server takes such a
key only from a session the reader's passkey has just made:

- the passkey controls the reader's account on this network, and the
  account signs in with that passkey only: no password or other sign-in
  method (otherwise `PRACTICE_NOT_PASSKEY`). The first-tip sheet makes only
  passkey-only accounts;
- registration or sign-in bound this exact session to the account's
  current signer and generation. The session still exists, has the same
  expiry and has not expired. The binding records the passkey's latest use.
  A nearby timestamp alone never establishes consent;
- session creation and verification are at most two minutes apart in
  either clock order;
- the session is at most 10 minutes old;
- the reader has not stopped tips from other devices since that passkey use
  (`keyUsesFrom`, below).

Anything else gets `SIGN_IN_AGAIN`, with nothing reserved or counted. A
passkey sign-in makes a new session that passes. Sessions from before
the change stay signed in. They have no binding and need confirmation for
a new key or first-tip hold. A refused first ask does not use up the first
ask. Existing reservations and holds can finish. Two consequences:

- The rule is checked when the grant is reserved, which can be before the
  account's deploy (above). A request answered `PRACTICE_ACCOUNT_WAITING`,
  or a reservation closed before its deploy, is asked again later; if that
  is more than 10 minutes after the passkey step, it gets `SIGN_IN_AGAIN`: a
  second passkey prompt.
- A synced passkey used on a second device moves its last use, so the first
  device's session no longer passes. It signs in with the passkey again.

The grant row keeps the passkey's credential id (`credentialId`) and the
session (`sessionId`) next to the user, the device key, the amount (the key's cap), the key's end
(`validUntil`) and the request time (`createdAt`).

A gift that raises a live granted key registers no key, and a proven renewal
carries the old key's own signature, so neither needs this session.

"Stop tips from other devices" (`tabs.prepareRevokeKey` with `otherDevice`)
turns the other devices' keys off, and a key that is off never renews. It
also ends the passkey uses before it, so a phone that signed in minutes
earlier gets no new key until someone uses the passkey on it again:

- The server writes one time on the reader's passkey row, `keyUsesFrom`. A
  passkey use before it gives no right to a new key or a first-tip hold. The
  time only moves forward.
- The browser that asked keeps its own sign-in when that is the newest
  passkey use, for the rest of its 10 minutes. A browser signed in earlier
  confirms with the passkey at its next new key, as before the stop.
- A key asked for by an ended sign-in and not signed yet is refused at the
  send. A signed one stays as it is.
- Live keys of the browser that asked are not touched: they tip, take the
  next gift and renew as before.
- The page also stops keys by itself: this browser's own keys at a sign-out,
  and its older keys after a renewal. Those calls do not carry `otherDevice`
  and end no sign-in.

A row without `keyUsesFrom` had no such stop, and every rule above it works
as if the field did not exist. Code from before the field ignores it, but its
schema refuses a row that has it: a rollback of the backend keeps the field in
the schema. That code also refuses the argument `otherDevice`, so roll the
site back with it. After such a rollback a stop turns the keys off and ends no
sign-in, as before.

A proven renewal is silent only for 30 days after the reader's last
passkey use (`RENEWAL_PASSKEY_DAYS` in `convex/lib/practiceKeyDays.ts`). The
server reads `lastUsedAt` of the passkeys that control the reader's account,
and the newest use of any of them counts. That date is set when the passkey
is registered and moved by each sign-in with it (`passkeys.recordSignIn`); a
renewal does not move it. Past 30 days the old key's signature alone renews
nothing: the reader confirms with the passkey once, as on a new phone, and
that sign-in starts the next 30 days.

The limits in force can be read with no row read; the only setting it
resolves is `PRACTICE_KEY_DAYS`: `npx convex run practiceStore:limits` (an
internal query) answers the key
life cap and the key life in force, the 30 days above, the new keys per day,
the later grants per day, and the checks for the deploy above
(`deployWaitShortStepMs`, `deployWaitShortChecks`, `deployWaitChecks`), as
numbers.

A renewal only: `practice.grantKey` takes an optional `renewOnly`. With it,
a request that is not a proven renewal of a renewable key is refused with
`PRACTICE_NOT_RENEWABLE` ("This practice key was not renewed. Nothing
changed."), and is never taken as a new key for a new phone. That covers no
proof, a key already replaced, a key not due within a day, a key that ended
more than `PRACTICE_KEY_DAYS` ago, no passkey use within the 30 days above,
and an unknown ledger clock. The refusal
comes before the daily key limit, the passkey session rule, the fee and the
rate windows, so it uses none of them. The quiet renewal at app open sends
`renewOnly`; a press does not, and keeps the new-phone path. Without
`renewOnly` the server behaves as before.

## The first grant and the Tab's settlement

The first grant is also refused (`PRACTICE_PAUSED`) while the Tab's
settlement is off (`SETTLEMENT_ENABLED` is not `true`, the readiness cause
`settlement_off`). Later gifts and new keys for an unspent gift do not check
the settlement.

## The signed-out offer

`practiceOffer.offer` is a public query for the first-tip sheet, before any
account exists. It is global: nothing per user, no secret and no figure
about the treasury. It answers `{ mode: 'grant', giftCents }` only when a
first grant would pass the checks that do not depend on the reader:

- practice money is on and its settings hold (testnet only);
  `SPONSOR_ENABLED` and `SETTLEMENT_ENABLED` are `true`,
  passkey registration is open (`passkeys.isRegistrationOpen`), and
  `TAB_PRE_GRANT_WASM` is not set;
- the sponsor's and the practice treasury's readiness rows are both ready
  (what `sponsorStore.passkeyTipAvailable` requires), neither has a warning
  that stops a first tip (below), and the gift is not below the Tab's minimum
  deposit;
- no practice alert is open;
- there is a current price, and room for one gift in today's budget, the
  total budget and one reader's daily cap;
- signed in, the reader has not had a first grant (one that did not fail).

With saved first tips on, it can also answer `save`
([below](#a-first-tip-saved-for-later)). Otherwise it answers
`{ mode: 'none', giftCents: null }`. The
[hourly production check](../DEPLOYMENT.md#hourly-production-check) fails
while the site's offer answers `none` or `save`. Of the Tab's
readiness, the offer and the first grant read only `settlement_off`, from
the setting on every call. The Tab's other readiness causes (its cached
state, the settler, the acceptor) are checked by the tip itself.

### The fee caps in readiness

Each readiness check simulates, and never sends, what a newcomer's first tip
needs: the sponsor's check a new account's deploy, the treasury's check a
first `grant_session`. Four warnings stop the offer and
`passkeyTipAvailable`:

- `deploy_fee_over_cap`, `grant_fee_over_cap`: the simulated fee is over
  `DEPLOY_RESOURCE_FEE_CAP` or `GRANT_FEE_CAP`, also when it is more than any
  transaction can carry (429.5 XLM);
- `deploy_not_simulated`, `grant_not_simulated`: the network refused the call
  or did not answer.

They are warnings, not failures: calls and key renewals for readers who have
an account go on. The checks run every 10 minutes, so a fee that crosses its
cap between two checks is seen at the next one. Nearly all of these fees is
rent, which the network prices by the size of its live contract state: when a
fee nears its cap, the cap is raised in code and deployed.

### When the offer says `grant` and the first grant still refuses

The offer reads the stored state that does not depend on the reader. It can
still say `grant` when the grant then refuses. The sheet's words for each:

| Case                                                                                                                    | Why the offer cannot see it                                                                            | What the grant answers                                                       |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| The practice readiness row was computed for older settings or another treasury key                                      | The offer reads `ready` only; the grant also compares the row's fingerprint and age, then checks again | `PRACTICE_NOT_READY` if the new check fails                                  |
| The treasury falls below its floor between checks                                                                       | The balance is read at send time only                                                                  | `PRACTICE_EMPTY`, said as "not available right now"                          |
| The account is not made or not deployed: the per-caller sign-up limits (`passkeys`), or the sponsor's budget            | The offer is global and reads none of the sponsor's or the caller's counts                             | Sign-up refuses, or the deploy does not complete and the grant is never sent |
| Two newcomers race for the last gift or grant fee of the day                                                            | The offer reads the budget; the reservation takes it                                                   | `PRACTICE_BUSY` for the second                                               |
| The Tab's own daily grant cap is used up                                                                                | The offer does not read the contract                                                                   | `PRACTICE_BUSY` (the Tab's refusal 54)                                       |
| The passkey account's deploy takes more than 10 minutes                                                                 | The session window starts at the passkey step                                                          | `SIGN_IN_AGAIN`: a second passkey prompt                                     |
| A time-based condition changes while nothing is written: the price becomes stale, or a sent grant passes the index wait | A query is rerun when its data or settings change, not by the clock, so a cached `grant` can stay      | `PRACTICE_PRICE_UNAVAILABLE` or `PRACTICE_NOT_READY`                         |

## A first tip saved for later

While the fee for a new account or a first gift is over its cap, no first tip
can be sent. With `FIRST_TIP_SAVED_ENABLED=true` (off by default) a newcomer
can save one instead (`convex/savedTips.ts`). They make a passkey and sign one
tip of up to $1. Quilltip keeps the signed tip for at most 7 days. When the fee is
within its cap again, Quilltip makes the account, gives the first gift and
accepts the tip. A saved tip is not a tip: it is in no count, no total and no
writer's screen before it is accepted.

**When it is offered.** `practiceOffer.offer` answers
`{ mode: 'save', giftCents, maxCents, days }`. It begins at the first readiness
check, or the first real deploy or gift, that finds a fee over its cap. It ends
after two checks in a row, at least 5 minutes apart, with both fees at 80
percent of the cap or less (`convex/lib/feeWait.ts`). It needs everything else
a first gift needs, a gift that covers the tip, and room in the queue. A press
made while it was offered is still saved for 10 minutes after it ended. A
first gift refused for its fee says `savesTips: true` with its code
(`SPONSOR_FEE_OVER_CAP` or `PRACTICE_ACCOUNT_FEE`) while this setting is on;
the page then reads the offer once more. With the setting off the refusal has
no such field, and the page reads nothing more.

**How it is sent.** Every 5 minutes `savedTips.pass` looks at every waiting tip
and starts at most one run; the end of a run starts the next. A run
(`practice.sendSaved`) prices the account and the gift again and signs nothing
over a cap. It then makes the account, gives the gift, and accepts the tip with
the stored signature, exactly for the amount that was signed. One device key,
one receipt and one request id make a second tip impossible.

**What each step checks again**, before the account, before the gift and at the
acceptance (`convex/lib/chain/savedChecks.ts`): the browser session that signed
is still signed in, the passkey is still the account's one sign-in, and quick
tips were not turned off since. This stands in for the 10 minutes a passkey
use allows otherwise.

**What ends it unsent.** Its signature is deleted in the same write, and the
reader is told the reason once:

| Reason           | When                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------- |
| `expired`        | 7 days are over                                                                        |
| `signed-out`     | The session that signed it is gone: a sign-out, another sign-in there, or its own end  |
| `dropped`        | The reader dropped it, or signed another one before this one was signed                |
| `stopped`        | Quick tips were turned off on this device or from another one                          |
| `account`        | A wallet was linked, the passkey or the sign-in changed, or another first tip was made |
| `article-gone`   | The article was taken down                                                             |
| `text-changed`   | The article's title or text changed                                                    |
| `payout-changed` | The writer's payout address or split changed                                           |
| `price`          | A gift at today's price no longer covers the signed amount                             |
| `reset`          | The network, the epoch or the Tab changed                                              |
| `other`          | The switch was turned off, or the tip was refused for another lasting reason           |

A passkey used again in the same browser, while still signed in, moves the tip
to the new session. A sign-in on another device takes nothing away.

**A sign-out the server never heard of** (no connection). The session lives on
at the server, so the tip would still be sent. For this the browser keeps a
note of each saved tip (`shell/signOut/savedTipNote.ts`, `localStorage` key
`quilltip:saved-tip:<id>`): its random id, when it ends, and whether this
browser has signed out since. After a sign-out it asks
`savedTips.signedOut({ requestId })` on each page, when the connection is back
and every minute while a page is open, until it has an answer. The function
takes no sign-in: the id, a random UUID, is what it goes by, and anything else
gets `none` before the database is read. It works with the setting off too. It
answers `ended` (nothing of the tip can be sent any more), `sent`, or `none`
(no such tip, or one past its 7 days), ends only a tip that waits, and records
the end as `signed-out`. The practice money can still arrive after `ended` if
a run had already asked the network for it, as after any other end; the tip
cannot. Whoever knows the id can end the tip, so it is written nowhere else:
in no address, log line, error, analytics event or support note.

**After an end.** A reader whose saved tip was not sent, and who never had
practice money or a tip, is offered the first tip again on every page, for as
long as the offer is `grant` or `save` (`savedTips.mine` answers `again`). If
the account's own deploy was refused for its fee, the page asks for the deploy
again (`passkeyAccountStore.retryMyAccount`) before it asks for the gift.

**If the price of XLM falls.** A gift is worth the same in dollars, so it takes
more XLM. A gift that is larger than one reader's daily limit is not started:
the tip waits, and ends after its 7 days if the limit still does not fit.

**What it may use.** No budget and no cap is raised
(`convex/lib/savedShare.ts`):

- a day: at most half of the day's practice money and half of its fees, and at
  least one gift. While tips wait, what they can still use of that half is kept
  for them, and every other grant has the rest;
- the queue: at most two such days, at most half of the gifts the treasury can
  pay above its floor, and at most half of the new accounts the sponsor can pay
  above its own, each as its last readiness check read it. With one of the two
  not read, nothing new is saved. A tip that waits already stays;
- a connection: a quarter of the queue a day, counted at the save. The tip
  itself keeps nothing of the connection;
- a reader: one waiting tip, and 5 saves a day.

**Turning it off** ends every waiting tip unsent at the next run of the queue.
A gift that was already sent stays with its reader.

## Practice money in cents

A reader's practice money is counted in US cents (`practiceCents`): cents
from confirmed grants, less the cents of granted-key tips accepted, settled,
or the paid part of one not paid. The balance shows that figure exactly.
The tokens behind it carry a margin for price moves:

- The first grant sends the gift's cents plus `PRACTICE_PRICE_MARGIN_PCT`
  (default 20, a whole number from 0 to 100) at that moment's price.
- A later gift sets the gift's tokens to all the cents left plus the
  margin at that moment's price, reusing the tokens already there. It sends
  the difference, or nothing when the tokens already cover it or the
  difference is below `PRACTICE_MIN_GRANT_STROOPS` (default 10000000, the
  Tab's `min_deposit`). A gift that sends nothing adds its cents in the
  write that reserves it, and has nothing to index (no never-indexed alert).
- Readiness fails (`min_grant_below_min_deposit`) when
  `PRACTICE_MIN_GRANT_STROOPS` is below the Tab's `min_deposit`, since the
  Tab would refuse a top-up between the two.
- A granted tip must fit both the cents left and the gift's tokens. A tip
  within the cents whose tokens no longer fit (the price fell past the
  margin) is refused with `TAB_GIFT_TOPPING_UP` until the next grant.
- The budgets and caps above count the stroops actually sent, and the
  readiness checks and the signed-out offer size a first grant as the gift
  plus the margin.
- A money grant waits while one of the reader's money grants is not yet
  seen by the index (pending, or sent and not indexed): the gift's mirror
  does not show those tokens yet, so a top-up would send them again. The
  answer is `PRACTICE_INDEX_WAITING` ("Waiting for Stellar testnet to
  confirm your last practice money."): nothing is held, so ask again once
  the last grant is seen. It is never `PRACTICE_PENDING`, which means a
  reservation the server sends. A later gift can meet this, and so can a
  new or renewed key while a later gift is on its way (its cap would miss
  that gift; the page asks again by itself). A first grant cannot: a first
  grant has no grant before it.
- A sent grant never indexed whose alert an operator acknowledged no longer
  makes the reader wait. It is counted as landed, the safe side for the
  treasury: its amount is added to the gift's tokens when the next top-up
  is sized, so the top-up does not send those tokens again.
- A grant that was closed as failed and then found to have landed (its
  event seen) closes as sent and counts its cents, on both paths: the
  reconciler's `fail` and the indexer's match.
- Precision. Spent cents sit on a 1/10,000-cent grid computed in floating
  point (`roundCents`). `tokensFor` rounds the price to millionths of a dollar: at most half a millionth, so about 4 parts per million of the tokens at a price near 0.13 USD (more at a lower price), well inside the margin.

## The gift and the Tab's minimum deposit

The Tab refuses a gift below its `min_deposit` (1 XLM on testnet). Readiness
reads `config()` and fails (`gift_below_min_deposit`) when the first
grant's tokens (`PRACTICE_GIFT_CENTS` plus the margin) at the cached price
are below it, and warns
(`gift_near_min_deposit`) when it is less than 25% above it, since a rise in
the price makes the gift smaller in XLM. An unreadable `config` fails
readiness (`config_unreadable`). For a first contact, set
`PRACTICE_GIFT_CENTS` to `ceil(125 × price)`: at least 1 XLM even after a 25%
rise.

## The Tab's grant limits

The Tab's admin sets `daily_cap`, `reader_cap` and `key_cap` on chain
(`set_grant_limits`); with none set, the Tab refuses every grant. Readiness
reads them (`grant_limits()`) and fails when none are set
(`grant_limits_unset`), when any is below the gift at the cached price
(`grant_limits_below_gift`), or when they cannot be read
(`grant_limits_unreadable`). So readiness fails until the Tab with grant
limits is deployed and its admin has set them: the Tab from before the grant
work has no `grant_limits()`. Set the server's caps at or below the
contract's. `reader_cap` counts everything a reader ever received, and
`key_cap` everything one key was ever given, so both must hold the first gift
and each later one: with room for one gift only, no later gift is offered. A
grant the Tab refuses with its codes 53 to 57 answers with the
server's own refusal (`PRACTICE_NOT_READY`, `PRACTICE_BUSY` or
`PRACTICE_CAP_REACHED`). A raise refused at the Tab's key cap closes with
`PRACTICE_KEY_CAP`, and the next gift that day comes with a new key. A 56 on
anything but a raise can only be a first grant above the Tab's `key_cap`, a
settings mismatch: it answers `PRACTICE_NOT_READY`. Every refusal by the Tab
logs `PRACTICE_TAB_REFUSED` with the contract's code number and name: after
the server's own caps passed, it means the server's settings are above the
contract's.

A grant whose event the indexer saw is never closed as failed: when a later
answer would fail it (not landed, or past the node's history), it closes as
sent, keeps its amount, and logs `PRACTICE_FAIL_REFUSED_INDEXED` (no alert).
Its key's id comes from the event (`SessionGranted`), so that key can still
be renewed.

The contract's limits bound grants made through the Tab: at most `daily_cap`
a UTC day (twice that across 00:00 UTC, and no total over days),
`reader_cap` per reader and `key_cap` per key. They do not bound a stolen
treasury key.

## The treasury's balance is the bound

The server's caps bind the server's own code, and the Tab's limits bind
grants made through the Tab. A stolen treasury key goes through neither: the
grant takes money from the treasury's own account, and the same key can pay
that balance out directly. The treasury's balance is the bound on a stolen
key. So fund the
treasury in small top-ups and keep it under `PRACTICE_MAX_TREASURY_STROOPS`.
Anyone can pay XLM into the treasury, so a balance above the ceiling does
not stop grants: readiness warns (`above_ceiling`) and the log has
`PRACTICE_TREASURY_ABOVE_CEILING`. The operator then sends the excess back
to the funding account. The ceiling is the operator's rule; it binds only
our own server.

## The treasury key is its own

Readiness fails (`key_shared`), and every grant is refused before anything
is reserved, when the treasury's key is also the key of
`TAB_SETTLER_SECRET`, `TAB_ACCEPTOR_SECRET`, `SPONSOR_SECRET` or
`SPONSOR_PUBLIC_KEY`. Only public keys are compared.

To make the treasury key, on the operator's own machine:

1. Make a new key that is used for nothing else
   (`stellar keys generate practice-treasury --network testnet`), and fund it
   with no more than the ceiling.
2. Set `PRACTICE_TREASURY_PUBLIC_KEY` to its public address, and
   `PRACTICE_TREASURY_SECRET` to its secret in the Convex dashboard only.
3. Have the Tab's admin grant it the `grantor` role.
4. Run `practice:checkReadiness`: it must answer ready with no failed cause.

## Alerts

The indexer matches every `SessionGranted` and `GiftGranted` with the grant
record of the same transaction.

- **A grant on chain with no matching record** (no record with its
  transaction, one with another reader, event or amount, or a grant on
  another balance contract than `TAB_CONTRACT_ID`): the log has
  `CHAIN_PRACTICE_GRANT_UNEXPLAINED` with the event id, the transaction hash
  and the balance contract that emitted the event (`contractId`), and the
  event is stored in `practiceUnexplained`. Each record names the
  event it publishes: `GiftGranted` when it raises a live granted key,
  otherwise `SessionGranted` (a first grant, a renewal or a new phone, and a
  daily gift that comes with a new key).
- **A grant that landed after its record was closed as failed** (reason
  `failed_landed`): the record becomes `sent` again, its amount counts again,
  and the alert is raised.
- **A sent record whose event was not seen** after 30 minutes
  (`INDEX_WAIT_MS`): each `practice:reconcile` run logs
  `PRACTICE_GRANT_NOT_INDEXED` with the transaction hashes.

While either is open, readiness fails (`unexplained_grant`,
`grant_not_indexed`) and every grant is refused (`PRACTICE_NOT_READY`).
Treat an unexplained grant as a leaked treasury key until shown otherwise:
unset `PRACTICE_GRANTS_ENABLED`, have the admin revoke the treasury's
`grantor` role, and move the treasury's balance back. After looking into
each one, close it with a note. The call logs
`PRACTICE_ALERT_ACKNOWLEDGED` with the ids, and a grant record keeps the
time and the note (`alertAcknowledgedAt`, `alertNote`):

```bash
bunx convex run practiceStore:acknowledgeAlerts '{"eventIds":["<event id>"],"note":"<what was found>"}'
bunx convex run practiceStore:acknowledgeAlerts '{"txHashes":["<hash>"],"note":"<what was found>"}'
```

A sent grant never indexed whose alert is acknowledged counts as landed when
the reader's next top-up is sized: its amount is added to the gift's tokens,
so the top-up never sends them again.

### A grant stuck pending

A signed grant normally closes within minutes: the reconciler finishes it if
its transaction landed and fails it if it failed or provably did not land.
If the node's history moves past the signing before the reconciler can tell,
the grant stays `pending` and its reader waits (`PRACTICE_INDEX_WAITING`)
with no end.

Do not close it while its transaction could still land. When an explorer
shows that it landed and its event is still in the node's history, the index
will see the event and the normal path closes it: wait for that. When it
landed but the node's history has already moved past its event, the index
can never see it, and this close is the only way out: close it, and say in
the note that it landed. Its tokens then count as landed, as they did, but
its cents stay uncredited: that reader's figure is short by that grant. Close it only when the index's ledger clock is past its signed
time bound (`maxTime`) by more than 10 minutes
(`STUCK_CLOSE_MARGIN_S`). The call checks this itself, with the current
epoch's index cursor (`lastLedgerCloseTime`), never the server's clock: a
ledger that starts before the bound can still include the transaction.

```bash
bunx convex run practiceStore:closeStuckGrant '{"txHash":"<hash>","note":"<what was found>"}'
```

The note says what was found ("no transaction in the explorer by ledger N"),
with no account address, email or other personal data.

A stuck first grant can be closed too. Its reader then counts as not started
(no daily grant) and may try the first grant again, and the Tab decides:

- If the account is already in use, the Tab refuses the retry with
  `GrantAccountInUse` (its code 49) before anything is sent. That alone does
  not prove the first grant landed: the Tab raises it for any balance, key or
  pending withdrawal, such as the reader's own money. So the server then
  reads the Tab's `is_granted_key(reader, 0)` (a simulation; nothing is
  sent):
  - true: the first grant landed. The closed grant is marked
    (`startProvenAt`, logged as `PRACTICE_START_PROVEN`), the reader gets
    `PRACTICE_ALREADY_STARTED`, and from then on counts as started for the
    daily and key grants and in the balance (`practice.started`). Nothing is
    reopened in the budgets.
  - false: the account is in use some other way. Nothing is marked, and the
    reader gets `PRACTICE_ACCOUNT_IN_USE` ("Practice money is not available
    for this account."), a final answer: that reader is out of practice
    money for good on that account. They keep their own money and can still
    tip with it. Only the Tab's own grant registers key 0 as a granted key,
    so a reader cannot make this answer true.
  - no answer (the read fails or the node cannot be reached): nothing is
    marked, and the reader gets `PRACTICE_RETRY_LATER` ("Practice money could
    not be checked right now. Nothing was sent."). No answer is never a
    proof.
- If it did not land and the account is unused, the retry goes through as a
  new first grant. Its reader caps leave the unproven closed grant out, so a
  cap of one gift does not lock the reader out; the day's budget and the
  totals still count it.

The closed grant stays counted as given in the budgets and totals either way,
the safe side: at worst one reader's first grant is counted twice. A closed
first grant reopened as sent by its late event is a start like any other, and
blocks a new first grant. A `GrantAccountInUse` refusal for a reader with no
unproven closed first grant reads nothing and is answered as before.

It is internal: no reader can call it. It refuses a grant whose event was
already seen (the normal path closes that one), a grant with no time bound,
anything that is not pending, a cursor that is missing or not far enough
past the bound, and an empty note. It closes the grant as `failed`
(`PRACTICE_CLOSED_UNKNOWN`, with `closedUnknownAt` and the note), logs
`PRACTICE_GRANT_CLOSED_UNKNOWN` with the hash, and ends the reader's wait.

The grant counts as landed everywhere: nothing goes back to the budgets; it
stays in the reader's caps, the day's budget and the totals; and the next
top-up counts its tokens. Its cents are not credited. If its event never
comes, the reader is one grant short (later tips can be refused as
`TAB_GIFT_TOPPING_UP`) and the treasury is whole. If its event is indexed
later, the indexer reopens it as sent (`failed_landed`), credits only its
cents (its amount was never given back), and raises the alert.

On the live deployment, run `practiceStore:closeStuckGrant` with
`{"txHash":"<hash>","note":"<what was found>"}`, as in
[One write on the live deployment](chain-runbook.md#one-write-on-the-live-deployment).
Before the call, read the current epoch's index cursor and check that its
`lastLedgerCloseTime` is more than 10 minutes past the grant's `maxTime`. A
cursor of another epoch does not count. With no cursor for the current epoch,
or one not far enough past the bound, the call refuses
(`PRACTICE_BAD_STATE`). Check both arguments yourself before the call:

- the hash is 64 lower-case hex characters;
- the note is printable ASCII, 1 to 500 characters, not only spaces, with no
  "@" and no account or key.

After the call, read only these fields of the grant row, by its hash:

- `status` is `failed`, `error` is `PRACTICE_CLOSED_UNKNOWN`,
  `closedUnknownAt` is set, and `alertNote` is the note;
- `txHash` and `amount` are unchanged;
- the practice counts show one `pending` grant fewer and one `failed` more;
- the grant's day (`practiceDays.givenStroops` for its `day`) and
  `practiceTotals` are unchanged, and so are the reader's caps;
- the reader's next grant no longer answers `PRACTICE_INDEX_WAITING`;
- the logs hold one `PRACTICE_GRANT_CLOSED_UNKNOWN` with the hash.

A refusal is written or logged nowhere. It is one of:

- `PRACTICE_INVALID`: the note is empty after trimming;
- `PRACTICE_BAD_STATE`: no grant with that hash, a grant that is not
  pending, one the index has already seen (`indexedAt` set), a `maxTime` of
  0 or none, no cursor for the current epoch, or a cursor not far enough
  past the bound.
