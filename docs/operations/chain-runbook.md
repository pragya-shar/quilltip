# Chain operations runbook

Procedures for the payments v2 contracts (Core, Tab and the Article NFT) on
Stellar testnet. Specification:
[07-security-and-recovery.md, section 7.4](../architecture/v2/07-security-and-recovery.md#74-failure-recovery),
[05-flows-and-admin.md, section 5.11](../architecture/v2/05-flows-and-admin.md#511-roles-and-administration)
and
[08-testing-and-deployment.md, section 8.4](../architecture/v2/08-testing-and-deployment.md#84-testnet-deployment-procedure).

All activity described here is testnet activity. The tools refuse mainnet in
every form.

## Tools

| Task                           | Command                           | Guard                            |
| ------------------------------ | --------------------------------- | -------------------------------- |
| TTL report and extension       | `bun run contracts:extend-v2 …`   | `assertScriptStellarTestnetOnly` |
| Restore archived entries       | `bun run contracts:restore-v2 …`  | `assertScriptStellarTestnetOnly` |
| Redeploy after a testnet reset | `bun run contracts:redeploy-v2 …` | `assertScriptStellarTestnetOnly` |
| Roles, pause and unpause       | `bun run contracts:roles-v2 …`    | `assertScriptStellarTestnetOnly` |
| Event backfill for the indexer | `bun run chain:backfill-events …` | `assertScriptTestnetOnly`        |
| First deployment of a set      | `bun run contracts:deploy-v2 …`   | `assertScriptStellarTestnetOnly` |

Every tool:

- takes `--set integration|live|v3` and `--keys-dir <dir>`. The key directory is
  outside the repository and holds one folder per set, written by the
  deployment tool: Stellar CLI identities (mode 600) and `deploy-state.json`;
- runs the network guard before it reads a key, a file or the network;
- passes `--network`, `--rpc-url` and `--network-passphrase` to the Stellar CLI
  explicitly, and asks the RPC server for its passphrase before each
  submission;
- is a **dry run by default**. It prints what it would do, including the CLI
  commands. Add `--submit` to send transactions or write to Convex;
- is idempotent. A rerun after success sends nothing, and a rerun after a
  failure continues the work;
- never prints a secret.

### Environment

```bash
export QUILLTIP_NETWORK_GUARD_OPT_IN=testnet
export NEXT_PUBLIC_STELLAR_NETWORK=TESTNET
export NEXT_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org
export NEXT_PUBLIC_NETWORK_PASSPHRASE='Test SDF Network ; September 2015'
```

The Stellar-only tools refuse to run while `CONVEX_DEPLOY_KEY`,
`CONVEX_DEPLOYMENT_TOKEN` or the live-backend approval is set. The backfill
tool also needs the Convex target (see [Indexer behind retention](#indexer-behind-retention)).

### Files in `<keys-dir>/<set>/`

| File                  | Written by             | Content                                                      |
| --------------------- | ---------------------- | ------------------------------------------------------------ |
| `deploy-state.json`   | deployment, redeploy   | Commit, Wasm hashes, contract IDs, public keys, transactions |
| `ledger-entries.json` | extend, restore        | Ledger entries the set depends on                            |
| `ttl-report.json`     | extend, restore        | Last TTL report                                              |
| `ops-log.json`        | extend, restore, roles | Every transaction these tools sent                           |
| `backfill-*.json`     | backfill               | Events read for a backfill range                             |
| `*.before-reset-*`    | redeploy               | State and entries of the network before a reset              |

## Scheduled TTL extension

Testnet keeps a persistent entry for at least 7 days (120 days on mainnet).
An entry that is not extended is archived when its TTL ends, and calls that
read it fail until it is restored.

The contracts extend what they write to 120 days. Some entries are not
extended by normal use:

- The OpenZeppelin role entries (`HasRole`, `RoleAccounts`,
  `RoleAccountsCount`) are written with the network minimum. On testnet they
  expire 7 days after the deployment or the role change, unless a role check
  reads them first.
- The native asset contract's balance entry for Tab holds reader deposits.
- Instances and Wasm code of a contract that nobody calls.

Temporary entries (`Session`, `Paid` and tip references) are not tracked. The
contracts give them a TTL that ends after the last ledger they can be used
(I-29), and an expired temporary entry is deleted, not archived.

**Run the report twice a week** (for example Monday and Thursday). It sends
nothing. The testnet RPC server keeps 7 days of transactions (120,960
ledgers), which the entry scan needs, so a weekly run has no margin. **Send an
extension by hand,** with a cost limit, after reading the report and its cost:

```bash
# Twice a week: report, plan and cost now
bun run contracts:extend-v2 --set v3 --keys-dir <dir>
# Once: also track the code of the passkey accounts and their verifier
bun run contracts:extend-v2 --set v3 --keys-dir <dir> \
  --account-wasm <hash> --verifier <address>
# Before one of these has fewer than 30 days left: Core's or Tab's code or
# instance, the passkey accounts' code, or their verifier. First the cost now,
# then the same with a limit
only=core-code,core-instance,tab-code,tab-instance
only=$only,account-code,verifier-code,verifier-instance
bun run contracts:extend-v2 --set v3 --keys-dir <dir> --threshold-days 60 \
  --only $only
bun run contracts:extend-v2 --set v3 --keys-dir <dir> --threshold-days 60 \
  --only $only --max-xlm <n> --submit
# Within 3 days of a deployment, redeploy or role change: every due entry
bun run contracts:extend-v2 --set v3 --keys-dir <dir> --max-xlm <n> --submit
```

- **Renew the code in time.** A call that changes state also extends its
  contract's instance and code once fewer than 30 days are left, and the caller
  pays. The code is most of the cost, and it can be over every fee limit of the
  app. Tips then stop until the code is extended.
- **The cost follows the rent price**, which rises steeply when the network's
  live contract state passes its target size. The same run can cost more than
  ten times as much a few days later.
- Without `--all`, a run covers only entries under `--threshold-days`, 30 by
  default. With more days left it prints `nothing to extend` and no cost.
- `--max-xlm` is needed with `--submit` and holds for one run, all its
  transactions together. Over it, nothing is sent. Each transaction carries its
  simulated fee as the most it can cost. If the price rises in between, that
  transaction fails: run the command again.
- `--only` names the entries that may be extended: `core-code`,
  `core-instance`, `tab-code`, `tab-instance`, `nft-code`, `nft-instance`,
  `account-code`, `verifier-code`, `verifier-instance`. Without it, every due
  entry is extended.
- **Passkey accounts need code of their own.** All of them run the same account
  code and name the same verifier contract. When one of the three entries is
  archived, the next approval of any passkey account has to pay for restoring
  it, and that can be over every fee limit of the app. They belong to no
  contract set, so the report lists them only after a run with `--account-wasm`
  and `--verifier`. Both values are in the
  [deployment record](../contracts/v3-testnet-deployment.md#passkey-accounts),
  with the way to check them on the ledger. The entries file keeps the
  pair for later runs and for the restore tool. A new pair replaces the old
  one, and the report has a note that says what it dropped: accounts made
  before the change still need the old code. After a testnet reset, give the
  new pair.
- The Wasm code comes from the contract's instance on the network.
  `deploy-state.json` names the code of the first deployment, and an upgrade in
  place does not change it. The report has a note when the two differ.

- The report lists every tracked entry with its live-until ledger and the days
  left (at 5 seconds per ledger). Status `due` means fewer days left than
  `--threshold-days` (default 30). `--submit` extends the due entries to
  `--extend-days` (default 120), one transaction per Wasm and up to 20 keys per
  contract transaction, signed by the set's deployer key. `cost now` is the
  simulated cost of each transaction and of the run.
- Entries are found from transaction footprints: the deployment's transactions
  and every transaction that emitted an event of the set since the last run.
  A run less than 7 days after the previous one stays inside RPC retention.
  If more time has passed, the report says which ledgers the scan could not
  read; entries first written there are not tracked. An entry that no
  transaction of the scan touched can be added with
  `--entries-file` (a JSON array of `{ "contract": "tab", "keyXdr": "<base64 ScVal>" }`).
- `absent` means the entry is not in the ledger: the contract removed it (a
  claimed balance, for example). It needs nothing.
- Exit code 3 means an entry is archived. Run the restore below.

To schedule the report on the operator machine, put the four variables above in a
file outside the repository and add a crontab line such as:

```text
0 9 * * 1,4  cd <repo> && . <env-file> && bun run contracts:extend-v2 --set v3 --keys-dir <dir> >> <log-file> 2>&1
```

The job needs the key directory, so it runs where the keys are. CI has no
testnet keys and does not run it.

## Archived entries

Prepared app transactions restore the entries they read on their own. Use the
restore tool for entries that nothing touches, or for large footprints:

```bash
bun run contracts:restore-v2 --set v3 --keys-dir <dir>            # list archived entries
bun run contracts:restore-v2 --set v3 --keys-dir <dir> --submit   # restore and extend them
```

It restores only entries the report shows as `archived`, and extends them to
120 days in the same run. A rerun with nothing archived sends nothing.

## Indexer behind retention

The indexer stops with `BEHIND_RETENTION` when its next ledger is older than
the RPC server keeps (`lastLedger < oldestLedger`), and the ops page shows the
lag alert.

1. Set `CHAIN_V2_ENABLED=false` on the Convex deployment.
2. Point the tool at the deployment of the set:

   ```bash
   export CONVEX_DEPLOYMENT=dev:<deployment>
   export NEXT_PUBLIC_CONVEX_URL=https://<deployment>.convex.cloud
   ```

   The guard accepts allowlisted deployments. A live deployment also needs
   `QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL` naming it, set by its owner.

3. Read the missed range and check it (dry run):

   ```bash
   bun run chain:backfill-events --set integration --keys-dir <dir> --from-ledger <lastLedger + 1>
   ```

   - If the range is inside RPC retention, the tool prints the event count per
     contract and writes the events to `backfill-<from>-<to>.json`.
   - If it is not, the tool stops, writes nothing and prints the steps: export
     the older ledgers' events in RPC `getEvents` format from a source that
     still has them (an RPC provider with a longer history, or a hosted
     indexer), write them with `--events-file`, then fill the rest from RPC.
     Scripts accept only the testnet RPC hosts listed in the network guard, so
     another provider is added in a reviewed change.

4. Write the events and resume the indexer:

   ```bash
   bun run chain:backfill-events --set integration --keys-dir <dir> --from-ledger <n> --submit --resume
   ```

   The tool first checks that the deployment's `CORE_CONTRACT_ID` is the set's
   Core. It writes through the internal mutation `chain/indexer:ingestBackfill`;
   stored events are skipped and handlers are idempotent, so a rerun changes
   nothing. `--resume` calls `chain/indexer:replayFrom` with the ledger after
   the range and `gapBackfilled: true`. Before any write, it checks that the
   range starts no later than the ledger after the one the index covers;
   otherwise it stops, because the ledgers in between would be marked as
   indexed without being read.

   The tool does not write a chunk in parts. If Convex refuses one for its
   size ("in a single function execution (limit"), run the same command again
   with a smaller `--chunk`, down to 1.

5. Reconcile, then set `CHAIN_V2_ENABLED=true`. Records that no source can
   resolve stay flagged for manual review. A tab settlement whose
   `TabSettled` no source has keeps its reserve; correct it with
   [Stale settlement reserves](#stale-settlement-reserves).

### Events that do not fit in one mutation

One settled pair can mark many tips, so a chunk of events can pass one of
Convex's limits for a mutation. The indexer then stores the chunk in two
parts, and each part again if it must. It cuts between two transactions, and
inside a transaction only between two vouchers of a settlement. The position
moves with the last part only.

| Log line                                                     | Meaning and next step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CHAIN_INDEXER_CHUNK_SPLIT`                                  | A chunk was stored in parts, with the number of events of each. There is nothing to do.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `CHAIN_INDEXER_RUN_FAILED` with "do not fit in one mutation" | What is left cannot be cut: one event alone is too large, or a deposit and its gift. The line names the event and its transaction. The position stays before it and every run tries it again. Hold new tips back first (`TAB_NEW_TIPS_PAUSED`, see [Hold back new tips](../DEPLOYMENT.md#hold-back-new-tips)): a run that fails does not refuse them, and until this event is stored no later deposit, withdrawal or payment is read. Do not move the position past it: its tips would stay open. The code must first need less for that one event. The RPC server keeps an event for about 7 days, so the repaired code has to be live before that. |

## Read-only operations on the live deployment

`bun scripts/live-read.ts` runs a short, fixed list of read-only Convex
functions on the live deployment. It replaces
the dashboard for the daily reconciliation dry run.

| Function                                      | Arguments                                                  | Used in                                                                 |
| --------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------- |
| `chain/tabReconcile:run`                      | `{"reader":"G…"}`, or with the `"resume"` of its answer    | [Stale settlement reserves](#stale-settlement-reserves), step 2         |
| `chain/config:getChainConfig`                 | none                                                       | After a change of the chain settings                                    |
| `earningsTotalsBackfill:progress`             | none                                                       | [Maintenance schedule](#maintenance-schedule)                           |
| `articleImageHosts:countImageHosts`           | none                                                       | [Deployment](../DEPLOYMENT.md#convex)                                   |
| `unpublishedRows:countUnpublishedArticleRows` | none                                                       | Before and after a release                                              |
| `auth:planEmailKeys`                          | exactly `{"paginationOpts":{"numItems":1-200,"cursor":…}}` | [Email lookup key step](#email-lookup-key-step) (its output is private) |
| `userFieldLimits:countUserFieldsOverLimit`    | none                                                       | Count stored user fields over the limit                                 |
| `userFieldLimits:countUserCopiesOverLimit`    | none                                                       | Count copied user fields over the limit                                 |
| `chain/tabPairOwners:count`                   | none                                                       | Verify the writer on each voucher after a wallet moves                  |
| `earnings:movedWalletsCount`                  | none                                                       | Check "Arrived" after a wallet moves between accounts                   |
| `tipEarnings:unlistedTipsCount`               | none                                                       | Find wallet tips that earnings count and a writer's list lacks          |
| `tipEarnings:sharedTipsCount`                 | none                                                       | Find direct tips divided otherwise than they were paid                  |
| `chain/tabReconcile:countAccountContracts`    | none                                                       | Before a change of the balance contracts                                |

`unpublishedRows:countUnpublishedArticleRows` reports `rows` and `notPublished`
for all highlights, public highlights that have not been removed, all
collectibles, v1 collectibles with a recorded owner, and all article tips.
`notPublished` includes rows whose article is missing. The audit returns only
counts and stops if a page could not be read in full. A nonzero count shows
how many rows refer to unavailable articles.

`chain/tabPairOwners:count` checks vouchers and receipts across all epochs in one snapshot.
It reports the number of pairs and receipts, pairs containing receipts for
another writer, all receipts in those pairs, the subset with a different
writer and the number in those pairs outside the settled state. It also
counts gaps in receipt numbering by pair and wallets currently verified
by more than one account on this network. These are current links only.
An unsettled receipt can be void or rejected. It cannot establish a claim.

The query fails without a count on duplicate pair keys, orphan receipts,
network or epoch conflicts, or more than 500 vouchers, 2,000 receipts,
500 accounts with a wallet, 256 receipts per pair or 7 MiB read.
Record all eight counts after release and again before the reader study.
Pause the study if the call fails, a count is missing, a pair has a different
writer or a sequence gap, or multiple accounts have verified the same wallet.
Reconcile privately. Do not change ownership or resend funds based on this
count. No address or private destination is needed.

`earnings:movedWalletsCount` checks what `chain/tabPairOwners:count` cannot: a
wallet where tips of two accounts arrived from different readers. A payout
takes everything that arrived for its wallet and is booked to the account that
holds the wallet then. The count reports, across all epochs in one snapshot:

- `accounts`, and `accountsCollectedAboveSettled`: accounts booked more than
  ever arrived for them. They see too little under "Arrived".
- `pairs`, `wallets` where a tip arrived, and `walletsOfTwoAccounts`.
- `payouts`, and `payoutsWithAnotherAccount`: recorded payouts of a wallet
  where tips of an account that was not paid arrived too. That account can see
  too much under "Arrived". This is an upper limit: a wallet that was emptied
  before it changed accounts counts too.
- `accountsPaidAboveOwnAtWallet`: accounts, for each such wallet they were paid
  from, whose payouts there are above their own tips there. This is a lower
  limit: later tips of their own at that wallet hide the difference.
- `payoutsOfNoAccount`: payouts of such a wallet while no single account held
  it.
- `payoutsWithoutRecord`: every other payout of such a wallet with no
  `tabClaims` row. It was applied before those rows began (see "Collected
  earnings"), or its event is not applied yet. The other numbers cannot tell
  whose money it was.

It fails without a count above 500 vouchers, 2,000 accounts with earnings,
2,000 recorded payouts, 2,000 payout events or 7 MiB read. All ten counts
must be there. With `payoutsWithAnotherAccount`, `payoutsOfNoAccount` and
`payoutsWithoutRecord` at zero, no account has a wrong figure from a moved
wallet, as far as the stored events go. A count above zero moves no money and
proves no loss: the contract pays by wallet, whatever Quilltip has booked.
Change nothing by hand because of it.

`tipEarnings:unlistedTipsCount` finds direct tips that a writer's earnings
count and their list of tips does not show. An earlier release wrote no list
row for a tip credited while `WALLET_TIPS_ENABLED` was unset, and none before
the list existed. The count reports, in one snapshot:

- `writers` and `counted`: accounts with direct tips in their earnings, and
  those tips, once for each writer who got a share. `listed`: the rows of the
  list.
- `writersShort` and `missing`: accounts with fewer rows than counted tips,
  and how many fewer in all.
- `writersOver`: accounts with more rows than counted tips. Unless it is zero,
  the other numbers prove nothing.
- `tipsWithoutRow`: credited tips of the current chain epoch with no row at
  all. The list shows only this epoch. A tip that paid no account counts too.

It fails without a count above 2,000 list rows, 2,000 accounts with earnings,
2,000 credited tips or 7 MiB read. All seven counts must be there. They say how
many, never how much: two shares that are wrong by the same amount leave every
count as it is. The money of these tips reached the writers' wallets in the
tip's own transaction. Write no row by hand because of the count.

`tipEarnings:sharedTipsCount` finds direct tips that an earlier release divided
otherwise than the contract did. It added a tip to the earnings with the split
of that moment, which can differ from the one that the contract paid. The count
reports, in one snapshot of the current chain epoch:

- `paid`: stored tips, those made outside Quilltip included.
- `withCoAuthors`: of those, with more than one recipient. At zero it does not
  say that every figure is right: a tip that paid the author alone could be
  divided too, when the author shared the article before the tip was credited.
- `credited`: of those with co-authors, the ones in the writers' earnings.
- `splitUnknown`: paid tips that are in nobody's earnings, because the stored
  events do not say how they were divided. The chain paid them, and only the
  figures in Quilltip lack them. No command adds such a tip to the earnings
  afterwards. The log has a line `TIP_SPLIT_UNKNOWN` for each.
- `dividedOtherwise`: credited tips, with or without co-authors, whose rows in
  the writers' lists are not what the contract paid. The proof is a share that
  nobody was paid, a writer with another writer's share, more rows than writers
  paid, or more money than the tip. The figures of at least one writer of each
  such tip are wrong. One exception: a writer whose wallet of today was paid
  another share of the same tip.
- `notCompared`: credited tips with no such proof, where something cannot be
  told. **This is not an error by itself, and it does not say that the figures
  are right.** A co-author who proved their wallet only after the tip was
  credited has no row, and that is right. A co-author who was replaced by
  another with the same share before the credit is here too, and that is wrong.
  The other causes: a writer changed their wallet since, two accounts prove the
  same wallet, the tip has no row at all (see `tipEarnings:unlistedTipsCount`),
  the stored events do not say how it was divided, or the database was restored
  and a writer has not signed again. A tip is in one of these two numbers at
  most.
- `waiting`: paid tips that the sync has not handled yet, of every epoch. At
  zero the sync has nothing to credit. A tip with co-authors waits until the
  indexer has read past its ledger.

With `dividedOtherwise` and `notCompared` at zero, each row in the writers'
lists is what the contract paid. A missing row of a writer whose wallet nobody
proves today is not found. They compare the lists, and not the totals.

It fails without a count above 2,000 stored tips, 2,000 list rows, 2,000 paid
tips or 7 MiB read. With many tips to co-authors a limit of Convex can end it
first, with other words. All seven counts must be there. The contract paid each
writer in the tip's own transaction, whatever the count says. Change no row by
hand because of it.

`chain/tabReconcile:countAccountContracts` counts the Tab accounts of the
current chain epoch: `tabContract` in `TAB_CONTRACT_ID`, `otherContract` in
any other contract. It reads at most 2,000 accounts; `truncated` is 1 when
there are more, and the two counts are then not complete. It needs no private
output destination.

The two `userFieldLimits` audits emit field names and
counts only, even if a private output destination is set.

Every other function, argument or value is refused. The tool never sends
`apply` or `note`: for an apply, see [One write on the live deployment](#one-write-on-the-live-deployment).
It rebuilds the arguments it sends from the checked values.

It runs only when all of these hold:

- `QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL` is exactly
  `tacit-salmon-216`, given on the command line, never in a `.env`
  file;
- `CONVEX_DEPLOY_KEY` is a development deploy key for that deployment, and
  no other Convex target is set (`CONVEX_DEPLOYMENT`, a URL for another
  deployment, `CONVEX_SELF_HOSTED_URL` and similar);
- the checkout is clean and the command runs from it;
- the Stellar settings are TESTNET. Mainnet is refused as always.

Each `run` builds the Convex CLI itself: it exports the
checkout's HEAD commit from git's objects into a private folder under
`~/.quilltip/live-read/builds/`, checks it against the commit, installs the
dependencies there with `bun install --frozen-lockfile --ignore-scripts`, and
runs `convex run` there with system Node and an environment that holds only
`CONVEX_DEPLOY_KEY`. It never pushes code. The first run after HEAD changes
downloads the packages (about 10 seconds); the package caches of other
commits are removed. Every check and run appends a line to
`~/.quilltip/live-read.log` (`QUILLTIP_LIVE_READ_LOG` changes the path).

The terminal and run log show the approved deployment, operation, exit code,
reviewed counts when available, and how many child-output lines were withheld.
Give `QUILLTIP_LIVE_OUTPUT` an unused absolute file path for a reconciliation
result, email audit, or continuation. You can also set it to retain the full
result of other function calls. Use a directory you own with mode `0700`
outside all Git checkouts and bare repositories, without symlinks in the path.
The file is created with mode `0600`. The terminal and log record only the
file's extension, basename length, size in bytes, and SHA-256.

Ctrl-C before the file is published stops the child command, removes the
staged copy and reports `OPERATOR_INTERRUPTED`. A killed run can leave its
staging folder in the destination folder, named `.quilltip-output-` and 32
hexadecimal digits. The next run is refused until you remove it. First check
that the earlier run has stopped.

The deploy key can run any function. The tool limits what it sends, not what
the key allows. Use a development deploy key that the owner keeps for these
runs in the password manager. Give the key and the approval on the command
line of each run, as below, never with `export` and never in a file: then no
other command in the shell receives them. The tool refuses either one in a
`.env` file in the checkout, because Bun loads those files on its own.

```bash
unset CONVEX_DEPLOYMENT CONVEX_DEPLOYMENT_TOKEN CONVEX_SELF_HOSTED_URL CONVEX_SELF_HOSTED_ADMIN_KEY QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL CONVEX_DEPLOY_KEY
export QUILLTIP_NETWORK_GUARD_OPT_IN=testnet NEXT_PUBLIC_STELLAR_NETWORK=TESTNET
read -rs LIVE_READ_KEY # a shell variable only: not exported
CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=tacit-salmon-216 \
  npx bun@1.4.4 scripts/live-read.ts check
CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=tacit-salmon-216 \
  QUILLTIP_LIVE_OUTPUT=/absolute/private/reconcile-0001.json \
  npx bun@1.4.4 scripts/live-read.ts run chain/tabReconcile:run '{"reader":"G…"}'
unset LIVE_READ_KEY
```

A `run` takes a lock for the deployment,
`~/.quilltip/locks/live-<deployment>.lock`: while another read run holds it,
the run is refused.
Use `run --take-over-lock <function> …` only for a lock from another host
whose run you know has ended. The lock cannot see a run on
another machine.

`check` lists the functions, or checks one command with
`check <function> '<json>'`, and sends nothing. Run the tool with Bun
directly, not with `bun run`. Node 20 or later and git must be in `/usr/bin`,
`/bin`, `/usr/local/bin` or `/opt/homebrew/bin`.

There is no read-only function for the settler's last run yet. Check it in the
dashboard's cron jobs list (`settle due tab vouchers`).

## Installed code against a build

A release of the site and the backend does not install a contract, and the code
on testnet can be older than the source on `main`. CI compares the committed
clients in `lib/stellar/v2/bindings` with a build of the same commit. The daily
production check reads how long the installed code lives. Neither compares the
installed code with the build. Do it before you turn on a feature that calls a
new contract function, and after every contract installation or upgrade:

```bash
scripts/contracts/build-reproducible.sh --commit <reviewed commit> --out <dir>
bun run contracts:installed-code --contract tab --wasm-dir <dir>
```

Run it from a checkout of the reviewed commit. It takes `core`, `tab` or `nft`
and reads the contract ID from the
[deployment record](../contracts/v3-testnet-deployment.md). Use
`--contract-id C…` for a contract that is not in the record. It reads public
ledger entries on testnet only, needs no key and sends no transaction.

| Exit | Output         | Meaning                                                                                                   |
| ---: | -------------- | --------------------------------------------------------------------------------------------------------- |
|    0 | `IDENTICAL`    | The installed bytes are those of the build.                                                               |
|    1 | `OTHER BUILD`  | The code is the same, but the build metadata, such as the commit, is not.                                 |
|    1 | `DIFFERENT`    | The code differs. The lines above it name each function, type, event or error group that differs, if any. |
|    1 | `NOT READY`    | With `--for`: the installed contract lacks a function of the feature, or has it with another signature.   |
|    2 | `NOT COMPARED` | The build does not match the committed clients, or the network gave no usable answer. No conclusion.      |
|    2 | `Usage`        | An argument is missing or not valid. Nothing was read.                                                    |

Exit 0 without `--for` does not show that the installed code is new enough. An
old build, its clients and the old contract match each other too. Matching
clients also do not prove which commit a build came from: compare the SHA-256
and the commit in the `build` line with those of the reviewed artifact.

`DIFFERENT` with the line `interface: the same …` is normal while `main` is
ahead of testnet: a dependency update alone changes the bytes. A function that
is `only in the build` fails when the client calls it on testnet.

The comparison covers the code only. It says nothing about roles, the token,
limits, balances, stored history or whether the indexer reads the events of the
new code. Check those separately.

### Before checked funding

Keep `CHECKED_TAB_FUNDING` absent until all of these are true:

1. The command exits 0 for the feature. The installed bytes are then those of
   the build, and the installed Tab declares and exports `deposit_checked` and
   `open_session_checked` with the reviewed signatures. The line about the
   functions alone is not enough: it can appear with exit 1.

   ```bash
   bun run contracts:installed-code --contract tab --wasm-dir <dir> --for checked-funding
   ```

2. The contract ID in its first line is the `TAB_CONTRACT_ID` of the deployment
   where the switch is set, and that deployment uses testnet.
3. The SHA-256 and the commit in its `build` line are those of the reviewed
   artifact.
4. The separate activation checks pass. They cover roles, the token, limits,
   balances, history, open adds and their fees, and the indexer.

## One write on the live deployment

A correction in this runbook or in [practice money](practice-money.md)
sometimes needs one internal function on `tacit-salmon-216`. Run it only
within an authorized release or incident task, one call at a time, with the
function and arguments the procedure names:

```bash
unset CONVEX_DEPLOYMENT CONVEX_DEPLOYMENT_TOKEN CONVEX_SELF_HOSTED_URL CONVEX_SELF_HOSTED_ADMIN_KEY CONVEX_DEPLOY_KEY
CONVEX_DEPLOYMENT=dev:tacit-salmon-216 \
  scripts/deploy/filtered.sh /absolute/private/write-summary.txt -- \
  bunx convex run <function> '<json>'
```

The `unset` line is needed because a deploy key, in the shell or in
`.env.local`, overrides the deployment that `CONVEX_DEPLOYMENT` names. `unset`
does not reach `.env.local`, so make sure that file sets none of these
variables. The network guard does not check this command, so check the
deployment name yourself. `filtered.sh` withholds the function's answer and prints counts and
the exit code only. It exits with 7 when the answer holds an address or a
hash. The call has run by then: read the state before you run it again.

## Maintenance schedule

| Task                                 | When                                                                                 | Command or place                                                                                                                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TTL report                           | Twice a week                                                                         | `bun run contracts:extend-v2 --set v3 --keys-dir <dir>`                                                                                                                     |
| TTL extension                        | By hand, when the report asks for it, and within 3 days of any deploy or role change | [With a cost limit](#scheduled-ttl-extension)                                                                                                                               |
| Indexer status and flagged tips      | Daily                                                                                | `/ops/chain`: status, tabs under "Waiting for a reconciliation" and records under "Tab activity not accepted here"                                                          |
| Settler runs, balance and lag alerts | Daily, and on every `TAB_SETTLER_*` log line                                         | `/ops/chain` "Last settler run" under 30 minutes ([settler not running](#settler-not-running)); fund the settler from Friendbot below 50 XLM                                |
| Tab reconciliation                   | Daily                                                                                | A dry run for each tab listed ([stale settlement reserves](#stale-settlement-reserves))                                                                                     |
| Roles report                         | Weekly, and after any role change                                                    | `bun run contracts:roles-v2 --set v3 --keys-dir <dir>`                                                                                                                      |
| Live deployment snapshot             | Weekly, and before a risky data change                                               | `convex export --include-file-storage`, or the dashboard export with file storage included ([what it holds, and how to bring it back](../DEPLOYMENT.md#restore-a-snapshot)) |
| Testnet reset check                  | After every announced testnet reset                                                  | [Testnet reset](#testnet-reset)                                                                                                                                             |
| Writers' lifetime totals             | After an `earningsTotalsBackfill:reset`, and when `progress.failed` lists a row      | `scripts/live-read.ts run earningsTotalsBackfill:progress`                                                                                                                  |

## Email lookup key step

Every sign-in flow finds a password account by its exact stored address, or
else by its lookup key: the address with spaces at either end dropped and
the letters A to Z in lower case, nothing else. The stored address and the
user's email stay as entered, and mail goes only there. A new account gets
its key at sign-up. Accounts stored before keys are found by a capped scan
of the accounts without a key (1,000), so sign-in, sign-up and reset are
correct before, during and after this step; the step only makes those reads
fewer. It writes the key and nothing else, so the release that carries the
key can be deployed ahead of it, and a code rollback leaves every address as
it was. A rollback deploy must keep the `authAccounts` schema with
`emailKey` and its index: keys exist from the first sign-up after the deploy,
and Convex refuses a schema that stored documents do not match. Deploy the
earlier functions with that schema (a rollback commit prepared with the
release).

1. Deploy the release that carries the key.
2. Run the dry run, page by page, with the
   [read-only tool](#read-only-operations-on-the-live-deployment). Pass
   `continueCursor` back as `cursor` until `isDone`:

   ```bash
   CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=tacit-salmon-216 \
     QUILLTIP_LIVE_OUTPUT=/absolute/private/email-keys-0001.json \
     npx bun@1.4.4 scripts/live-read.ts run auth:planEmailKeys '{"paginationOpts":{"numItems":200,"cursor":null}}'
   ```

   **The output holds email addresses.** It goes into the private folder
   only, never into an issue, a pull request, a commit or a shared chat.
   Number each page with four digits so the shell reads the files in page order.
   Each row has `accountId`, `storedId`, `key`, `keyed` and `sharesKey`.

3. Choose the accounts to key, offline, from the saved pages:

   ```bash
   bun scripts/email-keys-plan.ts <private folder>/email-keys-*.json
   ```

   It prints counts and account ids only, never an address. An account is
   listed only when it has no key and no other account, keyed or not, has
   its key. Two accounts not yet keyed that differ only by case both show
   `sharesKey: false` in the dry run, so do not choose from that field
   alone. The helper groups all pages by key, and every account in a group
   of two or more is left for review. It prints account IDs only after it verifies every
   cursor from the first page through the final page. If any page is missing
   or out of order, it exits with 1. Supply the complete set in order.

4. For each listed id, run `auth:applyEmailKey` with exactly
   `{"accountId":"<accountId>"}`, as in
   [One write on the live deployment](#one-write-on-the-live-deployment).
   It writes the key and nothing else, and answers `keyed`. `shared`
   should not occur for a listed id; if it does, stop and review.
   `already-keyed`, `not-password` and `missing` write nothing, and running
   it again answers `already-keyed`. Signed-in people stay signed in.

5. Run the dry run and the helper again into new files. Check: `To key: 0`,
   and `keyed` equals the accounts less those in shared keys. The shared
   keys are for the owner to decide by hand; each address in a group still
   opens with its exact spelling.

## Stale settlement reserves

A tab settlement moves the paid amount from the reader's `outstanding` to
`tabAccounts.settledUnindexed` when the settler records it. The indexed
`TabSettled` event then debits `confirmedBalance` and clears the reserve. If
that event is never indexed (a gap beyond RPC retention that no backfill
covers, or a database restore), the reserve stays. Spendable then reads low,
never high.

Two paths release it, each only when the stored balance already reflects
the debit:

- **On its own.** An absolute balance event (`Deposited`, `WithdrawStarted`,
  `WithdrawCancelled`, `Withdrawn`) from a later ledger than every unindexed
  payment of a pair releases that pair's reserve. Each pair keeps that
  ledger as `paidLedger`. A reserve whose ledger is unknown (a pair written
  before this field) waits for the pair's next payment, which sets it, or
  for the operator path.
- **Operator reconciliation.** It reads the Tab contract's
  `account(reader).balance` and `paid(reader, key_id, writer)` at one
  ledger, and releases what the chain confirms.

Each release writes a `tabReserveReleases` row and logs
`CHAIN_TAB_RESERVE_RELEASED`. A missing event that arrives after a release
does not debit or release again.

### Check

`/ops/chain` lists the accounts whose reserve has stayed above 0 for more
than an hour, with each pair's unindexed amount and `paidLedger`. From the
command line (owner credentials for the deployment):

```bash
bunx convex run chain/tabReconcile:listStaleReserves '{}'
bunx convex run chain/tabReconcile:listStaleReserves '{"olderThanMs":600000}'
```

A reserve normally clears within a few minutes of its settlement. One that
stays for an hour means a `TabSettled` the indexer has not applied.

### Correction

1. Make sure the indexer is `OK` and caught up, and that no Tab event for
   this reader is `pending` or `error` (the `chainEvents` rows with this
   reader as the second topic). Other `pending` events, such as role grants
   that no handler records, do not block it. If a range was missed, backfill it first
   ([Indexer behind retention](#indexer-behind-retention)): the backfilled
   event releases the reserve the normal way.
2. Dry run for the reader. It writes nothing and schedules nothing:

   ```bash
   bunx convex run chain/tabReconcile:run '{"reader":"G…"}'
   ```

   On the live deployment, run it with
   [the read-only tool](#read-only-operations-on-the-live-deployment):
   `QUILLTIP_LIVE_OUTPUT=/absolute/private/reconcile-0001.json npx bun@1.4.4 scripts/live-read.ts run chain/tabReconcile:run '{"reader":"G…"}'`.

   The result shows the ledger it read at, the account figures before and
   after, and for each pair the stored and on-chain paid amounts and the
   amount it would mark as indexed. On other deployments, add `"keyId"` and
   `"writer"` to limit it to one pair; the read-only tool accepts only
   `reader` and `resume`.

   One call makes at most 50 contract reads and starts none after 5
   minutes. For a reader with more keys
   and pairs it returns `continuing` with a `resume` value. Call it again
   with the same arguments plus that value, and repeat until another status
   comes back; each call goes on from the same snapshot:

   ```bash
   bunx convex run chain/tabReconcile:run '{"reader":"G…","resume":<the resume value>}'
   ```

   On the live deployment, pass the value back the same way through the
   read-only tool:
   `QUILLTIP_LIVE_OUTPUT=/absolute/private/reconcile-0002.json npx bun@1.4.4 scripts/live-read.ts run chain/tabReconcile:run '{"reader":"G…","resume":<the resume value>}'`.
   It checks the value's shape and refuses anything else. The function
   refuses a value of another reader, or one that names another account or
   contract than the reader's now.

   The value is passed as one command-line argument, and it grows with the
   reader's vouchers: about 280 bytes each. Linux allows at most 128 KB in
   one argument, so there the dry run cannot go on past about 450 vouchers;
   macOS allows about 1 MB in all. This is a known limit: the tool has no
   file or standard-input form. Past it, the apply in step 3 still works,
   because it passes its resume values itself and re-checks everything when
   it writes.

   The RPC reads the contract only at the newest ledger, and the indexer
   applies the newest ledger once a minute. So the call that finishes the
   read waits until the indexer has applied the ledger it read: up to 2.5
   minutes in all, usually under one. If the account changes in the
   meantime (`CHANGED`, `STALE_READ`), it reads again, up to 3 times. The
   checks below do not change.

3. Apply, with a note for the record:

   ```bash
   bunx convex run chain/tabReconcile:runApply '{"reader":"G…","note":"<ticket or reason>"}'
   ```

   `runApply` runs the applying reconciliation and, while it answers
   `continuing`, goes on by itself through the scheduler. Its own answer is
   the first invocation's. For a reader past 50 contract reads that is
   `continuing`, which is expected: do not run the step again. The write
   happens in the last invocation, which checks the digest, the marks, the
   indexer and the events again before it writes.

   The chain is bounded by count, not time, and an RPC error ends it. Each
   invocation makes at most 50 contract reads, shared by the key marks (one
   per unmarked key), the pairs (one each) and the account reads (about
   four per read). So one read takes about (unmarked keys + pairs + 4) / 50
   invocations, rounded up: 404 reads and 9 invocations for 200 keys and
   200 pairs. A read that moves starts again, up to 3 times in each of 3
   attempts.

   When it took more than one invocation, the last result is in the Convex
   function logs, on the line `tabReconcile.run result`. Every way a later
   invocation ends writes that line: a result, an error, or a refused
   resume (`RESUME_MISMATCH`, for example after a restore). A reader that
   finishes in one invocation logs no such line; the answer itself is the
   result. `run` with `"apply":true` applies too, but like the dry run it
   never schedules: for a reader with more keys and pairs, call it again
   with each `resume`.

   On the live deployment, run `chain/tabReconcile:runApply` with exactly
   `reader` and `note`, as in [One write on the live deployment](#one-write-on-the-live-deployment).
   The note is printable ASCII, up to 500 characters, with no personal data.
   - A `continuing` answer is expected for a large reader. Do not run the
     step again: a second chain for the same reader is safe but reads
     everything again.
   - The summary does not show the answer. Read the `tabReconcile.run result`
     line in the function logs when there is one, and confirm the result with
     a new dry run (step 2).
   - Before you finish, look at the deployment's scheduled
     functions, and cancel a pending `chain/tabReconcile:runApply` that you
     do not mean to leave running.

   It applies the contract's balance as the account's balance at the end of
   the ledger it read, and marks each pair's `[0, paid]` as indexed.

4. Run it again: it returns `nothing_to_do`. Check that the account no
   longer appears in the list.

On a Tab deployed before the grant views (`gift`, `is_granted_key`) the
read takes the reader's gift as 0 and marks no key, but only when the
server setting `TAB_PRE_GRANT_WASM` is exactly
`2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f` (the
SHA-256 of that code's Wasm), the RPC names the missing function for that Tab in its diagnostic events, `config`
answers, the other grant view is missing too, and `gift` is still missing at
a ledger at or after the closing read. Anything else stops the read; a node
behind the closing read starts the reads again. No call carries that
decision into the next one. The `config` answer must also have run that
code (its footprint reads the contract code with that hash), and the setting
is checked again at the close of the read. Every reconciliation of the old
Tab needs the setting, with the cron on or off: without it the read stops.
Set it only while that code is deployed, and unset it before the Tab is
upgraded: from then on a node that still answers with the old code stops
the read instead of lifting a fence. While it is set, practice readiness
fails (`pre_grant_wasm_set`) and every practice grant is refused, and a
grant view that answers logs `CHAIN_TAB_PRE_GRANT_WASM_STALE` (unset it).

It refuses, and writes nothing, when it cannot prove the release:

| Refusal            | Meaning and next step                                                                                                                                                                                                                                                                     |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CHANGED`          | The account changed between the snapshot and the write (a tip or an event) on each of 3 reads. Run it again when the account is quiet.                                                                                                                                                    |
| `INDEXER_BEHIND`   | The indexer did not apply the ledger the chain was read at within 2.5 minutes, or it is stopped. Check `/ops/chain` and fix the indexer.                                                                                                                                                  |
| `EVENTS_UNHANDLED` | A Tab event for this reader is `error` (at any ledger), or `pending` at or before that ledger, or more than 5,000 events of this Tab and chain epoch are `pending` or `error`. Return `error` rows first ([Handler errors](#handler-errors)), then dispatch (`chain/indexer:redispatch`). |
| `STALE_READ`       | The stored balance, or a settlement debit applied to it, comes from after the ledger read (an RPC node behind the indexer), or an event of this reader falls between the first and the last contract read, on each of 3 reads. Run it again.                                              |
| `MISSING_READ`     | A pair in the snapshot has no row or no chain read (the pair list changed). Run it again.                                                                                                                                                                                                 |
| `MISMATCH_PAID`    | The contract shows less paid than stored. Do not correct by hand: review the pair's settlements.                                                                                                                                                                                          |
| `BALANCE_MISMATCH` | The difference between the stored and on-chain balance is not explained by the unindexed payments (for example, a lost deposit or withdrawal event). Backfill the missing range instead, then run it again.                                                                               |

### Reconciliation required

An absolute balance event (`Deposited`, `WithdrawStarted`,
`WithdrawCancelled`, `Withdrawn`) subtracts every settlement debit indexed
after it. It applies none of it when it cannot read them all: more than 1,000
such debits are waiting, or the same update already read its share (8,000
debit rows across the events it dispatches). Both are possible only when the
balance event itself arrives late, for example from a backfill. The indexer
then logs `CHAIN_TAB_RECONCILE_REQUIRED` and marks the account
`reconcileRequired` with the newest balance event it could not apply, and the
account takes no tab tip until its balance is known again. The event still
counts as handled, so the indexer does not stop.

`/ops/chain` lists these accounts under "Waiting for a reconciliation", and
so does:

```bash
bunx convex run chain/tabReconcile:listReconcileRequired '{}'
```

An absolute balance event newer than the marked one clears the mark by
itself; an older one changes nothing. Otherwise run the correction above for
the reader. For a marked account the reconciliation accepts any balance
difference (the event it could not apply explains it), sets the contract's
balance and clears the mark.

The reconciliation never sets spendable above the contract's balance minus
the accepted amounts still unpaid. Running it on a reader with a pair limit
(`keyId`, `writer`) may leave other pairs' reserves in place: that is safe,
and a reader-wide run releases them.

### Order fence

The tab mirror is exact only when a reader's Tab events are handled in
chain order. When they may not be, the account is fenced (`orderFence`) and
the indexer logs `CHAIN_TAB_ORDER_FENCE` with the reason:

| Reason              | What set it                                                                                                                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backfill`          | `chain/indexer:ingestBackfill` (the backfill script) handled events of this reader. The script prints the readers it fenced.                                                                  |
| `out_of_order`      | An event of this reader was handled for the first time after a newer one (`tabAccounts.lastEventId`): a re-dispatch of an event stored before its handler, or a replay over a gap.            |
| `handler_error`     | A handler threw on an event of this reader (`CHAIN_INDEXER_HANDLER_ERROR`). The event is stored as `error`; later events of the reader still apply.                                           |
| `grant_without_key` | A `SessionGranted` was handled before the `KeyRegistered` of its key.                                                                                                                         |
| `undecodable`       | A Tab event of this reader could not be decoded (its topics could). It is stored as `undecodable` and `error`; a reconciliation refuses while it stands. Find the cause before anything else. |

A fenced reader sees the tab tip refused with `TAB_RECONCILE_PENDING` ("The
tab balance is being checked against Stellar. Tip from your wallet for
now."). Wallet tips are not affected. The indexer uses `firstHandledAt` to
recognize an event it already handled. Older rows can lack that timestamp.
Retrying one after a newer event can fence the account until reconciliation.

When upgrading a deployment that already has Tab accounts, restore their event
positions before replaying historical events or retrying pending ones. Run
`chain/backfill:seedTabEventOrder` first with `{}` for a dry run. Follow its
`continueCursor` until `isDone`. Then start a fresh pass with `apply: true`
on every page and verify a final dry run reports zero updates needed
(`advancing: 0` on each page). Forward indexing can continue during this
step. It only advances an account's position from its own stored events for
the configured Tab and chain epoch, and preserves the position from a later
reconciliation. It can resume after an interruption. Before enabling practice
grants, check the current Tab contract's event rows for `handled: "error"`
in the current network and chain epoch (`chain/indexer:returnErrors '{}'`
lists them). Resolve outstanding handler errors
([Handler errors](#handler-errors)) and reconcile the affected accounts. A
zero-update seed does not check for those errors.

`/ops/chain` and `chain/tabReconcile:listReconcileRequired` list fenced
readers under "Waiting for a reconciliation", with the reason. Only a
reconciliation lifts the fence (step 3 of the correction above, with
`apply`): it sets the contract's balance and gift and reads the granted mark
of every key the server holds unmarked. It refuses `CHANGED` while the
account holds a key whose mark it did not read, and `EVENTS_UNHANDLED` while
an event of the reader is `error`, or `pending` at or before the ledger it
read. A `handler_error` fence therefore stays until the `error` event is
dispatched again ([Handler errors](#handler-errors)).

The cron `reconcile fenced tab accounts` (every 5 minutes,
`chain/tabReconcile:reconcileFenced`) runs only while
`TAB_FENCE_AUTO_RECONCILE` is exactly `on`. Unset, or any other value, it
starts nothing, so a deploy turns nothing on by itself. While on, it starts
that reconciliation (`chain/tabReconcile:runApply`) for up to 5 fenced
readers of the current network and chain epoch a call, whose next try is
due (`orderFence.autoDue`), the earliest due first. A new fence has no due
time; the cron dates it when it first sees it, and it is due at once. Each fence gets 6
tries: the first at once, the next after 10 minutes, then 20, 40, 80 and
160 minutes. A fence with no try left (`autoDue` 0) leaves the scan, so it
never holds back a newer fence. A try holds its fence while it runs
(`autoRunUntil`, 15 minutes, renewed by each call of the try and released
when it ends; it is named by the try's start time, `autoRunStart`, and only
that try renews or releases it). A hold blocks a new start, so a second try
of a fence does not start while the first holds it. A try that never
releases its hold is retried at the first cron call after the hold ends. A refused try writes
nothing and leaves the fence. The last call of each automatic try (the one
that does not answer `continuing`) writes its result on the
`tabReconcile.run result` line, and so does a call refused
`RESUME_MISMATCH`. The list shows the tries started (`autoTries`). When the
sixth try fails, the log has `CHAIN_TAB_FENCE_AUTO_LAST_TRY` and the reader
waits for an operator: find the refusal on the result line, fix its cause
and run the correction by hand. When 100 fences or more are due at once, the
log has `CHAIN_TAB_FENCE_AUTO_BACKLOG`: fences wait longer than their
backoff. Throughput is 5 readers a call, 60 an hour: a backfill that fences
thousands of readers leaves them fenced for hours. Accounts
marked `reconcileRequired` alone are not reconciled automatically.

Before a rollback to code from before this cron or before due times, in
this order (older code refuses `orderFence.autoTries`, `autoAt`, `autoDue`,
`autoRunUntil` and `autoRunStart` when its schema is pushed, and the cron
writes them while it is on; a rollback target must still come after the
released-line merge `d77eca41`):

1. Unset `TAB_FENCE_AUTO_RECONCILE` (any value but `on` stops the cron).
2. Clear the fields on every fenced account (below). The fences stay.
3. Run the dry run once more immediately before the rollback push, and push
   only when `withFields` is 0 on every page: a failed push prints rows.
4. Roll back.

Once grants are on, accounts a grant reached carry the optional field
`tabAccounts.grantSeenAt`, which code from before it refuses when its
schema is pushed: a rollback past it needs that field cleared first, or a
target that knows it.

```bash
bunx convex run chain/tabReconcile:clearAutoTries '{}'
bunx convex run chain/tabReconcile:clearAutoTries '{"apply":true}'
```

Each call handles one page of 500 fenced accounts: repeat with
`"cursor":"<continueCursor>"` until `isDone`, then run the dry run again
and check `withFields` is 0 on every page.

### Handler errors

A handler that throws stores its event as `error` (`CHAIN_INDEXER_HANDLER_ERROR`
in the logs) and fences the reader. The handler may have written part of
its changes, so only a reconciliation repairs the account. After the
handler is fixed and deployed:

1. List the rows. It writes nothing:

   ```bash
   bunx convex run chain/indexer:returnErrors '{}'
   ```

2. Return them to `pending`, all of them or the ones named:

   ```bash
   bunx convex run chain/indexer:returnErrors '{"apply":true}'
   bunx convex run chain/indexer:returnErrors '{"eventIds":["…"],"apply":true}'
   ```

   Each Tab row's reader is fenced (`handler_error`), also for an error
   stored before the fence on handler errors existed. A reader already fenced
   keeps its fence and gets its 6 automatic tries back. Events stored as
   `undecodable` are listed under `undecodable` and stay `error`: no handler
   can read them, so they need a code fix first.

3. Dispatch them again: `bunx convex run chain/indexer:redispatch '{}'`. A
   row that throws again goes back to `error`.
4. Once no row of the reader is `pending` or `error`, the next automatic try
   reconciles it, or run the correction by hand.

## Collected earnings

A writer's collected tab earnings (`authorEarnings.collectedBaseUnits`) are
the sum of their indexed `Claimed` events. Each applied event has a
`tabClaims` record, keyed by the chain epoch and the RPC event id. That id
is the event's ledger, transaction, operation and index, so a restore, a
backfill or rebuilt `chainEvents` rows give the same id. An event with a
record is not counted again, however it is re-dispatched.

**Once after deploying this change**, record the claims applied before it
(a dry run first; it changes no total):

```bash
bunx convex run chain/tabClaims:seedClaimRecords '{}'
bunx convex run chain/tabClaims:seedClaimRecords '{"apply":true}'
```

Repeat with `"cursor"` set to the returned `continueCursor` while
`isDone` is false. Until it has run, a re-dispatch of an older `Claimed`
event would count it again. A deployment that indexed no `Claimed` event
before this change has nothing to record: production at the v2 cutover is
one, because `main` has no v2 indexer.

**Check and correct**, for example after a restore:

```bash
bunx convex run chain/tabClaims:recomputeCollected '{}'
bunx convex run chain/tabClaims:recomputeCollected '{"apply":true,"note":"<reason>"}'
```

It compares each writer's collected amount with the sum of their records
(`"userId"` limits it to one writer; page with `"cursor"`). With `apply` it
sets the amount to that sum and writes a `tabClaimCorrections` row for
each change. The Tab contract keeps no total of past claims, only what is
still claimable, so the records are the reference.

Collected and settled cents are kept per token beside their totals, so a
claim moves the cents of its own token only. `tabEarnedCentsByToken` and
`tabCollectedCentsByToken` name the cents of the tokens other than the token
of the deployment's own balance contract (`TAB_CONTRACT_ID`). Every other cent
of the totals is of that token, also one from before the split, so a
deployment with one balance contract has neither field and needs no data step.

A correction rebuilds the cents of the corrected token only. With more than one
balance contract, `balanceBackfill:start` recounts every token of a writer. It
changes nothing for a writer with settled tips in another token and no cents
named for it, and ends with one log line, `EARNINGS_RECOUNT_NEEDS_REBUILD`,
that gives their number. If it is above 0, rebuild the lifetime totals and run
it again. The line is a diagnostic. It is not a gate and it proves nothing: a
row it does not name can still hold cents under the wrong token.

Cents of a second token and the part that names them always move in the same
mutation. Only rows from before the first list can hold such cents with no part.
So before `BALANCE_CONTRACTS` is set on a deployment for the first time, count
the earnings rows that already name another token:

```bash
bunx convex run balanceBackfill:otherTokenRows '{}'
```

`withUnits` is the number of rows with units of another token in balance tips,
and `withZeroOnly` the number of rows that name one at zero alone.
`withUnitsRows` and `withZeroOnlyRows` give the ids of the first 20
`authorEarnings` rows of each kind. `NO_PRIMARY_TOKEN` means that the deployment
has no `TAB_CONTRACT_ID`, and then no list is valid.

Set the list only if both counts are 0. This gate holds once, before the first
list. After a list is set, the count is not a check, and a count above 0 is
normal: a claim ahead of its settlement, a pending tip or a payment that rounds
to 0 cents gives a row units of the second token and no part. The absent part
is then right: it is 0 cents of that token.

If either count is above 0 before the first list:

1. Run the recount. It goes over every writer, so it needs no row id:

   ```bash
   bunx convex run balanceBackfill:start '{}'
   ```

   `NO_PRIMARY_TOKEN` means that it recounted nothing. Set `TAB_CONTRACT_ID`
   first.

2. Wait until no `balanceBackfill` function is scheduled any more. A run in
   progress when `TAB_CONTRACT_ID` is removed stops with the log line
   `EARNINGS_RECOUNT_STOPPED`. Start it again once the setting is back: a
   recount writes the same values again.
3. Count again. Set the list only if both are 0. If either is above 0, read on.

The recount removes a token with no collected units from
`tabMatchedBaseUnits`, `tabAheadBaseUnits` and `tabCollectedAppliedBaseUnits`.
A row that the second count still gives names another token in
`tabSettledBaseUnits`, `collectedBaseUnits` or `pendingBaseUnits`, or its
writer has no tab tip. No recount clears that row. Do not set the list: read
the row by its id, and find the tip or claim that the units are from.

`earningsTotalsBackfill:dryRun` compares the earned split of a row only, and
`balanceBackfill:start` has no dry run.

The token of the deployment's own balance contract is fixed: a change needs a
new deployment, or a migration that is built for it.

## Money a person added or took out

`moneyMoves` lists a person's own money in and out of their balance for the
page: one row for each `Deposited` that no grant made, and one for each
`Withdrawn` above 0. The indexer writes it where it applies the event. No
balance and no total is read from it.

Events applied before the table existed get their rows once, by hand:

1. Run `chain/backfill:moneyMoves '{"kind":"added"}'`. It is a dry run and
   answers with counts only. Follow `continueCursor` until `isDone`.
2. Start again with `"apply":true` on every page.
3. Do both for `{"kind":"withdrawn"}`.
4. A last dry run of each kind answers `rows: 0` on every page.

It can run beside the indexer and more than once. `practice` counts deposits
that were gifts, `noAccount` events of an address nobody here uses, and
`noToken` events of a contract without a token setting. `fromLedger` is the
oldest ledger of the page with an event of this chain epoch.

`notApplied` counts events whose `handled` is not `done`. The backfill writes
nothing for them. The indexer writes the row of a `pending` or `error` event
itself, once it applies the event. It never applies an `orphan`: an event of an
address that belonged to no single account here when the indexer read it. Such
a deposit gets no row, also if a person links the address later.

So three things have no row: a ledger the indexer missed, a deposit that a
reconciliation found in the balance without its event, and a deposit the
indexer read before the person linked its address here.

After it, `chain/backfill:moneyMovesCheck '{}'` counts the accounts whose rows
explain their balance: what the person added, less what they took out, less
the tips their own keys paid, against the balance without the unspent gift.
It only reads. Follow `continueCursor` until `isDone`.

| Count           | Meaning                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------- |
| `equal`         | The rows explain the balance                                                                      |
| `higher`        | Money came in without a row, such as one of the three things above                                |
| `lower`         | Money went out without a row: a withdrawal, or a tip this site never accepted                     |
| `notComparable` | The balance waits for a reconciliation or a payment's event, or its contract has no token setting |

`CHAIN_MONEY_MOVE_GRANT_AMOUNT` in the log means that a grant and the deposit
of its transaction name different amounts. The contract publishes no such
pair. The deposit keeps its row; compare the transaction with the contract's
code before anything else.

## Tab activity not accepted here

`/ops/chain` shows a count above 0 under "Tab activity not accepted here",
and the logs show `CHAIN_TAB_OUTSIDE_EVENT`. The indexer found a Tab event
that this deployment did not originate. It records each event once, in
`tabOutsideEvents`, and changes no figure: the handler applied the event as
it always does.

| Kind                     | Meaning                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------- |
| `settled_no_voucher`     | A `TabSettled` for an account of this site, with no voucher for that key and writer          |
| `settled_above_accepted` | A `TabSettled` of a voucher of this site, above the cumulative amount this site accepted     |
| `settled_no_account`     | A `TabSettled` for a reader with no account on this site in this epoch                       |
| `key_undeclared`         | A new session key for an account of this site that the app did not declare                   |
| `settled_not_sent`       | A `TabSettled` by the settler role of a voucher of this site, in a transaction not sent here |

For the settlement kinds, the indexer has already applied the debit, so the
reader's balance and available amount are the chain's figures. A
`key_undeclared` record moves no funds on its own: vouchers of that key
settle only with an acceptance or the settler of a deployment.

A settlement needs the reader's session-key signature and one of:

- an acceptor signature (`byWriter` true, `settle_own`);
- the `settler` role (`byWriter` false, `settle`).

While this deployment holds its acceptor and settler keys, and no other
deployment uses the same contract set, the settlement kinds do not occur.

Each record has the reader's account id (`tabAccountId`, none for
`settled_no_account`), `keyId`, `gross`, `ledger`, `eventId`, `chainEpoch`,
`byWriter` and `txHash`. `settled_above_accepted` and `settled_not_sent` also
have `cumulative` and `acceptedCumulative`. No record or log line contains an
address.

`settled_not_sent` is checked only for `byWriter` false, within the accepted
amount. The transaction counts as sent here when a `tabSettlements` row of the
epoch has its hash, in any status (an expired attempt can still land). It
also counts as sent here while a settlement that lists the voucher is open
(`PREPARED` or `SUBMITTED`) and has no hash yet, because a relayer may report
the hash only when it confirms. The local-key submitter stores its hash
before it sends, so its open settlement covers only that transaction: another
key holder's settlement of the same voucher is recorded.

Known limit, for a relayer submitter (none is configured today): a first
attempt that expires without a hash, a retry that closes, and then the first
attempt landing give one `settled_not_sent` record for a settlement this
deployment sent. Check the voucher's earlier `tabSettlements` rows before
acting on it.

From the command line (owner credentials for the deployment):

```bash
bunx convex run chain/tabOutside:listOpen '{}'
```

### Confirm on chain

1. Look up `txHash` on a Stellar testnet explorer, or with RPC
   `getTransaction`. Check that it calls this deployment's Tab contract
   (`/ops/chain` lists it). Note the function (`settle_own` or `settle`) and
   the event's `key_id`, `cumulative`, `paid_after`, `gross` and `by_writer`.
2. Read the contract state for the reader with the reconciliation dry run,
   which writes nothing and schedules nothing (repeat it with each `resume`
   while it answers `continuing`):

   ```bash
   bunx convex run chain/tabReconcile:run '{"reader":"G…"}'
   ```

   It shows the balance and each pair's paid amount at one ledger.

3. Compare with this deployment, in the dashboard: `tabVouchers` for the
   account, key and writer (none, or a lower `cumulative`), and
   `tabAccounts.pendingKeys` for `key_undeclared`.
4. Rule out a restore. After a database restore, events the chain already
   reflects can find no voucher, a lower stored cumulative, or a consumed
   declaration. If the event is from before the restore point, the record is
   expected: acknowledge it with that note. More than 8 key declarations
   before one registration also gives `key_undeclared` for the oldest.

### Settler alert: `CHAIN_TAB_SETTLER_UNRECORDED`

The indexer writes this alert next to `CHAIN_TAB_OUTSIDE_EVENT` when a
settlement record (`settled_no_account`, `settled_no_voucher`,
`settled_above_accepted` or `settled_not_sent`) has `byWriter` false. Such a
settlement came through the Tab's `settle`, which only a holder of the
`settler` role can call. This deployment's settler sends only vouchers it
holds, within the accepted amount, in a transaction it records, so a settler
key of this contract set paid a voucher that this deployment's ledger did not
send. A record stored without `byWriter` raises no alert. The event does not
name the signer. `settlers` in the line is how many accounts hold the role
(`chainConfig.tabSettlers`, from the last refresh of the epoch), or null
when no refresh of the epoch is stored.

The line has the kind, `keyId`, `gross`, `ledger`, `eventId`, `chainEpoch`,
`txHash` and `settlers`. It contains no address and no account id.

It is written once per event, by the mutation that inserts the record. A
replay or re-dispatch adds nothing, and events handled before the alert
existed raise nothing. On testnet, a local or test backend that holds this
contract set's settler key gives the same alert.

Expected alerts, not a second key holder:

- `CHAIN_EPOCH` changed while one of this deployment's settlements was in
  flight. The settlement lands under the new epoch, where the reader has no
  account, so it is recorded as `settled_no_account` and alerts. Check that
  `txHash` is a `tabSettlements` row of the old epoch.
- A database restore that lost `tabSettlements` rows. Settlements this
  deployment sent before the restore point find no row and are recorded as
  `settled_not_sent`. Treat them as in step 4 above.
- An alert line with no `tabOutsideEvents` row for its `eventId` and
  `chainEpoch`. A mutation attempt can print its line and then roll back.
  The indexer retries the event, and the retry writes the row and its own
  line. A line without a row means "retried", not "unrecorded".

What to do: treat it as a `byWriter` false case of step 2 below. Find every
place that holds the settler key of this contract set, and keep it only on
this deployment. If a holder is unknown, rotate the settler (step 3).

### First actions (settlement kinds)

1. **Stop tab tips for the reader with the existing controls.** If the
   reader's available amount is negative after the event, the app already
   refuses their tab tips (`TAB_OVER_BALANCE`) until they deposit again.
   Check it on the account. There is no per-reader switch. If the amount at
   stake is material, the only stop is deployment-wide:
   `SETTLEMENT_ENABLED=false`. It stops every quick tip and the settler;
   wallet tips go on. Turn it back on within hours, because a closing
   account must settle before its unlock, 3 days after `withdraw_start`
   ([Settler not running](#settler-not-running)).
2. **Check custody of the acceptor and settler keys.**
   - `byWriter` true: list the deployments and machines that hold
     `TAB_ACCEPTOR_SECRET` for this contract set, and check that the Tab's
     acceptor keys (`chainConfig.tabAcceptorKeys`) list no key this
     deployment does not hold.
   - `byWriter` false: run the roles report
     ([Roles, pause and unpause](#roles-pause-and-unpause)) and look for a
     `settler` holder not recorded at deployment.
   - For any kind: check that no other Convex deployment has this contract
     set's `TAB_CONTRACT_ID`.
3. **If in doubt, rotate the keys by the documented procedure**
   ([05-flows-and-admin.md, section 5.11](../architecture/v2/05-flows-and-admin.md#511-roles-and-administration)):
   - Acceptor, item 8. `set_acceptor(new)` keeps the previous key valid, so
     call `set_acceptor` twice to retire a key. Between the chain change and
     the `TAB_ACCEPTOR_SECRET` update, the app refuses quick tips
     (`TAB_ACCEPTOR_MISMATCH`); that pause is safe. Once the old key is
     gone, writers can no longer `settle_own` vouchers it countersigned; the
     settler still settles them.
   - Settler, item 7: grant the new key, update the Convex env, revoke the
     old key, confirm one settlement with the new key.

For `key_undeclared` alone: confirm it (steps 1 and 3), note it, and watch
for a settlement kind on the same account. No action is needed if none
follows.

Close each record when done. The note is required, and the row stays:

```bash
bunx convex run chain/tabOutside:acknowledge '{"chainEpoch":"…","eventId":"…","note":"<ticket or reason>"}'
```

### Do not

- Do not edit `tabAccounts`, `tabVouchers` or `tabReceipts` by hand. The
  debit is applied, and the available amount is the chain's figure.
- Do not run the reconciliation with `apply`. It is for lost events, and
  here no event is lost.
- Do not replay or re-dispatch events to clear the signal. The record is
  keyed by event, so a dispatch changes nothing.
- Do not pause the Tab contract to stop a settlement. A pause blocks only
  `deposit`, `open_session` and `register_key`, never `settle`,
  `settle_own`, claims or exits.
- Do not call `set_acceptor` once and treat the previous key as retired.
- Do not delete the record; acknowledge it.
- Do not name the reader or post addresses in a public issue or channel. Do
  not treat the reader as at fault on the record alone: a second deployment
  or a restore gives the same record.

## Settler not running

`/ops/chain` shows "Last settler run" with a warning after 25 minutes and an
alert after 24 hours. The age is the time since the last settler run that
ended without an error and did not fail. The settler writes the time to its lease and a single matching
`settlerRunStatus` row in one mutation after each run, whether or
not anything was due. The fallback runs every minute while anything waits and
every 10 minutes while nothing does, so 25 minutes is two missed runs at the
least. A tip that waits longer than 5 minutes logs `TAB_SETTLER_LAG` before that
if the settler runs at all. "None recorded" means no matching run for the
configured network, epoch and primary balance contract. The first release with
this check ignores a lease time without exactly one status row naming
the same lease ID and time. After a
change, wait for a new run and verify the current configuration. A late answer
from a previous holder cannot renew the time. A successful idle run tells you
the job is running. Check the fee account separately and check each listed
contract's pending receipts and settlement events before declaring it ready.

The lease keeps its original schema for rollback. Older workers can update
the lease time alone. After redeploying the newer code, verify the first
successful run and matching status. If duplicate rows exist, the check
reports no verified time. Each successful run removes one excess marker
and records the new time. Verify that only one matching row remains.
A failed status write logs `TAB_SETTLER_STATUS_NOT_RECORDED`. The worker
still requests indexing and schedules any remaining batch. Check the next
heartbeat and ledger before considering any manual action.
Do not rely on an older status page during rollback. A worker still running
at rollback can finish a payment before an older backend refuses its status
write. Reconcile the original transaction before taking further action.
With `SETTLEMENT_ENABLED=true`, "None recorded" is a warning at once: a
settler that fails from its first run (for example with
`TAB_SETTLER_UNAVAILABLE`, a saved secret that is not a seed) never records
a run. Right after settlement is switched on, the warning stays until the
first run, which the fallback cron starts within 10 minutes.

The page is checked, not pushed: nobody is told unless someone opens it.
The failing runs themselves show only as failed function runs in the
deployment's logs.

The settler's own alerts (`TAB_SETTLER_*`) come from a run, so a settler
that does not run logs nothing. This age is read outside the settler.

Why it matters: a closing account's pairs are settled first. The reader can
withdraw 3 days after `withdraw_start` (`WITHDRAW_DELAY`). What is still
unsettled then can end `UNPAID`. The alert leaves two days.

From the command line:

```bash
bunx convex run chain/settlerStatus:readSettlerFreshness '{}'
```

Check, in order:

1. `SETTLEMENT_ENABLED` is `true` on the deployment. While it is off, the
   page says "Settlement is off" and the age grows on purpose.
2. The `settle due tab vouchers` cron has recent runs (dashboard cron jobs
   list), and the logs of its `tabSettler:settleFallback` and of
   `tabSettler:settleDue` show no `TAB_SETTLER_UNAVAILABLE`,
   `TAB_SETTLER_RUN_FAILED` or `TAB_SETTLER_SIMULATION_FAILED`.
   `TAB_SETTLER_UNAVAILABLE` stops the run before the settlement cycle, so
   it logs no `TAB_SETTLER_RUN_FAILED`. While nothing waits, `settleDue` has
   no runs.
3. The settler's XLM balance (`TAB_SETTLER_BALANCE_LOW`).

Before a closing account's unlock, settle its pairs: turn settlement back
on. To settle at once rather than wait for the cron, run the settler once
(it also needs `SETTLEMENT_ENABLED=true`):

```bash
bunx convex run tabSettler:settleDue '{}'
```

## A settlement costs too much

The network's price for new entries rises steeply once its stored data is over
the target size. The settler pays at most 0.7 XLM for each pair in a batch
(`SETTLE_FEE_PER_PAIR`). `TAB_SETTLER_FEE_CEILING` names the pairs over that:
`count`, `voucherIds`, the `lowestFee` one of them needs and the `limit`, both
in stroops. Nothing is lost and nothing needs doing: the tips stay accepted,
every run asks the price again, and `TAB_SETTLER_LAG` comes with it once they
have waited 5 minutes. Mostly these are first tips to a writer. A second tip
costs much less. `windowCounts:tips` counts what waits
([Tips that need a person](#tips-that-need-a-person)).

`TAB_SETTLER_TIP_AT_RISK` needs action at once. Its pairs cannot wait: their
balance is closing or their key is within 2 days of the end of its window.
They may cost up to 100 XLM each (`SETTLE_FEE_LAST`), and they are over that.
`amount` is what the writers would lose, and `deadlineLedger` is the first
ledger at which it can be lost.

1. If `limit` is under `1000000000`, the settler's balance sets it: the run
   never takes the account under 50 XLM. Fund the account. The next run, within
   a minute, settles the pairs that fit.
2. Otherwise the network's price is over the last limit. The run asks again
   every minute until the deadline, and settles as soon as the price allows.
3. If the price does not fall in time, only a release with a higher
   `SETTLE_FEE_LAST` settles them. No setting changes it.
4. Until the deadline the writer can also submit the voucher with `settle_own`
   from their own wallet, and then pays the fee. No page of the app offers
   this. `tabs:getLatestVouchersForWriter` gives the voucher to the signed-in
   writer once the pair is stuck: its oldest unpaid tip is more than 24 hours
   old, it is parked, or its key is within 2 days of the end of its window. An
   overdue voucher can be exported in this way to settle directly on the
   chain. A closing balance waits 3 days, so 2 days are left for it.

What is still unsettled after the deadline ends `UNPAID`.

## When the look stopped

`idleLook:look` runs every minute and starts the timed jobs that have work. It
leaves a mark in the table `lookMarks`, about every five minutes. `GET
/api/health` answers `jobsLook: false` when that mark is more than 20 minutes
old, when one job could not be asked for more than 20 minutes, or when there is
no mark. The hourly production check then fails. The jobs also start on their
own every 10 or 30 minutes, so until this is repaired their work is late.

1. Open `lookMarks` on the Convex dashboard. It has one row, with nothing in
   it about a person.

   | The row                             | Means                                                                                                                                           |
   | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
   | `lookedAt` is over ten minutes old  | The look does not run to its end, or it runs and cannot write this row                                                                          |
   | `failing` names a job, with `since` | The look runs, but this job's first question has failed from then on. The look starts the job each minute meanwhile, which costs function calls |
   | No row                              | No look has ended since the release that added the table                                                                                        |

2. Read the log of `idleLook:look`. A job that cannot be asked is a line that
   begins `The look for "<job>" failed`. A row that cannot be written is a line
   that begins `The look could not leave its mark`; the jobs start all the same.
   Without any entry in the last minutes, check on the dashboard that the
   schedule "start due jobs" is listed and that the deployment is not paused.
3. After the repair the row moves within five minutes. The next hourly check
   that passes closes its issue.

## Several accounts opened at once

The network takes one transaction at a time from an account. So the deploys of
new passkey accounts, which the sponsor pays, go one after the other, and so do
the gifts of practice money from the treasury. Each paying account has its own
line in the table `sendTurns`: the next send starts in the write that records
how the one before ended. A turn is over after 20 seconds in any case. With one
account opened in each ledger of 5 seconds, 10 people at once are all ready in
under a minute.

A row leaves the table when its send is over. An empty table is the normal
state, and one row whose `heldAt` is older than 20 seconds is harmless: the next
person who comes removes it.

| Log line                                           | Means                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `SEND_TURN_OVER`, `kind: 'deploy'`, `again: false` | A deploy had no result within its 20 seconds. It can still land. Its own checks go on      |
| `SEND_TURN_OVER`, `kind: 'gift'`, `again: false`   | The same for a gift. The reconciler closes it or records it                                |
| `SEND_TURN_OVER`, `again: true`                    | The run of that turn was lost before it claimed anything. It gets one more turn at the end |

A few of these lines while the network is slow need nothing. Many in a row mean
that no transaction of that account gets into a ledger: check the account's
balance and whether another program signs with its key.

Other sends of the sponsor (balance calls, the registration of an article) take
no turn. A deploy that the node refuses for one of them is sent again after 2.5
seconds, at most 8 times.

## Tips that need a person

`GET /api/health` answers `needsAttention: true` while an accepted tip is at
risk or was set aside, and the hourly production check fails. The answer comes
from the stored rows, so it also covers a settler that is off or that fails in
every run.

1. Read the counts. They hold no address and no amount.

   ```bash
   bunx convex run windowCounts:tips '{}'
   ```

   | Field      | Pairs of one reader, key and writer, in the contracts the settler settles                      |
   | ---------- | ---------------------------------------------------------------------------------------------- |
   | `unpaid`   | All with an accepted tip that is not paid. Alone it is no alarm: most wait for a lower price   |
   | `ending`   | Of them, within 2 days of the end of their settle window, or past it and not closed            |
   | `closing`  | Of them, those of a balance that is closing, or that the reader has taken out                  |
   | `setAside` | Of them, those that a confirmed settlement skipped for a reason the settler does not handle    |
   | `complete` | `false`: each count is a lower bound (over 200 pairs in one queue), or the ledger is not known |

   One pair can be in more than one of the last three counts. `ending` and
   `closing` start about 15 minutes after the pair became due, so a tip that is
   only being paid does not count. Both leave out a pair that waits for the
   reader's deposit. With `complete: false` and nothing in the last three, the
   health answer is `null`, which passes the hourly check.

2. For `ending` or `closing`, look for `TAB_SETTLER_TIP_AT_RISK` in the logs.
   With it, follow [A settlement costs too much](#a-settlement-costs-too-much).
   Without it, the settler does not reach these pairs: follow
   [Settler not running](#settler-not-running). For a contract beside
   `TAB_CONTRACT_ID`, `ending` can also be pairs that no sweep closes: see
   [Pairs past their window](#pairs-past-their-window).
3. For `setAside`, `TAB_SETTLER_PAIR_PARKED` gives the `voucherId`, the `reason`
   and the number of `returns`. `NOT_ACCEPTED`: the contract did not take the
   server's countersignature. Compare the contract's acceptor keys with the
   deployment's ([Tab tips not ready](#tab-tips-not-ready)). `UNKNOWN`: the
   contract gave a reason that the code does not know, or named no result for
   the pair. Read the settlement's transaction, then correct the code.
   The settler tries the pair again an hour later, at most 6 times. After that
   only the reader's next deposit puts it back in the queue.

Nothing clears the answer but the result: it goes back to `false` once the tips
are paid, or once their window has ended and they are `UNPAID`. A pair that
waits only for the reader's deposit (`SHORTFALL`) and a `REJECTED` one do not
count.

## A second balance contract

`BALANCE_CONTRACTS` can list a balance contract beside `TAB_CONTRACT_ID`. List
a contract in the same window as its deployment, before any deposit. While the
setting is absent, the jobs run as they did before it existed, with the
differences at the end of this section.

Before the first listing, require both counts from `balanceBackfill:otherTokenRows` to be zero as described in [Collected earnings](#collected-earnings).

`TAB_CONTRACT_ID` does not change while a deployment holds data; only a
[testnet reset](#testnet-reset) changes it, after it closes the chain epoch. If
a former `TAB_CONTRACT_ID` were listed as another contract, its position would
be younger than its receipts, so nothing would close its ended pairs, and their
money would stay reserved for the reader.

The work on `TAB_CONTRACT_ID` always comes first. No fault of the list or of
another contract changes its rows, its log lines, its result or the time of
its last good run. Only the end of a run moves: the other contracts use the
run until about 45 seconds after its start in the indexer and 40 seconds in the
settler, and it holds its lease until then. A settler run asked for in that
time is skipped, and asks again after the delay of
`TAB_SETTLE_AFTER_ACCEPT_MS`, up to five times; the cron comes after that.

### Indexer

Each other listed contract has its own position (`tabContractCursors`), read
after the run's own pages. The first run after the listing stores it, with the
ledger its read starts at (`firstLedger`): the later of `INDEXER_START_LEDGER`
and the oldest ledger the RPC server has plus 120. The first read can take
several runs. Until it ends, the position covers no ledger: its status is
`LAGGING` with the reason `first_read`, and no alert is logged.

`chain/indexer:getIndexerStatus` lists these positions under
`balanceContracts`. A null status means that no run has stored the position
yet; accept no deposit to the contract before one has. The light on
`/ops/chain` is that of `TAB_CONTRACT_ID`.

Compare `firstLedger` with the ledger of the contract's deployment. If
`firstLedger` is later and the contract had any activity before it, nothing
reads those ledgers: backfill them (below). `firstLedger` keeps its value after
a backfill or a replay, and after the contract leaves the list.

### Settler

After the cycle of `TAB_CONTRACT_ID`, each other contract gets a short one, with
at most one transaction of 32 pairs, 60 waiting tips and 500 tips with the paid
ones. `TAB_SETTLE_DUE_AGE_MS` is the rule for every contract; `TAB_SETTLE_DUE_AMOUNT` is for `TAB_CONTRACT_ID` alone. "Last
settler run" is of `TAB_CONTRACT_ID` alone.

All contracts and withdrawals send from one Stellar account, so one open
transaction makes the others wait:

- The hold of a contract's transaction on the other contracts and on
  withdrawals ends in the first run that reads a ledger close time more than 30
  seconds past the transaction's `maxTime`. It ends then even when the lookup
  of that transaction fails. A withdrawal waits for a transaction of
  `TAB_CONTRACT_ID` until its result is known.
- A transaction of another contract has a `maxTime` 60 seconds after its run
  began to settle. While ledgers close, a run starts each minute and the
  server's clock agrees with ledger time, it holds the others for about 150
  seconds at most. `maxTime` comes from the server's clock and the hold ends by
  ledger time, so a server clock that is ahead makes every hold longer by that
  much. None of this is a hard limit: while the RPC server gives no newer ledger
  time, nothing is sent.
- A transaction of `TAB_CONTRACT_ID` has a `maxTime` of 300 seconds, so it can
  hold another contract for about 390 seconds.
- A contract whose own transaction has no result yet sends nothing new,
  however long that takes.

A run looks for the result of an open transaction in the cycle of that
transaction's own contract, so after the work of `TAB_CONTRACT_ID`. When it has
landed, the work of `TAB_CONTRACT_ID` waits for that one run. The run follows
the open transaction of a contract that left the list too, and sends nothing
new for it.

Before a run signs for another contract, it compares the sequence of the settler
account with the highest one that it found in a ledger, in a transaction it sent
or in one of an earlier run. A lower sequence means that the RPC server is
behind: nothing is signed for that contract, and its pairs wait for the next
run. While every run sends for `TAB_CONTRACT_ID` first and every read after it
is behind, they go on waiting, with no limit: the sign is
`TAB_SETTLER_ACCOUNT_BEHIND` in every run. A transaction of `TAB_CONTRACT_ID`
has no such check.

### Pairs past their window

A pair of `TAB_CONTRACT_ID` closes as `UNPAID` when the indexer is past the end
of its window, whatever its chain epoch. So does a pair of a contract that is
not listed and has no stored position. A pair of another contract closes only
when it is of the current epoch and the contract's position also proves that no
payment was missed: the first read has ended, the position is not behind
retention, and the oldest unsettled receipt of the pair is not older than the
position itself. Other pairs stay open.

An ended unpaid pair of an older epoch, of a contract that is listed or has a
stored position, is closed by no sweep. It stays in the writer's "on its way"
amount until the old epoch is voided: see [Testnet reset](#testnet-reset),
step 5.

Count the open pairs of the current epoch whose window has ended:

```bash
bunx convex run tabSettlement:parkedPairs '{"tabContractId":"<contract>"}'
```

`uncovered` counts those of the current epoch whose window has ended, up to 200
in each queue, also before the contract has a position. It goes by the last
ledger that the indexer saw, so it can be one indexer run behind the count in
the settler's log.

The other fields of that call are about parked pairs. It reads 200 blocked pairs
of the contract, and pairs that are blocked for another reason take places. With
`"more": true`, `count` and `exhausted` are therefore lower bounds, and can be 0
while a pair is parked: make the call without `tabContractId`, which reads
parked pairs alone.

Backfill the ledgers since the receipts of the uncovered pairs (below): a
payment in them settles its pair. A pair that was never paid stays open. It
keeps no other pair from settlement, but each run reads every uncovered pair of
the contract. With thousands of them that read can pass the limit of one
function. The cycle of that contract then ends in `error` in every run
(`TAB_SETTLER_RUN_FAILED` with its `tabContractId`), and nothing of it is
settled. The work of `TAB_CONTRACT_ID` goes on.

`tabs:sweepUnpaid` closes the same pairs as the sweep of `TAB_CONTRACT_ID`, by a
ledger that it estimates from the clock. Run it only when the indexer is in
step, because a payment that is not indexed yet does not stop it. With
`tabContractId` it closes pairs of that contract, by that contract's own
position and with the same proof as the settler.

### Reconciliation

The cron starts up to 5 readers of `TAB_CONTRACT_ID` a call, and one more call
for each other contract, which starts up to 2 readers. An error in one of those
calls leaves the readers of `TAB_CONTRACT_ID` started. A list for operators
names the contract of every row that is not in `TAB_CONTRACT_ID`, also after the
contract left the list.

A reconciliation that started before its contract left the list still releases
its hold on the account when it ends (`chain/tabReconcile:holdAutoRun`). That is
intended: without it, the account would keep the hold until its time is over.

### Operator functions

These act on `TAB_CONTRACT_ID`, or on the listed contract that `tabContractId`
names: `chain/tabReconcile:run` and `runApply`, `chain/indexer:replayFrom`,
`redispatch` and `returnErrors`, `tabs:sweepUnpaid`, and
`tabSettlement:parkedPairs` (without it, every contract). They refuse a contract
that the deployment does not list: `BALANCE_CONTRACT_NOT_LISTED`, or `NOT_FOUND`
from a reconciliation.

### Ledgers that were not read

Use this when `firstLedger` is later than the first activity of the contract,
or when its position is behind retention. The backfill script reads the
contracts of one set, so it does not read a second balance contract.

1. Get the missing events of the contract, in RPC `getEvents` format and in
   chain order, from an RPC server or an archive that still has those ledgers.
2. Give them to `chain/indexer:ingestBackfill`. It takes events of every listed
   contract and moves no position. Pass `"inChainOrder": true` only when each
   call has whole transactions in chain order. Without it, the accounts it
   touches are held until a reconciliation.
3. If the position is `OK`, stop here. If it is behind retention, start it again
   from a ledger that the RPC server has:

   ```bash
   bunx convex run chain/indexer:replayFrom '{"tabContractId":"<contract>","fromLedger":<ledger>,"gapBackfilled":true}'
   ```

   Pass `gapBackfilled` only after step 2 covered every ledger before
   `fromLedger`. Without it, a replay that would skip a ledger is refused with
   `REPLAY_GAP`. `NO_POSITION` means that no indexer run has stored the position
   yet: wait for one.

4. Read `chain/indexer:getIndexerStatus`: `lastLedger` moves and the status
   becomes `OK`.

### Log lines

| Log code                          | Meaning and next step                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CHAIN_BALANCE_CONTRACTS_INVALID` | The setting is not a valid list. Only `TAB_CONTRACT_ID` is followed until it is corrected. The indexer logs it once each time the bad value changes, so a value that comes back after another one is logged again. The refresh of the chain configuration logs it each time it runs. The indexer's line has no part of the value.                        |
| `TAB_SETTLER_WAITING`             | The work of `TAB_CONTRACT_ID` waits for an open transaction of the contract in `tabContractId`, listed or not. It ends by itself, as described under Settler. If it comes back for more than five minutes, check that the RPC server gives new ledgers.                                                                                                  |
| `TAB_SETTLER_PAIRS_UNCOVERED`     | `count` pairs of that contract are past their window and stay open, because its position does not prove that every payment was read. See "Pairs past their window". Once for each run.                                                                                                                                                                   |
| `TAB_SETTLER_ACCOUNT_BEHIND`      | The RPC server gave a sequence of the settler account (`sequence`) below the highest one that this run found in a ledger (`included`), in a transaction it sent or in one of an earlier run. Nothing was signed for that contract. Its pairs wait for the next run. If it comes with every run, the RPC server is behind, and they wait until it is not. |

In any other `CHAIN_INDEXER_*`, `TAB_SETTLER_*` or `CHAIN_TAB_FENCE_AUTO_*`
line, a `tabContractId` field means that the line is about that contract. A
line that names an event, an account or a voucher has no such field: the row it
names has the contract.

### Stop following a contract

Do not remove a contract from the list while it has an open pair that is not
paid. When the contract has a stored position, no run settles or closes that
pair while the contract is away, and its money stays reserved for the reader.
When it has none yet, no run settles the pair either, and the sweep of
`TAB_CONTRACT_ID` closes it as `UNPAID` after its window ("Pairs past their
window"). Wait until its receipts are paid, then remove it. Its position,
accounts and pairs stay as they are, and the work goes on from there when it is
listed again. If it was away for longer than the RPC server keeps ledgers, its
position stops behind retention: follow "Ledgers that were not read".

### Before a rollback

This is for every rollback to code from before the field
`tabSettlements.holdEndedAt`, with or without a list. A run writes the field on
a signed settlement of another contract that outlived its time, also when no
contract is listed, and older code refuses it when its schema is pushed.

Older code also does not keep the contracts apart when it closes pairs: it
closes an ended pair of another contract as `UNPAID` by the position of
`TAB_CONTRACT_ID`, also when a payment of it was not read yet. Where the rollback
can wait, let the settler pay the open pairs of a listed contract first.

In this order:

1. Set `SETTLEMENT_ENABLED` to `false`, and wait until the settler run in
   progress has ended. A run that is on can write the field again. This stops
   withdrawals too: the same run sends them, so they wait until step 4.
2. Clear the field on every settlement. Each call handles 500 rows: repeat with
   `"cursor":"<continueCursor>"` until `isDone`.

   ```bash
   bunx convex run tabSettlement:clearHoldEnds '{"apply":true}'
   ```

3. Run it without `apply`, and push only when `withField` is 0 on every page: a
   failed push prints rows.
4. Roll back, then turn settlement on again. An open transaction of another
   contract holds the account as that code decides.

### What changed without a list

A deployment that lists no second contract runs as before, but for the cases
below. Each needs rows of an older chain epoch, or of a contract that is not
`TAB_CONTRACT_ID`. A deployment with neither has no difference.

1. **Which receipts are settled, and when.** The settler reads up to 300 ready
   pairs by window end, 300 by age and 100 closing accounts. Rows of an older
   epoch or of another contract counted toward these limits, so enough of them
   kept current pairs out and their receipts were not paid. Now the limits count
   current rows alone, and those receipts are paid in the next run.
2. **Parked pairs.** The fallback run puts back up to 8 parked pairs. A due row
   of an older epoch or of another contract took a place and lost its retry
   time, and was not counted as put back. Now the 8 are current pairs, the
   number that the run reports counts them, and the other rows keep their retry
   times.
3. **An open settlement of another contract.** The settler looked it up before
   its own work, with the events of `TAB_CONTRACT_ID`. When it had landed, its
   pairs were parked although they were paid; when the lookup failed, the run
   ended there, every time. Now the run logs `TAB_SETTLER_WAITING`, does its own
   work in a later run, and reads the result at the end of this one with the
   events of that contract: the pairs are paid, and the work of
   `TAB_CONTRACT_ID` waits for one run. Past its time, or when it was never
   sent, it holds nothing: the run does its own work first and then reads or
   ends that settlement.
4. **The end of that hold is stored.** The run writes
   `tabSettlements.holdEndedAt` on such a settlement when it was signed and is
   open past its time, so that withdrawals go on too. See "Before a rollback".
5. **One reader with accounts in two contracts.** The pair of a paid settlement
   was looked up under the reader's other account, and was parked. Now it is
   found by its own contract and is paid.
6. **A fenced account of another contract.** The fence cron started a
   reconciliation for it, by the state of its own contract, and could lift the
   fence. Now the account keeps its fence, and an operator sees it in
   `chain/tabReconcile:listReconcileRequired`.

Three reads for operators also name the contract (`tabContractId`) of a row that
is not in `TAB_CONTRACT_ID`: `listReconcileRequired`, `listStaleReserves` and
`getStaleReserves` of `chain/tabReconcile`. `/ops/chain` uses the last one and
does not show that name.

### Before the first settler run

The first deploy of this code to a deployment that holds data goes with
settlement off, so that the cases above are counted before a run acts on them:

1. Set `SETTLEMENT_ENABLED` to `false`, and wait until the settler run in
   progress has ended. Withdrawals wait too.
2. Deploy.
3. Read the six counts. They come from one transaction and hold no address, id
   or amount:

   ```bash
   bunx convex run windowCounts:otherContracts '{}'
   ```

   | Count                       | Rows                                                                                                                                                             | What they change in the first runs (the cases above)                                                                  |
   | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
   | `openSettlements`           | Signed settlements with no result yet, of a contract that is not `TAB_CONTRACT_ID`                                                                               | Cases 3 and 4                                                                                                         |
   | `readersInSeveralContracts` | Readers with accounts in more than one contract in one chain epoch                                                                                               | Case 5                                                                                                                |
   | `fencedAccounts`            | Fenced accounts of a contract that is not `TAB_CONTRACT_ID`                                                                                                      | Case 6                                                                                                                |
   | `closingAccounts`           | Accounts with status `CLOSING`, with or without a pair, of another chain epoch or another contract                                                               | Case 1: receipts of `TAB_CONTRACT_ID` that waited behind these accounts can be paid                                   |
   | `openPairs`                 | Pairs with an unpaid amount that no run has closed, of another chain epoch or another contract. Pairs past their window count too, so fewer may still be settled | Cases 1 and 2: receipts of `TAB_CONTRACT_ID` that waited behind these pairs can be paid. The pairs themselves are not |
   | `parkedRetries`             | Pairs with a time to go back to the queue, also closed ones, of another chain epoch or another contract                                                          | Case 2: parked pairs of `TAB_CONTRACT_ID` that waited behind these can go back and be paid                            |

4. With six zeros, turn settlement on. With any other number, decide first what
   the first runs will do: a payment of receipts that waited is then expected,
   and not a fault.

The counts do not show three more states:

- A settlement of another contract that was never signed, with its pair closed.
  Only the order of a run's work changes.
- A reader with more than 20 accounts of older epochs. The code before read 20
  accounts of a reader, and could miss the current one. Now it is found.
- A reconciliation that an operator starts for a reader whose only account is in
  another contract. It ends with `NOT_FOUND` now: without a contract name it
  acts on `TAB_CONTRACT_ID` alone.

`COUNT_LIMIT`, or an error of Convex about a read limit, means that there are
more rows than one transaction can read. The message names the table. No number
is given: the counts are unknown, not zero, and a second call fails in the same
way. Leave settlement off. Count the rows of that table by the same rules in a
private export of the deployment, or roll back ("Before a rollback").

## Review a checked add

Use the private Convex dashboard on the approved testnet deployment. Leave
new adds switched off during rollout. Keep request IDs, transaction hashes
and results out of public issues and logs.

1. Read `windowCounts:funding` with `{}`. A parked check or one open for
   15 minutes trips the hourly check until acknowledged. `open` includes
   acknowledged checks. `parked` and `overdue` count outstanding alerts
   and can overlap. A capped count is incomplete. Look for
   `FUNDING_OVERDUE`, `FUNDING_SCOPE`, `FUNDING_EPOCH`, `FUNDING_OVERFLOW`,
   `FUNDING_EVIDENCE`, `FUNDING_DAMAGED` and `FUNDING_CONFLICT` in the private logs.
2. Run `sponsorStore:listFundingReviews` with
   `{"list":"parked","cursor":null}`, then `{"list":"conflict","cursor":null}`.
   Follow each returned cursor on its own list until `complete` is true,
   even after an empty page. The first list continues from parked requests
   to ordinary overdue checks. Parked conflicts appear once with both reasons.
   The second finds the remaining conflicts, even on closed receipts.
   Check `needsAttention` on each row to find the ones behind the alert.
   Repeat both reads after changes. Zero overdue checks cannot clear a dispute.
3. Run `sponsor:reviewFunding` with `{"requestId":"<request ID>"}`. This is
   read-only. Check the preview against the original request and ledger.
   `added` requires the indexed deposit and all reviewed effects.
   `not-added` requires complete coverage through the approval deadline.
   `resume-fee` returns the pending fee to the worker. Only the worker
   can book a fee. A receipt may be complete while its fee is still open.
4. For `checking`, leave the request with the worker. For `changed`, start
   again at the lists. For `unproven`, investigate the missing evidence.
   Stop if there is no plan. An `unproven` preview with an `acknowledged`
   plan lets a person record that the outcome cannot be established.
   Ordinary overdue checks require evidence that the node has lost the
   original ledger range. A slow answer alone cannot justify acknowledgement.
5. Only after a person approves that exact result, run the **same action**
   with the same request ID and the entire returned `plan` object as
   `approve`. It repeats the checks. `applied` records one decision in
   that request’s `funding.history`, or in `fundingDamageHistory` only if
   the entire funding object is missing. It never signs, sends or credits money.
   Check the history, both lists and the counts again. If the reply was lost or says
   `check-history`, inspect the history before doing anything else. The
   eighth entry fills the history. Further reviews require investigation.

An acknowledgement keeps any dispute and blocks a second add while the
reader's outcome is open. The request stays listed for review. The worker
keeps the fee reservation until it proves a charge. It then replaces the
reservation with the actual cost once, on the original day, even for a
failed transaction. Booking that cost alone does not raise an alert or
decide the reader's outcome. A new conflict or park reason raises the alert
again. Review new evidence on the same request.

Before reading network evidence the worker and the review check the node's
own testnet passphrase. A wrong, missing or failed answer stops that read.
It proves nothing and does not park the request. A damaged or disputed
record can be unprovable locally without a network call. Never substitute
another network or ask for a second wallet approval to resolve uncertainty.
Mainnet requires independent replay from a second source before any decision.

After the first acknowledgement, a plain revert to an earlier version
without review support is unsafe. Keep the schema for `funding.history`,
`fundingDamageHistory`, their stored decisions and reasons, and
`fundingParked: "evidence"`. Preserve the worker's hold on the reader's
outcome. Convex refuses a push that omits stored history and can print
whole rows on refusal. Use only
`scripts/deploy/filtered.sh` for any such push.

## Testnet reset

Detection: the ledger sequence dropped below the highest ledger recorded for
the set, and the contract instances are gone. The indexer stops with
`RESET_DETECTED`.

1. Set `CHAIN_V2_ENABLED=false`.
2. Close the current `chainEpoch`: steps 4 and 5 do it. Unsettled tab receipts
   become `VOID_RESET`; the history keeps its labels.
3. Redeploy from the recorded commit:

   ```bash
   bun run contracts:redeploy-v2 --set integration --keys-dir <dir>            # detect and plan
   bun run contracts:redeploy-v2 --set integration --keys-dir <dir> --submit   # redeploy
   ```

   - The tool refuses unless the ledger sequence dropped. With the contracts
     still in place, archived entries need the restore tool instead. Missing
     instances without a ledger drop are not a reset: check the contract IDs,
     the RPC server and the TTL report.
   - If the redeploy stops after it has started, the old state is kept aside
     and the tool prints the deployment command that resumes from the new
     state. Run that command; it skips the steps already done.
   - It reuses the recorded commit, the reproducible build (rebuilt if the
     Wasm files changed), the constructor configuration and the set's keys,
     which Friendbot funds again. It keeps the old state as
     `deploy-state.before-reset-<date>.json`.
   - It runs the deployment steps: upload, deploy, read-back verification,
     smoke flows and the evidence document
     ([v2-testnet-deployment.md](../contracts/v2-testnet-deployment.md)),
     which is regenerated for the set. Commit the updated document.
   - Contract IDs come from the deployer key and a salt per set, contract and
     commit, so the same keys and commit give the same IDs after a reset.

4. Set the new values on the set's Convex deployment and start a new epoch:
   `INDEXER_START_LEDGER` (printed by the tool), a new `CHAIN_EPOCH`, and the
   contract IDs if they changed. The epoch must change even when the IDs did
   not. For the integration set, the deployment tool's `convex-env` step sets
   the values it owns; the owner sets the live set's values.
5. Void the old epoch, once step 4 has set the new one. The function refuses the
   current epoch (`TAB_EPOCH_CURRENT`):

   ```bash
   bunx convex run tabs:voidResetEpoch '{"chainEpoch":"<old epoch>"}'
   ```

   Each call closes up to 100 pairs, with at most 100 tips together (a pair
   with more goes alone). Repeat it until `more` is `false`. The unpaid receipts
   of the old epoch become `VOID_RESET` and leave the writers' "on its way"
   amounts.

6. Run the TTL extension within 3 days.
7. Prompt authors to enable tips again.

## Tab tips not ready

Opening a tab, topping up and tab tips are offered only while the
deployment is ready for them (`convex/lib/chain/tabReadiness.ts`). While it
is not, readers see "Quick tips are unavailable right now" before they try,
and the server refuses those operations with `TAB_NOT_READY`. The clock
limit below is applied by the screens too, with their own clock: the tip
bar says "Tipping is paused" and Add money says adding is paused.
Closing a tab,
withdrawing and revoking a key are never refused for readiness. Wallet tips
(direct, passage and batch) do not depend on it.

The public reads, `chain/config:getChainConfig` and `/api/health`, show one
boolean, `tabReady`. It does not include `CHAIN_V2_ENABLED`, so it can be
read before the switch-on. The cause is shown only on `/ops/chain` ("Tab
tips") and from the command line (owner credentials):

```bash
bunx convex run chain/tabReadiness:read '{}'
```

The hourly config refresh logs one line per cause while `CHAIN_V2_ENABLED`
is on, with the code `TAB_NOT_READY_<CAUSE>`. No line or result holds a
secret or says what a secret contains.

| Cause                 | Means                                                                                                                                                                                    | Fix                                                                                                                                                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settlement_off`      | `SETTLEMENT_ENABLED` is not `true`                                                                                                                                                       | Set it, if settlement is meant to run                                                                                                                                                                     |
| `config_missing`      | No cached chain config for this epoch and Tab contract, or it lacks the acceptor keys, the settler role holders or the pause state, or the last two hourly refreshes failed to read them | Run `bunx convex run chain/config:refreshChainConfig '{}'` and read its `errors`; check `TAB_CONTRACT_ID` and `CHAIN_EPOCH`                                                                               |
| `paused`              | The Tab contract is paused                                                                                                                                                               | Unpause after the incident ([Roles, pause and unpause](#roles-pause-and-unpause)), then refresh the config                                                                                                |
| `settler_unset`       | `TAB_SETTLER_SECRET` is empty                                                                                                                                                            | Save the settler secret for this contract set                                                                                                                                                             |
| `settler_malformed`   | `TAB_SETTLER_SECRET` is not a Stellar secret seed (`S…`)                                                                                                                                 | Save it again from the key directory, with no quotes or extra characters                                                                                                                                  |
| `settler_not_listed`  | The settler key does not hold the Tab's `settler` role                                                                                                                                   | Check the roles report; grant the role to this key, or save the key that holds it; then refresh the config                                                                                                |
| `acceptor_unset`      | `TAB_ACCEPTOR_SECRET` is empty                                                                                                                                                           | Save the acceptor secret for this contract set                                                                                                                                                            |
| `acceptor_malformed`  | `TAB_ACCEPTOR_SECRET` is not an `S…` seed or 64 hex characters                                                                                                                           | Save it again; `chain/config:checkAcceptor` reports the same result with the derived public key                                                                                                           |
| `acceptor_not_listed` | The acceptor key is not one of the Tab's acceptor keys                                                                                                                                   | Save the key the Tab lists, or rotate by the documented procedure ([05-flows-and-admin.md, section 5.11](../architecture/v2/05-flows-and-admin.md#511-roles-and-administration)); then refresh the config |
| `token_mismatch`      | The Tab's own `config().token` (`tabTokenContractId` on the cached config) is not `TOKEN_CONTRACT_ID`: tips would be priced in one token and paid in another                             | Check which token the Tab was deployed with; set `TOKEN_CONTRACT_ID` to it, or point `TAB_CONTRACT_ID` at the Tab that holds the intended token; then refresh the config                                  |

A corrected secret counts at the next read, with no deploy: secrets are read
from the environment each time. Role holders, acceptor keys and the pause
state come from the hourly config refresh; run it after a chain change.

The reads above answer from the stored state and do not look at the clock.
Opening a tab, topping up and tab tips (at prepare and at acceptance) also
refuse when the Tab's state was last read whole more than 135 minutes ago
(two hourly refreshes and a quarter of an hour), so a state stops counting
if the refresh has stopped. With the refresh stopped, **every tab tip stops
135 minutes after the last whole read.** Then `tabReady` can still read
`true`: the reads do not look at the clock. The balance read
(`balance:session`) gives the screens `tabStateReadAt` and the limit
(`tabStateMaxSilenceMs`), and the screens stop offering tips and top-ups by
their own clock. `/ops/chain` shows "Tab state read" with the latest time
tips stop (`tabStateStopsAt` from `chain/tabReadiness:read`), flagged once
it has passed. The limit counts from `tabStateReadAt`, the last whole read of the
Tab. `refreshedAt` can be later, because a refresh whose Tab reads failed
still moves it.

The check `watch tab state age` runs every 15 minutes while
`CHAIN_V2_ENABLED` is on. It writes nothing and logs only codes and times,
never a secret:

- `TAB_STATE_READ_LATE`: the state still counts but was read more than 90
  minutes ago, so refreshes are failing. Tips still go through. It gives
  `stopsAt`, the latest time tab tips stop unless a refresh reads the Tab
  whole first. They can stop sooner: at the second failed refresh, the
  stored-time rule already refuses (`config_missing`). Treat it as a
  warning.
- `TAB_NOT_READY_<CAUSE>` with `"source":"watch"`: tab tips are stopped
  for that cause, one line per cause. When refreshes run but their Tab
  reads fail, this is `TAB_NOT_READY_CONFIG_MISSING`, about 120 minutes
  after the last whole read.
- `TAB_NOT_READY_STATE_STALE`: the clock limit alone stops tab features
  (the refreshes stopped altogether). The check logs it (`"source":"watch"`)
  whether or not a reader tries anything, and each refused operation logs it
  once (no `source`). It gives `tabStateReadAt`, `refreshedAt`, the age and
  the limit in milliseconds.

**Alert on every code that starts with `TAB_NOT_READY_`**: all tab tips are
stopped. Treat `TAB_STATE_READ_LATE` as a warning.

If you see any of them:

1. Run the refresh and read its result:
   `bunx convex run chain/config:refreshChainConfig '{}'`. `errors` lists the
   reads that failed. `stored` is `false` when another refresh that began
   later was stored first; then run it again.
2. Read `bunx convex run chain/tabReadiness:read '{}'`: `tabStateReadAt` is
   now recent when the refresh read the Tab whole and was stored.
3. If the line comes back, check that the hourly `refresh chain config` cron
   is listed and running (Convex dashboard, **Schedules**), and that the RPC
   endpoint answers.

Two refreshes can overlap, the hourly one and one run by hand. They are
ordered by when each began its reads: one that began earlier never replaces
one that began later, whichever is stored last. `refreshedAt` is that
beginning. One part of the earlier one can still count. If it read the Tab
whole, and the stored row's Tab state is older than that read (the later
refresh failed its Tab reads), its Tab state is combined into the row on the
careful side: paused if either says so, and only the acceptor keys and
settler role holders that both list. The refresh then reports
`stored: false, tabStateMerged: true`. If that leaves tab tips not ready by
mistake, the next refresh that reads the Tab whole corrects it.

Do not switch `CHAIN_V2_ENABLED` on to "try" a fix: while readiness is false
the switch turns on no tab feature, and wallet tips are already available.

## Roles, pause and unpause

Report (read-only): admin, pause state and role holders of each contract,
compared with the keys recorded at deployment.

```bash
bun run contracts:roles-v2 --set integration --keys-dir <dir>
```

Exit code 4 means a difference from the deployment, including a paused
contract.

Actions are dry runs unless `--submit` is given, and skip work already in
place:

| Action                     | Command options                                               | Signer     |
| -------------------------- | ------------------------------------------------------------- | ---------- |
| Pause (incident)           | `--action pause --contracts core,tab,nft`                     | `pauser`   |
| Unpause                    | `--action unpause --contracts core`                           | admin      |
| Grant a role               | `--action grant --role settler --account G… --contracts tab`  | admin      |
| Revoke a role              | `--action revoke --role settler --account G… --contracts tab` | admin      |
| Grant or revoke `upgrader` | `--action grant --role upgrader --account G…`                 | `upgrader` |

- Pause never blocks settlement, claims or exits.
- The tool refuses to revoke the last `upgrader`, because only an upgrader can
  grant the role.
- Settler rotation: grant `settler` to the new key, update the Convex env,
  revoke the old key, confirm one settlement with the new key.
- After a role change, run the TTL extension within 3 days: new role
  entries get the network minimum TTL (7 days on testnet).

## Sponsor send stop and backup passkey rollback

`SPONSOR_SEND_STOP` is the emergency kill switch for every transaction paid by
the fee sponsor account.

- **Absent or anything other than `true`:** no change from normal behaviour.
- **Set to `true`:** stops every new sponsored send and every resend before
  signing or submission, including balance calls, passkey account deploys,
  article registrations, backup passkey adds, 90-day backup rent extensions,
  and recovery removals (both new and already-claimed resends). Checked in
  `sponsorConfig()`, in `sponsorStore.markSigned` right before signing, and in
  every backup claim, resend, and send helper. Public offers
  (`passkeyTipAvailable`, `passkeyWriterAvailability.turnOnTips`, and
  `practiceOffer`) immediately report unavailable. Clients receive
  `SPONSOR_SENDING_STOPPED` with "Sponsored calls are paused for now."
- **What still continues while `SPONSOR_SEND_STOP=true`:**
  - Read-only chain checks, transaction status probes, fee booking, and daily
    alerts (`reconcileBackupAddAction`, `reconcileBackupRemovalAction`,
    `reconcileDriftAction`, `followUpBackupOp` read path,
    `recordDailyBackupAlerts`).
  - Reopening an account whose unlanded removal passed its signature expiry
    ledger (zero transactions sent).
  - Practice treasury grants and normal tab settlement (paid by the treasury or
    settler, not the fee sponsor), though newcomer first-tip offers stay hidden
    because deploying new passkey accounts is paused.
  - Transactions already accepted by Stellar RPC before the variable was set
    cannot be recalled; their outcomes are still read and booked.
  - Accounts with at least one landed removal in an unfinished recovery stay
    closed until the stop is lifted and recovery completes.

**Backup passkey switch-on steps and rollback floor:**

1. **Rollback floor (read before switching `PASSKEY_BACKUP` on):** once
   `PASSKEY_BACKUP=true` is enabled for any live account, this backup-passkey
   internal pass is the rollback floor — never roll the backend back to an
   older release (including `7805d74ff` or earlier). On older backend code, a
   quarantined passkey can still look up `passkeyCredentials` to sign in and
   pre-cut tab keys are still accepted because older code ignores
   `passkeyAccountGuards` and `passkeySigners`. To stop backup activity after
   switch-on, keep the backend at or above this pass and unset `PASSKEY_BACKUP`
   or set `SPONSOR_SEND_STOP=true`.
2. While `PASSKEY_BACKUP` has never been switched on and zero accounts have
   backup passkey rows, rolling back to the release before the seven dedicated
   backup tables is safe (no fields were added to existing tables).
3. **Backup passkey fee limits on Stellar testnet (up to 13 GB ledger state):**
   add cap **0.5 test XLM** (`BACKUP_ADD_MAX_FEE_STROOPS`), 90-day rent cap
   **2.5 test XLM** (`BACKUP_RENT_MAX_FEE_STROOPS`), daily add + rent pool
   **10 test XLM** (`BACKUP_ADD_POOL_DAILY_STROOPS`, 4 adds/user/day), recovery
   removal/end-date cap **1.0 test XLM** (`BACKUP_RECOVERY_MAX_FEE_STROOPS`),
   and daily recovery pool **10 test XLM**
   (`BACKUP_RECOVERY_POOL_DAILY_STROOPS`, 16 removals/signer/day). At most,
   adding a backup passkey costs **3.0 test XLM** (0.5 add + 2.5 rent) and needs
   at least **23 test XLM** on the sponsor account (20 floor + 3.0); a recovery
   removal or end-date step costs at most **1.0 test XLM** and needs at least
   **6 test XLM** for one step (5 floor + 1.0, up to 15 test XLM when
   pre-reserving the full 10 test XLM recovery pool).

## Rehearsal on a local network

Each tool also runs against a Stellar Quickstart standalone network, with
`QUILLTIP_NETWORK_GUARD_OPT_IN=local`, `NEXT_PUBLIC_STELLAR_NETWORK=LOCAL`, an
RPC URL on `localhost` and the passphrase `Standalone Network ; February 2017`.
The backfill tool then needs a local Convex backend
(`CONVEX_DEPLOYMENT=local:…` or `anonymous:…`). Deploy a local set first with
the deployment tool and a key directory of its own.
