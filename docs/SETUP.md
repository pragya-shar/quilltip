# Local setup

Use Node.js 24 LTS and the Bun version in `package.json`'s `packageManager` field.
`@stellar/stellar-sdk` 17 needs Node.js 22.12 or later; `package.json` `engines`
states this for hosting builds.
Install from `bun.lock`; do not mix package-manager lockfiles. A Convex account
and development deployment are required. Wallet/contract tools are needed only
for payment or contract work.

`bun run check` refuses to start on a Bun older than the pinned version. If your
installed Bun is older, run scripts through `npx bun@<pinned version> run <script>`.

## First checkout

```bash
bun install --frozen-lockfile
cp .env.example .env.local
# Set CONVEX_DEPLOYMENT and NEXT_PUBLIC_CONVEX_URL to a non-production
# deployment (see "Convex deployments"), then:
bun run guard:convex
bunx convex dev --once
bunx convex env set SITE_URL http://localhost:3000
bun run dev
```

Choose the intended **development** deployment during Convex setup. Initial
Convex Auth signing-key setup is covered by the
[auth setup guide](https://labs.convex.dev/auth/setup). Existing deployments may
already have it; keep keys on Convex, never in tracked files.

`bun run dev` first runs `predev` (`scripts/convex-dev.ts`: the Convex guard,
then `convex dev --until-success`), then starts Next.js and Convex together. This can push functions/schema to the configured
backend. For UI-only work against an already configured backend, use
`bun run dev:frontend`; it runs the operational guard before starting Next.js. Start `bun run dev:backend` separately only when needed.

Before reusing `http://localhost:3000`, inspect the listener and its checkout:

```bash
lsof -nP -iTCP:3000 -sTCP:LISTEN
lsof -a -p <listener-pid> -d cwd
```

An HTTP 200 or `EADDRINUSE` does not identify which checkout is serving the app.
Avoid launching a duplicate backend or stopping another chat's server.

## Convex deployments

| Deployment               | Type | Use                                                                                           |
| ------------------------ | ---- | --------------------------------------------------------------------------------------------- |
| `efficient-tern-39`      | dev  | Integration and operational testing on Stellar testnet                                        |
| `tacit-salmon-216`       | dev  | Serves quilltip.me (Stellar testnet, contract set `v3`). Guarded tools refuse it.             |
| `upbeat-mockingbird-579` | —    | Served the site before the v3 cutover. Kept unchanged as the record. Guarded tools refuse it. |

`efficient-tern-39` (`https://efficient-tern-39.convex.cloud`) is the shared
non-production backend for v2 work. It is configured with `STELLAR_NETWORK=TESTNET`,
the payments v2 testnet contracts, `ARWEAVE_ENABLED=false`, and its own Auth signing
keys. To target it, put these lines in `.env.local`:

```bash
CONVEX_DEPLOYMENT=dev:efficient-tern-39
NEXT_PUBLIC_CONVEX_URL=https://efficient-tern-39.convex.cloud
QUILLTIP_NETWORK_GUARD_OPT_IN=testnet
```

`tacit-salmon-216` (`https://tacit-salmon-216.convex.cloud`) serves quilltip.me
with the `v3` contract set (`docs/contracts/v3-testnet-deployment.md`). It is a
live deployment: local builds, servers and tests never target it, and guarded
tools refuse it. Only the [backend release push](DEPLOYMENT.md#convex) reaches
it.

Data on `efficient-tern-39` is disposable test data. Pushing functions to it with
`bun run dev:backend` (add `--once` for a single push) updates the shared
shared backend, so coordinate before pushing schema changes.

## Testnet guard

Tools that submit Stellar transactions or change a Convex deployment must call the
testnet guard before doing any work. Each call states its kind:

- **Operational** runs exercise app or backend flows that record testnet activity.
  Use `assertScriptTestnetOnly(operation)` or `bun run guard:testnet`.
- **Deploy** work pushes functions or schema, imports data, runs migrations, or
  changes deployment env. Use `assertScriptConvexDeployAllowed(operation)` or
  `bun run guard:convex`. `predev` and `dev:backend` run `scripts/convex-dev.ts`,
  which runs this check and then `convex dev`. It refuses flags that can select
  another deployment (`--prod`, `--url`, `--admin-key`, `--deployment`,
  `--deployment-name`, `--env-file`, `--configure`, and others). Run other
  Convex CLI commands only after `bun run guard:convex` passes in the same
  environment.
- Playwright runs must target a local app server. Suites that use a Convex
  backend also run the operational guard; `bun run test:e2e:fixtures` needs no
  backend.
- Convex functions: `assertBackendTestnet()` for network checks, and
  `assertNonProductionBackend(operation)` for maintenance functions (deploy kind).

- Convex functions that support LOCAL mode call `assertBackendNetwork()`.
- Scripts that call the Stellar CLI build the command with `runStellarCli` or
  `buildStellarCliCommand` from `scripts/lib/stellar-cli.ts`. The wrapper runs
  the operational guard and passes `--network`, `--rpc-url`, and
  `--network-passphrase` explicitly; callers must not pass those flags (or `-n`)
  before `--`. Arguments after `--` go to the contract function unchanged.

Script helpers live in `scripts/lib/network-guard.ts`; the shared logic is in
`convex/lib/networkGuard.ts`. Every run needs `QUILLTIP_NETWORK_GUARD_OPT_IN`:
`testnet` for TESTNET, `local` for LOCAL mode. The guard applies two separate
controls:

1. **Stellar network.** Only `TESTNET`, or `LOCAL` (below), is accepted. A missing
   or conflicting network, the mainnet passphrase in any casing or spacing, an
   unknown passphrase, passphrase values that disagree, a mainnet Horizon or RPC
   URL in any URL form, or an unknown endpoint is refused. Mainnet has no override.
2. **Convex backend allowlist.** The target must be a local backend or a
   deployment on the allowlist in `convex/lib/networkGuard.ts`. Add a personal
   non-production deployment with `QUILLTIP_CONVEX_ALLOWLIST` (comma-separated).
   Production-type deployments are refused. The live backend is refused by
   default and cannot be added to the allowlist. An owner-approved operational
   run may target it only when `QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL` is set
   to the live deployment name for that run. Deploy work is refused on the live
   backend even with that variable, and deploy work refuses to run while the
   variable is set. Never put it in a shared `.env` file.

   The one exception is a deploy to the site's backend, `tacit-salmon-216`:
   deploy work may target it when `QUILLTIP_SITE_BACKEND_DEPLOY` is set to
   that name for the run and every Convex target is that deployment. No value
   opens another live deployment, and operational runs refuse the variable.
   Use it only through `bun run deploy:backend`
   ([deployment](DEPLOYMENT.md#convex)).

The guard reads these Stellar variables:

| Variable                                               | Read by                        | Accepted values                                                                                                       |
| ------------------------------------------------------ | ------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_STELLAR_NETWORK`, `STELLAR_NETWORK`       | client, Convex, scripts        | `TESTNET`, or `LOCAL`. All set values must agree.                                                                     |
| `NEXT_PUBLIC_STELLAR_RPC_URL`, `STELLAR_RPC_URL`       | client, Convex, scripts        | TESTNET: `https://soroban-testnet.stellar.org` or a local URL. LOCAL: `localhost` or `127.0.0.1` only.                |
| `NEXT_PUBLIC_SOROBAN_RPC_URL`                          | client, scripts (earlier name) | Same as `NEXT_PUBLIC_STELLAR_RPC_URL`, and equal to it when both are set.                                             |
| `NEXT_PUBLIC_NETWORK_PASSPHRASE`, `NETWORK_PASSPHRASE` | client, Convex, scripts        | TESTNET: `Test SDF Network ; September 2015`. LOCAL: `Standalone Network ; February 2017`. All set values must agree. |
| `NEXT_PUBLIC_HORIZON_URL`, `HORIZON_URL`               | client, Convex, scripts        | Same host rules as the RPC URL.                                                                                       |

The client and Convex accept a custom TESTNET RPC or Horizon provider that is not
on the list (mainnet hosts are still refused); scripts accept only the listed
hosts. Scripts resolve the RPC URL from `STELLAR_RPC_URL`, then
`NEXT_PUBLIC_STELLAR_RPC_URL`, then `NEXT_PUBLIC_SOROBAN_RPC_URL`, then the
network default.

### LOCAL mode

LOCAL mode runs integration tests and CI against a Stellar Quickstart standalone
network (`stellar/quickstart --local`) and a local Convex backend (set
`CONVEX_DEPLOYMENT` to a `local:` or `anonymous:` deployment, then run
`bun run dev:backend`). It requires all of:

- `QUILLTIP_NETWORK_GUARD_OPT_IN=local`;
- the network setting `LOCAL`;
- the passphrase `Standalone Network ; February 2017` (the default for LOCAL);
- RPC and Horizon URLs on `localhost` or `127.0.0.1` (defaults:
  `http://localhost:8000/soroban/rpc` and `http://localhost:8000`);
- a local Convex target (`CONVEX_DEPLOYMENT=local:...` or `anonymous:...`, or a
  `127.0.0.1`/`localhost` URL). The browser app also needs
  `NEXT_PUBLIC_CONVEX_URL` on a local host.

LOCAL mode is never valid for a Convex cloud deployment, including allowlisted
ones, and it refuses `QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL`. Convex
`assertBackendTestnet()` refuses LOCAL, so existing tip flows stay TESTNET-only;
the backend checks `CONVEX_CLOUD_URL` and needs the `local` opt-in in its own
environment.

The guard has no bypass: change the configuration instead.

Production releases follow [deployment](DEPLOYMENT.md) and are outside the guard.

## Environment

[.env.example](../.env.example) contains local placeholders. Convex setup writes
`CONVEX_DEPLOYMENT` and `NEXT_PUBLIC_CONVEX_URL` into `.env.local`.
`SITE_URL` is the app/auth redirect origin on Convex; `CONVEX_SITE_URL` is Convex's
own HTTP-action origin, provided by Convex and used in `convex/auth.config.ts`.

| Feature                | Local Next.js environment                                                                                                                                          | Convex deployment environment                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| App/auth               | Generated Convex URL                                                                                                                                               | `SITE_URL`; Auth signing configuration                             |
| Article/highlight tips | `NEXT_PUBLIC_CORE_CONTRACT_ID`, `NEXT_PUBLIC_TOKEN_CONTRACT_ID`                                                                                                    | `CHAIN_V2_ENABLED`, `CORE_CONTRACT_ID`, `STELLAR_NETWORK=TESTNET`  |
| Article NFT            | `NEXT_PUBLIC_ARTICLE_NFT_CONTRACT_ID`                                                                                                                              | `NFT_CONTRACT_ID`; `SITE_URL` sets each token's metadata URL       |
| Permanent publishing   | `ARWEAVE_ENABLED=false` by default                                                                                                                                 | `ARWEAVE_ENABLED`, `ARWEAVE_WALLET_KEY` when intentionally enabled |
| Product analytics      | `NEXT_PUBLIC_ANALYTICS_ENABLED=false` by default; server-only `ANALYTICS_POSTHOG_KEY`, `ANALYTICS_REGION=eu` (EU only), optional matching `ANALYTICS_POSTHOG_HOST` | None                                                               |
| Password reset         | None                                                                                                                                                               | `AUTH_RESEND_KEY`, `AUTH_EMAIL_FROM`; uses `SITE_URL` for the link |
| Feedback notice        | None                                                                                                                                                               | `SUPPORT_NOTICE_TO`; uses `AUTH_RESEND_KEY`, `AUTH_EMAIL_FROM`     |

Frontend/backend tipping IDs and network must match. `NEXT_PUBLIC_STELLAR_NETWORK`
and `STELLAR_NETWORK` take `TESTNET`, `MAINNET`, or `LOCAL`; the guard refuses
`MAINNET`. Network settings (wallet network, passphrase, Horizon and RPC defaults,
Stellar CLI network name) come from one module, `convex/lib/stellarNetwork.ts`,
used by the browser config, the wallet adapter, the backend, and scripts. Tip
flows on the backend accept only `TESTNET`. Missing backend contract
configuration blocks quote preparation before wallet approval.
Arweave wallet configuration is required by `convex/arweave.ts` when enabled,
including for small uploads; keep it only on the backend. The public query
`permanentStorage:isEnabled` returns `true` only when both `ARWEAVE_ENABLED`
and the wallet are set; the publish dialog uses it to tell the writer whether
the article will be stored permanently.

### Beta programme

- **Waitlist:** `/waitlist` stores one row per email in the `waitlist` table
  with status `pending`. Spam protection is a honeypot field, a minimum fill
  time, and a global limit of 30 new rows per minute; responses are the same
  for new and existing emails. Mark entries invited with
  `waitlist:invite` (dry run unless `"apply": true`) and send the invitation
  yourself. A new account with the same email marks the entry `joined`.
- **Feedback:** signed-in people send feedback from Send feedback on `/you`
  (5 per person per hour). Read it with `feedback:listRecent`;
  `feedback:counts` gives the numbers of new, reviewed and new deletion
  requests only.
- **Feedback notice:** `SUPPORT_NOTICE_TO` on Convex is the one address told
  when feedback or a deletion request arrives. The mail is fixed text and goes
  through the password reset mail's provider and sender (`AUTH_RESEND_KEY`,
  `AUTH_EMAIL_FROM`). Without `SUPPORT_NOTICE_TO` no notice is sent.
  - Because the key is shared with reset mail, notices have two small daily
    budgets, so they cannot use up the provider's daily allowance that reset
    codes need: 10 a day for deletion requests and 10 a day for all other
    feedback, each counted on its own. A burst of ordinary feedback cannot
    spend the deletion notices. Past a budget the row is stored as usual and
    only the notice is skipped.
  - Without `AUTH_EMAIL_FROM`, Resend's shared test sender is used. It
    delivers only to the Resend account owner, so a notice to any other
    address is refused and nobody is told; set a verified sender first.
  - When a budget was spent, `feedback:counts` (internal) shows how many new
    rows and new deletion requests are waiting.
- **Usage metrics:** `betaMetrics:getUsageMetrics` is an internal action for
  people with deployment access. It reads each table in pages and excludes
  test accounts unless called with `{"excludeTestAccounts": false}`.
- **Test accounts:** flag QA and demo accounts with
  `testAccounts:setTestAccount '{"email":"…","isTestAccount":true}'`. Only
  internal functions can set the flag, and only the account itself sees it.
  `testAccounts:setArticlesInSearch '{"handle":"…","inSearch":false}'` (dry
  run unless `"apply": true`) takes a flagged account's articles out of the
  search index, so that search does not read them to pass over them. Before
  you take the flag off, put them back with `"inSearch":true`.
- **Internal accounts:** set `INTERNAL_ACCOUNT_EMAIL_DOMAINS` on Convex to a
  comma-separated list of staff email domains (for example `example.com`).
  A new account whose email domain equals one of them, ignoring case, is
  flagged at sign-up; subdomains do not match. Empty or unset flags nothing.
  For existing accounts, run
  `testAccounts:backfillInternalAccountsByDomain '{"domain":"example.com"}'`
  (dry run unless `"apply": true`; pass `continueCursor` back as `cursor`
  until `isDone`). It only sets the flag and never runs on its own.
- **Product analytics:** PostHog (EU cloud only), off by default. Set
  `NEXT_PUBLIC_ANALYTICS_ENABLED=true`, `ANALYTICS_REGION=eu` (default; only
  `eu` is accepted, and `us` or any other value fails closed with `503`), and
  the server-only `ANALYTICS_POSTHOG_KEY` (the EU project API key) on the
  Next.js deployment. If `ANALYTICS_POSTHOG_HOST` is set, it must equal
  `https://eu.i.posthog.com`; otherwise the relay fails closed (`503`) and
  analytics controls stay off. (For local non-Vercel verification against a
  loopback sink, set `ANALYTICS_ALLOW_LOOPBACK_HOST=true` alongside an
  `http://127.0.0.1:<port>` host.) Nothing is sent until a visitor allows
  analytics, and Do Not Track or Global Privacy Control count as a refusal on
  both the browser (clearing any stored identifier) and the server relay.
  Our own checks count as a refusal too: a browser driven by automation, and
  one where an account with `isTestAccount` has signed in, also after it signs
  out. A signed-in visitor is counted only after one read of their own account
  row, made after they allow analytics, has answered. To check every consent
  state in real browsers against a local receiver, run
  `scripts/beta/analytics-consent-journey.ts` (its header has the steps).
  Events go through `/api/analytics` with same-origin header verification so
  visitor IP addresses are not shared with PostHog. Same-origin header
  verification stops third-party pages in a browser, not a forged request from
  a non-browser script; the relay's 2,048-byte body limit, fixed event list,
  property allowlists, UUID-only `distinct_id`, and path allowlist limit what
  such a request can carry, though they do not stop it from being counted. Only
  `$pageview`, `waitlist_joined`, `feedback_sent`, and `web_vital` are
  accepted, with fixed allowlisted properties and public page-kind paths only
  (`/[writer]`, `/[writer]/[article]`, and fixed public static pages, never
  individual article links or writer handles; private account, writing, wallet,
  dashboard, operator, sign-in, reset, contact, and share-code routes are
  excluded; `feedback_sent` carries only `category` and no page path;
  `web_vital` carries `metric`, `rating`, `band`, and `route`, with no device
  class). Upstream rejections return `502` and log status and region only.
  - **Before enabling collection on a live deployment:** set the test mark on
    every staff and QA account (`testAccounts:setTestAccount`), and confirm the PostHog
    EU project settings (event retention period matching the privacy page,
    "Discard client IP data" on, GeoIP enrichment off, session recording off,
    autocapture off, person profiles "identified only", and Data Processing
    Agreement accepted).
  - **Rollback:** set `NEXT_PUBLIC_ANALYTICS_ENABLED=false` (or remove
    `ANALYTICS_POSTHOG_KEY`) and redeploy to stop collection immediately with
    no data migration; code changes can also be reverted cleanly.

### Password reset

`/forgot-password` asks for an email and `/reset-password` takes the emailed
8-digit code and a new password. Codes come from Convex Auth's reset flow,
expire after 15 minutes, and work once. Email goes through
[Resend](https://resend.com) over HTTPS, so no SDK is installed:

- `AUTH_RESEND_KEY`: Resend API key, set on the Convex deployment.
- `AUTH_EMAIL_FROM`: sender such as `Quilltip <no-reply@your-domain>`, on a
  domain verified in Resend. Without it, Resend's shared test sender is used,
  which delivers only to the Resend account owner.

Without `AUTH_RESEND_KEY` the request step says reset email is unavailable and
sends nothing. The limits of 3 requests per address per hour, 300 counted requests
for unknown addresses per 10 minutes and 50 email deliveries per 10 minutes
are silent and give every address the same response.
Wrong codes count toward Convex Auth's failed sign-in limit. A completed reset signs
out other sessions and returns the person to log in.

### Payments v2

The v2 chain layer (`convex/chain/`, `convex/lib/chain/`) is off until
cutover. Its Convex variables, all testnet:

- `CHAIN_V2_ENABLED`: `true` lets v2 prepare functions create records. Leave
  it `false` (or unset) until cutover. Verification and recheck run either
  way, so records created before a rollback still resolve.
- `CHAIN_EPOCH`: names this deployment's v2 contract set, for example
  `testnet-2026-12-01`. Every new chain row carries it.
- `CORE_CONTRACT_ID`, `TAB_CONTRACT_ID`, `NFT_CONTRACT_ID`,
  `TOKEN_CONTRACT_ID`: this deployment's own contract set; the token is the
  native XLM SAC.
- `STELLAR_RPC_URL`: optional; defaults to the public testnet RPC.
- `INDEXER_START_LEDGER`: the ledger of this contract set's Core deploy
  transaction. The event indexer does nothing until it and `CORE_CONTRACT_ID`
  are set.
- `OPS_USER_IDS`: comma-separated Convex user IDs that may read the indexer
  status at `/ops/chain`.

The Next.js side reads `NEXT_PUBLIC_CORE_CONTRACT_ID`,
`NEXT_PUBLIC_TAB_CONTRACT_ID`, `NEXT_PUBLIC_ARTICLE_NFT_CONTRACT_ID` and
`NEXT_PUBLIC_TOKEN_CONTRACT_ID`. `NEXT_PUBLIC_ARTICLE_NFT_CONTRACT_ID` must name the same contract as
the backend's `NFT_CONTRACT_ID`; while it is unset or different, the article
NFT panel says minting and transfers are not available on this site instead
of offering them. The browser signs a balance tip only at the price of the token the Tab
moves: the network's native XLM asset contract, committed per network
(`lib/payments/tokenSetting.ts`). `NEXT_PUBLIC_TOKEN_CONTRACT_ID` overrides
it only for a Tab that moves another token; set, it must be a contract id
(the build stops otherwise) and equal the backend's `TOKEN_CONTRACT_ID`, or
every balance tip is refused before it is signed.

Every function that reads the chain calls `assertBackendTestnet()` first. The
`recheck pending chain submissions` cron (2 minutes) and the
`refresh chain config` cron (1 hour) do nothing while no v2 submission is open
or no contract is configured. The one-time backfill
`chain/backfill:setContractVersionV1` is a dry run unless `apply` is `true`.

**Event indexer.** `idleLook:look` starts `chain/indexer:pollEvents` every
minute, under the `indexer` lease. The `poll chain events` cron starts it when
no run has ended for 5 minutes. A run stores each contract event once (keyed by its RPC id),
dispatches it, and saves the cursor in the same mutation. Statuses:

- `LAGGING`: more than 720 ledgers (about 1 hour) behind; logs
  `CHAIN_INDEXER_LAGGING`. `CHAIN_INDEXER_RETENTION_RISK` fires when the cursor
  is within about one day of the oldest ledger RPC keeps.
- `BEHIND_RETENTION`: events were missed. The indexer stops; nothing expires.
  Load the missed range with `chain/indexer:ingestBackfill`, then run
  `chain/indexer:replayFrom` with a ledger RPC still keeps and
  `gapBackfilled: true`. Without that flag, a replay that starts after the
  covered ledger is refused.
- `RESET_DETECTED`: the ledger sequence dropped or the Core instance is gone.
  The indexer stops. Follow the testnet reset steps in
  `docs/architecture/v2/07-security-and-recovery.md` (section 7.4), set a new
  `CHAIN_EPOCH` and `INDEXER_START_LEDGER`; a new epoch starts a new cursor.

`chain/indexer:redispatch` dispatches stored events that had no handler yet.

**Payments flagged for review.** When a successful transaction paid something
other than the prepared values, had no `Tipped` event, or an event contradicts
the recorded state, the row is flagged (`needsReview`) and keeps the decoded
on-chain payer, payee, token and amounts (`onChain*`, `feeBaseUnits`,
`netBaseUnits`) next to the expected values. `/ops/chain` lists them side by
side. Flagged rows stay out of tip counts and earnings until an operator runs
`chain/review:resolveFlaggedTip` with `credit_decoded` (counts and credits the
decoded token and amounts; only for `field:gross`, `field:token`, `field:fee`,
`field:tipper`, `field:highlight_id` and `field:ledger`) or `no_credit`, and a
note.

Before `credit_decoded`, check the writer and every co-author of the tip. Each
one who has an account must prove their wallet there. Each share is credited on
its own. It is in nobody's earnings when no account proves its wallet, or when
several do and none of them is the article's writer, and it stays so: the tip is
marked as handled and cannot be decided again. The money is not affected,
because the contract paid each wallet in the tip's own transaction.

**Tab ledger.** `convex/tabs.ts` accepts tab tips (`prepareTip`, `submitTip`)
and mirrors Tab events through the indexer. Its Convex variables, all testnet:

- `SETTLEMENT_ENABLED`: `true` lets Convex countersign tab vouchers and runs
  the settler. Without it, `submitTip` refuses with `TAB_ACCEPTOR_UNAVAILABLE`
  and the settler does nothing.
- `TAB_NEW_TIPS_PAUSED`: holds back new tips from a balance and nothing else.
  Any value but `false` pauses. What a reader hears, what goes on and how to
  check it: [hold back new tips](DEPLOYMENT.md#hold-back-new-tips).
- `TAB_ACCEPTOR_SECRET`: the acceptor ed25519 seed (a Stellar `S…` secret or 64
  hex characters). Read only after `assertBackendTestnet()`. Never put it in
  `.env.example` or a committed file.
- `TAB_DAILY_LIMIT` and `TAB_TIP_MAX`: base units; defaults `200000000` and
  `50000000`.
- `TAB_SETTLER_SECRET`: the Stellar secret of the account that holds the Tab
  `settler` role. Read only after `assertBackendTestnet()`,
  `SETTLEMENT_ENABLED=true` and `TAB_CONTRACT_ID` pass. Never committed.

Acceptance needs a running indexer cursor for the current `CHAIN_EPOCH`, a
cached XLM price no older than 30 minutes, and the acceptor public key in the
Tab's `acceptor_keys` (read by the hourly `refresh chain config` cron; a
mismatch logs `TAB_ACCEPTOR_MISMATCH` and refuses acceptance).

**Tab settler.** An accepted tab tip schedules one settler run
(`tabSettler:settleDue`): 1 second later when no tip came in the last minute,
else 15 seconds later. The same action is the fallback, for pairs older than
30 seconds: `idleLook:look` starts it every minute while anything waits. Every
10 minutes the `settle due tab vouchers` cron runs `tabSettler:settleFallback`.
It closes parked pairs whose window ended, reads the settler's balance and
records that the settler still runs, and it starts `settleDue` if something
waits. No setting is needed.

A run holds the `settler` lease and submits at most one `Tab.settle` of up to
32 vouchers, 60 waiting tips and 500 tips with the paid ones (the first voucher
always goes), in this order: closing tabs first, then the soonest key window
end, then the oldest receipt. It verifies each voucher with the shared
encoder, simulates, and splits a failing batch until the failing voucher is
isolated; that voucher becomes `REJECTED` for review. The signed envelope is
recorded before it is sent, so a run that stops halfway is resumed by the next
one. A run that paid at least one pair and left pairs due starts the next run
at once, at most 20 more times (21 runs and at most 672 vouchers in a chain).
Receipts of a pair whose key window (`valid_until + 7 days`) ended unsettled become
`UNPAID`, for open and closed tabs alike, and the reader's reservation is
released.

Settler settings:

- `TAB_SETTLE_AFTER_ACCEPT_MS`: one delay for every run, in milliseconds, 1000
  to 600000. It also replaces the 1 second after a quiet minute. Only the value
  `off` holds settlement (any case, spaces around it allowed): no run follows
  an acceptance, and the fallback settles only closing tabs and keys within 2
  days of their window end. Removing it resumes settlement. Any other value outside 1000 to 600000 gives the
  default (1 or 15 seconds); that includes `0`, which no longer means "no run".
- `TAB_SETTLE_DUE_AGE_MS` and `TAB_SETTLE_DUE_AMOUNT` (base units): the
  fallback run's thresholds. They steer only the fallback: a run that follows
  an acceptance settles every ready pair, and while settlement is held they
  are ignored. No setting restores the earlier policy of settling at 5 XLM or
  after 6 hours.
- To stop settlement and acceptance altogether, unset `SETTLEMENT_ENABLED`.

Log codes: `TAB_SETTLER_LAG` (oldest unsettled receipt over 5 minutes, again
over 1 hour; about once an hour while settlement is held),
`TAB_SETTLER_KEY_EXPIRING` (unsettled value within 2 days of a window end),
`TAB_SETTLER_BALANCE_LOW` (settler account under 50 XLM),
`TAB_SETTLER_FEE_CEILING` (a settlement would cost more than 0.7 XLM for each
pair, so those pairs wait for a lower price),
`TAB_SETTLER_TIP_AT_RISK` (pairs that cannot wait cost more than the last
limit too: act on it at once, as in the
[runbook](operations/chain-runbook.md#a-settlement-costs-too-much)),
`TAB_SETTLER_PAIR_PARKED` (a confirmed settlement skipped a pair for a reason
the settler does not handle; the fallback puts it back an hour later, at most
6 times; `tabSettlement:parkedPairs` shows the count and the oldest),
`TAB_SETTLER_INDEX_NOT_ASKED` (a run paid, but could not ask the indexer to
read at once; its own minute reads the payment),
`TAB_SETTLER_REJECTED` and `TAB_SETTLER_RUN_FAILED`. Tips at risk and pairs
set aside also make `needsAttention` true in `GET /api/health`
([runbook](operations/chain-runbook.md#tips-that-need-a-person)).

Operator functions: `tabs:sweepUnpaid` runs the `UNPAID` sweep on its own, and
`tabs:voidResetEpoch` marks a closed epoch's unsettled receipts `VOID_RESET`
after a testnet reset.

**Automatic collectible.** `nftAutoMint:run` starts within a minute when it has
work (`idleLook:look`), and every 30 minutes in any case. It mints an article's NFT on testnet when the
article's direct tips plus its settled tab tips reach the NFT contract's
threshold ([section 6.3](architecture/v2/06-app-integration.md#automatic-collectible)).
Its Convex variables:

- `NFT_AUTO_MINT_ENABLED`: only the exact text `true` turns it on, with no
  spaces. Without it a run reads no other setting and writes nothing, and a
  stored envelope is not sent. When it is removed during a run, an envelope that
  was already sent can still land for up to 60 seconds.
- `NFT_MINTER_SECRET`: the Stellar secret of the account that holds the NFT
  contract's `attester` role. Read only after the switch, the testnet guard and
  the contract IDs pass. It must have no other signing role: a run compares it
  with the Tab's settler and acceptor lists and with `TAB_SETTLER_SECRET`,
  `TAB_ACCEPTOR_SECRET`, `SPONSOR_SECRET`, `SPONSOR_PUBLIC_KEY`,
  `PRACTICE_TREASURY_SECRET` and `PRACTICE_TREASURY_PUBLIC_KEY`, and refuses. A
  value there that is no key stops the run too. Its balance is the cap on mint
  fees. Never committed.

Change a setting of the worker in this order. This includes the NFT contract's
threshold and its token.

1. Turn the switch off: remove `NFT_AUTO_MINT_ENABLED`. From then on no new run
   takes the lease.
2. Wait until no run is going. In the Convex dashboard, open the table
   `chainLeases` and find the row whose `name` is `minter`. No run is going when
   there is no such row, or when its `expiresAt` is in the past. `expiresAt` is a
   time in milliseconds, and a run that ends sets it to `0`. To compare,
   `node -p 'Date.now()'` prints the time now in the same unit. The wait is at
   most 5 minutes.
3. Before a change of `CHAIN_EPOCH`, a contract ID or the minter key, also wait
   until every stored envelope is final or past its time bound (60 seconds). A
   new Tab contract needs a new `CHAIN_EPOCH`.
4. Change the setting. Then turn the switch on again.

A shorter wait is not enough for step 2: a run may start
checks of articles for up to 2 minutes, and its lease lasts 5 minutes. A run also
reads every setting again before it signs, stores or sends, and stops the envelope
when one has changed. That is a second line of defence and does not replace these
steps.

Log codes: `NFT_MINTER_LOW` (under 1.5 XLM: nothing is signed, tried again
every 10 minutes), `NFT_MINTER_KEY_SHARED`, `NFT_AUTO_MINT_TOKEN_MISMATCH` (the
Tab holds another token than the threshold counts; no article is checked),
`NFT_AUTO_MINT_TRANSACTION_FAILED` with the hash (a ledger shows the mint as
failed; the article is checked again after 10 minutes),
`NFT_AUTO_MINT_CHECK_FAILED` (one article could not be summed; the others go on),
`NFT_AUTO_MINT_EVENT_MISSING` (a mint of any chain epoch is on chain and its event
has not arrived after one hour; written once, and nothing is signed again; look at
the indexer)
and `NFT_AUTO_MINT_HELD` with a `reason`. `NFT_MINTER_KEY_SHARED` and
`NFT_AUTO_MINT_TOKEN_MISMATCH` are written once when the problem begins, not on
each run. The reasons `restore_required` and
`fee_ceiling` are tried again every 10 minutes. `attester_missing`,
`wrong_token`, `invalid_tab_total`, `attempts_exhausted` (three authorized
envelopes and no mint), `unconfirmed` and
`sum_bound` stay until an operator looks; an indexed mint closes any of them.

## Checks and browser tests

Run `bun run check` for the local code/tooling gate; `package.json` lists individual
checks. Its build step uses a placeholder `NEXT_PUBLIC_CONVEX_URL` when none is set.
`bun run test:unit` covers the network module, guard, health report, and profile
helpers. `bun run test:e2e:fixtures` starts the NFT, recovery, and avatar fixture
servers and runs their Playwright suites; they need no backend or credentials.
`bun run test:e2e:auth` runs the sign-in suite (`e2e/auth-return.spec.ts`) with
real Convex Auth on the anonymous local backend `anonymous-agent`: it starts the
backend, sets a new signing key, builds and serves the app, and creates its own
account. It refuses a checkout whose `.env.local` selects another deployment,
because `convex dev` rewrites that file. CI runs it as `Playwright (local auth)`.
`bun run test:contracts` runs `cargo test` for the contract workspace. Each crate pins its
Rust toolchain (1.94.1) and the `wasm32v1-none` target in `rust-toolchain.toml`;
build a contract with `cargo build --locked --target wasm32v1-none --release`
inside its directory. Live-route Playwright suites use an existing server rather than launching
one. For example:

```bash
PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 bunx playwright test e2e/site-chrome.spec.ts
```

Install Playwright's Chromium browser if the runner requests it. See
[playwright.config.ts](../playwright.config.ts) for defaults and
[behavioral QA](workflow/qa-checklist.md) for evidence requirements.

Signed-in navigation coverage lives in `e2e/account-navigation.spec.ts`. Run it
against a frontend configured for a **development** Convex deployment, using a
dedicated disposable account created through `/register`. Supply that account's
email and password as `PLAYWRIGHT_QA_EMAIL` and `PLAYWRIGHT_QA_PASSWORD` through
your local environment or secret manager, then run:

```bash
PLAYWRIGHT_BASE_URL=http://127.0.0.1:3000 bunx playwright test e2e/account-navigation.spec.ts
```

Without both variables the spec skips explicitly. The new-writer journey in
`e2e/profile-setup.spec.ts` (setup screen, handle, profile settings) creates
its own throwaway `example.test` accounts instead, so it needs no credentials;
it runs only with `PLAYWRIGHT_TEST_SIGNUP=1` against a local or development
backend. Each test uses a fresh browser
context and signs in through `/login`; sign-out tests have independent sessions.
The spec disables traces, screenshots, and video to avoid capturing credentials.
Do not commit credentials or saved browser state. It follows desktop/mobile
destinations, holds real Convex responses to check auth loading, and signs out;
it does not publish articles, edit content, or send wallet transactions.

For wallet install/connect QA, test once without an extension, then install a
supported Stellar wallet, reload, and verify the connection flow. Signed wallet
operations and permanent publishing require the correct target environment.
