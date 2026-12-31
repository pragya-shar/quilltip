# Deployment

Deploy only within an authorized release task. First review the diff and
verification results, confirm the target account/project/backend/network, and
check environment configuration. A pushed commit, successful build, and deployed
backend are separate results.

## Release

`main` is the only trunk. quilltip.me builds from it on Vercel and uses the
Convex deployment `tacit-salmon-216` on Stellar testnet.

1. Land each change on `main` by pull request. The checks `Required` and
   `PR Hygiene Required` must pass. Vercel does not wait for them: merge only
   a green PR.
2. Merge. The Vercel Production build of `main` builds the site and pushes
   the Convex functions and schema to `tacit-salmon-216` in the same build
   (see [the backend push in the build](#the-backend-push-in-the-build)).
   Vercel promotes the new site only when both succeed. Release only this
   way: never promote a preview and never run `vercel --prod`
   ([why](#where-the-keys-trust-ends)).
3. Check that `GET /api/health` on `https://www.quilltip.me` names the
   commit, `tacit-salmon-216` and `TESTNET`. The
   [hourly production check](#hourly-production-check) does the same.

Nobody acts by hand in the normal case. Until `CONVEX_DEPLOY_KEY` is set
for Production, the build skips the push and a person runs the
[backend release push](#convex) after a release that changes `convex/`.

The backend goes live shortly before Vercel promotes the new site,
and open tabs keep the earlier site for longer. In that time the old site
calls the new functions. Change a public function in two releases: add the
new shape first, and remove the old one in a later release.

To undo a release, revert the commit on `main` and merge: the build pushes
the reverted backend and the reverted site together. Vercel's Instant
Rollback restores the site only, not the backend, and stops automatic
promotion until someone undoes it: while it holds, a merge to `main` still
pushes the backend but does not promote its site. Undo the rollback before
the next merge. A revert does not restore data: see
[what a revert leaves in place](#what-a-revert-leaves-in-place), and take a
snapshot before a risky data change ([restore a snapshot](#restore-a-snapshot)).

### What a revert leaves in place

A revert changes code. It does not change:

- rows the newer code wrote, and values in fields the newer schema added;
- the deployment's settings, switches included;
- scheduled functions already queued: a queued job runs the reverted code
  with the arguments the newer code gave it. If the reverted code does not
  accept those arguments, the job fails and the deployment's log shows them;
- contract state on Stellar.

A revert cannot push when the release it undoes added a field, or widened a
value, and rows already hold it. Convex checks every stored row against the
pushed schema, and a row that holds a field the older schema does not name
fails that check: the build ends `PUSH_FAILED`, the site is not promoted, and
building the commit again fails the same way. The undo is then a forward
change that reverts the behavior and keeps the schema lines.

Once a checked add has `funding.history`, keep that field and its stored
values in the `sponsoredCalls` schema through rollback. Also retain
`fundingDamageHistory` on damaged records and the `evidence` park reason.
Preserve the worker's hold on acknowledged adds. Convex refuses a push that
cannot read stored history. A refusal can print whole payment rows. Only
push through `scripts/deploy/filtered.sh`, including during rollback.

To keep a plain revert possible, add a new field as optional in one release,
and write it in a later release: a revert of the later release then keeps
the field in the schema. Make a field required, or remove an old field, only
in a release after that. An optional field also lets the forward change keep
the schema line while older code writes rows without it.

Not rehearsed: a revert through the build push, a revert that ends
`PUSH_FAILED`, and Vercel's Instant Rollback.

### Restore a snapshot

Rehearsed on a local backend only, on 2026-12-20 with Convex CLI 1.48.0,
without the switches of step 2 and without the chain of step 7. The live
deployment has no restore on record.

Take a snapshot with `convex export --include-file-storage --path <file>`.
Without that option it holds no stored files (covers, avatars, pictures in
articles). A snapshot holds every table, account rows with password hashes
and sessions included: keep it out of the repository and off shared
machines. It holds no deployment settings and no scheduled functions. Check
that the file's `_storage/` folder holds files. With it, record its size and
SHA-256, the commit of the last push in the Convex deploy history (each push
names its commit), and the names (not the values) of the deployment's
settings. After a failed or partial push that commit is not the head of
`main`.

To bring one back:

1. Check out the snapshot's commit, so that the schema matches its rows.
2. Turn off `SETTLEMENT_ENABLED` ([payments settings](SETUP.md#payments-v2))
   and every other switch that lets the backend sign or send a transaction,
   and let running jobs end. Jobs queued on the deployment stay queued and
   run on the restored data.
3. Export the damaged state first, the same way, and record its size and
   SHA-256 too.
4. Push the functions and schema of the commit from step 1. If this push
   fails, stop and change no row by hand: the damaged rows do not match the
   snapshot's schema, and that case was not rehearsed. Until step 5 ends,
   the site runs these functions on the damaged data; whether to hold the
   site for that time was not rehearsed either.
5. Run `convex import --replace-all <file>` at a private terminal, never in
   CI or a shared log, and without `-y`: read the change summary before you
   confirm. When a row does not match the schema, the import stops, changes
   nothing, and prints that whole row. On an error, change nothing by hand:
   push the schema that matches the snapshot and run this step again.
6. Compare the row count of each table with the snapshot's, and open one
   cover, one picture in an article and one avatar.
7. Compare balances with the Tab contract and let the indexer catch up.
   Then turn the switches on again, one at a time.

In the rehearsal every row, document id, creation time and stored file came
back exactly: with `--replace` on a damaged backend, and with
`--replace-all` on an empty one and on one that already held the data. Each
failed import left the data unchanged. Everything written after the snapshot
is lost. Prefer the same deployment. On a new one the data is complete, but
the settings and the scheduled functions are missing, picture addresses
stored in rows still name the old deployment, and the site must be built
against it. Sign-in there needs the signing key: with the key copied, the
old refresh tokens worked again in the rehearsal; old access tokens did not.

Not rehearsed: a snapshot the size of the live deployment's, and the chain
side of a restore (the settler and the indexer acting on a state older than
the contract's). No tool in this repository imports data. The
[testnet guard](SETUP.md#testnet-guard) counts an import as deploy work and
refuses deploy work on a live deployment. Its one opening,
`QUILLTIP_SITE_BACKEND_DEPLOY` for `tacit-salmon-216`, is for
`bun run deploy:backend` only, which pushes and does not import. A restore
of `tacit-salmon-216` is decided and run by the repository owners when it is
needed.

### The backend push in the build

[vercel.json](../vercel.json) runs
[scripts/deploy/build-push.ts](../scripts/deploy/build-push.ts) twice:
`check` before `next build` and `push` after it. It acts only in a Vercel
Production build of `main`; every other build prints one skip line.

Two Production settings control it:

- `CONVEX_DEPLOY_KEY`: a deploy key for `tacit-salmon-216` with only
  `deployment:deploy` enabled, marked Sensitive. It must be the development
  type for that deployment: it starts with `dev:tacit-salmon-216|`. The
  network guard refuses a production-type key (`prod:`), which fails every
  Production build. Without a key the push is skipped with one line and
  the build passes.
- `QUILLTIP_BACKEND_PUSH=required`: a missing key then fails the build. Set
  it once the key works. Any other value fails the build.

Before it pushes, each step requires that the key names the same deployment
as `NEXT_PUBLIC_CONVEX_URL`, that the deployment is `tacit-salmon-216`
(`upbeat-mockingbird-579` is refused for every push), that the network
guard passes, that the output filter passes a self-test in the build
image, and that the build's commit is the head of `main` on GitHub.
The push step reads the head again just before it pushes, so a redeploy of
an older commit fails and pushes nothing. When GitHub does not answer, the
build fails and nothing is pushed; build again later. The head comes from
GitHub's git endpoint first and its REST API second; the REST API caches
answers for up to 60 seconds and allows 60 requests an hour per address,
and build machines share addresses.

A `CONVEX_DEPLOYMENT` value in the build must name the key's deployment
(`type:name`, a bare name, or either with a `#` comment), or the build
fails with `DEPLOYMENT_VAR_MISMATCH`. It is then left out of the guard's
and the CLI's environment, so the key alone picks the target. The value
is never printed.

The install step and `next build` run without `CONVEX_DEPLOY_KEY`
(`env -u` in [vercel.json](../vercel.json)). Vercel documents no
build-only scope for an environment variable: a Production variable is
also given to the Production functions at runtime. No application code
reads the key.

The CLI gets a listed set of variables only (`PATH`, `TMPDIR`, the key,
and the URL the filter checks) and an empty `HOME`, not the whole build
environment. It runs in a process group of its own; the self-test fails
when the image does not give it one. When the build stops the script
(SIGTERM, SIGINT or SIGHUP), the script kills that group before it exits.

The push runs `convex deploy` through `scripts/deploy/filtered.sh`: the
build log shows fixed labels and counts only, never the CLI's own output.
It succeeds only with exit 0 and the CLI's "Deployed Convex functions to"
line naming `https://tacit-salmon-216.convex.cloud`. Otherwise the build
fails, Vercel keeps the earlier site, and the last line names what
happened:

| Label                   | Backend                   | Next step                                                                                                                                                                                                                                                                            |
| ----------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PUSH_FAILED`           | may or may not have moved | No success line. A failure while the push finishes can leave the new backend live. Read the deploy history in the Convex dashboard, then build the commit again. If the build undoes a release and fails again, see [what a revert leaves in place](#what-a-revert-leaves-in-place). |
| `PUSH_PROMPTED`         | keeps its last push       | The CLI asked a question, for example for a new index on a large table; it asks before a push starts. Stage the change by hand.                                                                                                                                                      |
| `PUSH_TIMEOUT`          | may or may not have moved | The push ran past 20 minutes and was stopped. Read the deploy history in the Convex dashboard.                                                                                                                                                                                       |
| `PUSHED_ELSEWHERE`      | another deployment moved  | Stop releases and check which deployment the key opens.                                                                                                                                                                                                                              |
| `PUSHED_FILTER_STOPPED` | the new backend is live   | The old site still serves it. Build the commit again; if it stops again, revert on `main` and merge.                                                                                                                                                                                 |
| `stopped by <signal>`   | may or may not have moved | The build stopped the script (SIGTERM, SIGINT or SIGHUP), and the script killed the push. Read the deploy history, then build the newest commit of `main` again.                                                                                                                     |

The push names its commit in the Convex deploy history (`--message`
with the full commit id), so the history shows which commit each push
came from.

A stop the script cannot see leaves the push running: a SIGKILL of the
script, or a stop signal that reaches only the build shell. Then
`filtered.sh`, the Convex CLI and its children run on until they end,
and the build log shows nothing about it. A cancelled build's push can
therefore land after the cancel, even after a newer build has pushed.
The deploy history shows such a push with its commit. If it is not the
newest commit of `main`, build the newest commit again.

If the filter's self-test fails on Vercel's image, every Production build
fails with `FILTER_UNAVAILABLE` while the key is set. To get the release
path back, delete `CONVEX_DEPLOY_KEY` (and `QUILLTIP_BACKEND_PUSH`): the
build then skips the push again.

The check step prints `build-push: filter tools: present` or
`build-push: filter tools: missing <count>` in every build, previews
included. The line never fails a build.

#### Where the key's trust ends

The key is as safe as the people who can run code in a Production build:

- members of the Vercel team, who can read and change its settings; and
- anyone who can push to `main`.

A preview promoted to Production, or a Production deploy from a local
folder (`vercel --prod`), also runs its code with the key. Release only by
a merge to `main`: never promote a preview, and never run `vercel --prod`.

#### Build queue

Set Settings, Build and Deployment, On-Demand Concurrent Builds, to "Run up
to one build per branch", so two builds of `main` never push at once. The
project API sets the same value (`resourceConfig.buildQueue`); the Vercel
CLI has no command for it. Never use "Start Building Now" on a build of
`main`: it skips the queue.

## Frontend

[Vercel configuration](../vercel.json) defines the build/install commands, region,
and headers. Inspect it and the linked Vercel project
rather than relying on a copied settings list. A Git push may trigger Vercel's
connected deployment; inspect the resulting deployment and real app flow.

`GET /api/health` reports the build commit, deployment environment, Stellar
network, and Convex reachability. It returns 200 when the backend answers and 503
otherwise. Use it to confirm which commit a deployment serves.

### Hourly production check

[production-check.yml](../.github/workflows/production-check.yml) runs every
hour at 17 past, and on demand from `main`. GitHub may start a scheduled run
late or skip it when its runners are busy. It reads public data only and
needs no secret. It fails when:

- `GET /api/health` is not production on testnet with the backend
  `tacit-salmon-216`, or does not name the head of `main` more than 30 minutes
  after that commit, or answers `tabReady: false` (tab tips cannot be
  offered; an unknown `null` passes);
- `GET /api/health` reports `needsAttention: true`, for one of three causes.
  Check `windowCounts:funding`, `windowCounts:tips`, and `windowCounts:read`
  (`backup`).
  A parked or overdue testnet add awaits review: follow
  [Review a checked add](operations/chain-runbook.md#review-a-checked-add).
  Acknowledged checks stay open and listed. A new conflict or park reason
  raises the alert again.
  An accepted tip is at risk or was set aside: follow
  [Tips that need a person](operations/chain-runbook.md#tips-that-need-a-person).
  A backup passkey alert (`retry_over_3`, `recovery_over_24h`,
  `rent_under_14d_switch_off`) is unacknowledged, a backup fee refusal occurred
  on Stellar testnet within the last 24 hours, or the alert scan hit its cap:
  inspect `windowCounts:read`, take its `at` timestamp, and acknowledge with
  `npx convex run passkeyBackupStore:acknowledgeBackupAlerts '{"seenAt": <at>}'`.
  A repeat raises the alert again; alerts arriving after `seenAt` stay open.
  A failed or capped funding/tip read can return `null`. Check the private
  lists even after a passing run, since a closed receipt can still have a fee
  dispute.
- `GET /api/health` answers `jobsLook: false`: for more than 20 minutes the
  look that starts the timed jobs each minute (`idleLook:look`) has not run to
  its end, or could not ask one of the jobs whether it has work. Each of those
  jobs also starts on its own every 10 or 30 minutes, so their work is late,
  not lost. Follow
  [When the look stopped](operations/chain-runbook.md#when-the-look-stopped).
  The check waits 90 seconds and asks again before it believes a `false`:
  after the release that brought this field, the first look can be a minute
  away. An unknown `null` passes, also from a backend without the field;
- once the site serves the head of `main`, `GET /api/practice/first` fails
  to return HTTP 200 with the JSON boolean `true`. This checks the trusted
  caller header and agreement on the passkey gate secret without a grant,
  challenge or account lookup. It cannot verify available funds.
- the public practice offer (`practiceOffer:offer`, the query the signed-out
  first-tip sheet calls) answers `none` or `save`: newcomers get no practice
  money now. `save` means that the network's fee is too high for a first gift.
  [Practice money](operations/practice-money.md#the-signed-out-offer) lists
  what makes it `none`, a used-up budget among them. The check prints only
  what the offer answers, so no figure about the treasury; or
- the instance or code entry of the Core, Tab or NFT contract expires within 21
  days, or the code of the passkey accounts, or the instance or code of their
  verifier. The routine extension acts below 30 days, so it comes first. The
  contract ids and the passkey values come from the
  [deployment record](contracts/v3-testnet-deployment.md), so update that record
  when the site moves to another contract. A value that the record does not
  name, or that the network does not answer, is not known, and the check fails.

Run it locally with `bun --no-env-file scripts/production-check/run.ts`.

Who is told: both collaborators, `pragya-shar` and `0xbhvn`. When the check
does not pass on `main`, the workflow's `alert` job opens a public issue titled
"Production check is failing" with the label `production-check`, the job's
name and the run link, and assigns both; GitHub sends each of them an
assignment notice. While that issue is open, each later run that does not pass
adds a comment with its run link instead of a second issue. The next passing
run on `main` comments with its run link and closes the issue. The issue holds
no value from the check's output: the run log has the details.

"Does not pass" means the check job failed or was cancelled; a skipped job
counts for nothing. GitHub cancels a job that runs past its `timeout-minutes`
(10 here), so a site or RPC that hangs is reported too. When a person cancels
a run, GitHub keeps a job whose `if` still holds, and the alert job's `if`
starts with `always()`: cancelling a run on `main` while the check runs can
also open or comment on the issue.

A drill proves that the notice arrives without touching production. Run
`gh workflow run production-check.yml --ref <branch> -f drill=true`, from a
branch that has this workflow or from `main`. A drill skips the check, runs one
step that prints `drill` and fails, and reads nothing: no site, no backend, no
RPC. Its alert goes to a separate issue, "[drill] Production check is failing",
with the label `production-check-drill`, so a drill never comments on or closes
the real issue, and a real pass never closes a drill issue. Close a drill
issue by hand once both collaborators have seen the notice.

A run that never starts tells nobody. GitHub may skip a scheduled run, and
nothing notices a missing one: in practice the check has run every 3 to 6
hours, not every hour.

### Previews

Set `NEXT_PUBLIC_CONVEX_URL` separately for Production and Preview. The public
backend URL is fixed when Next.js builds the app. A preview must use a
non-production backend and the matching testnet contract settings. The build
guard refuses `tacit-salmon-216` (the site's backend) and
`upbeat-mockingbird-579` for a preview.

The Vercel build command sets a marker even when system variables are hidden,
and `next.config.ts` requires a recognized `VERCEL_ENV` after trimming and
ignoring case when the marker or Vercel deployment metadata is present.
`preview` runs the backend guard, `production` and `development` skip it,
and local or CI builds without a Vercel signal keep their existing behavior.

Preview builds require the deployment's own HTTPS host, `<name>.convex.cloud`
or `<name>.convex.site`, without credentials or a custom port. The data
client normally uses the `.convex.cloud` URL. Custom aliases are refused
because the check cannot identify their deployment.

The shared production denylist blocks released names. To add entries, set
`QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS` to a comma-separated list of bare
deployment names. URLs, prefixed references and empty items make the build
fail. Omit the variable when there are no extra names.

Update the Preview settings before enabling the build guard. Verify a new
preview with `GET /api/health`. Its `environment` should be `preview` and its
`backendDeployment` should name the intended test backend. The field reports
the configured name even when the backend is unreachable, and labels other
targets `local`, `other`, or `unset`. Older previews retain their build-time
URLs. Protect or remove older previews built with the released backend.

`PERF_RUN_TOKEN` is test-only: never set it on a deployment. The read check
`perf:prefetch-reads` sets it for its own local app, and the server then sends
it on its public Convex reads (`lib/seo/publicQuery.ts`; see
[page load](performance/page-load.md#link-prefetches-and-backend-reads-630)).

For an authorized manual deployment, use the Vercel integration or current CLI
and confirm whether the target is preview or production. Keep the CLI current
with `npm i -g vercel@latest` (or `pnpm add -g vercel@latest`). Never commit tokens
or `.vercel` account linkage. Check protected previews through an authorized
session rather than weakening deployment protection.

### The token a balance tip moves

No setting is needed: the browser takes the network's native XLM asset
contract, committed per network in `lib/payments/tokenSetting.ts`, and signs a
balance tip only at the price the backend lists for that contract id.
`NEXT_PUBLIC_TOKEN_CONTRACT_ID` is an override for a Tab that moves another
token. Set, it must be a contract id (the build stops in `next.config.ts`
otherwise) and equal the backend's `TOKEN_CONTRACT_ID`; a different id refuses
every balance tip before it is signed.

## Convex

The Convex CLI selects the project's production deployment by default.
`tacit-salmon-216` and `upbeat-mockingbird-579` are live deployments
(`LIVE_CONVEX_DEPLOYMENTS` in `convex/lib/networkGuard.ts`): guarded tools
refuse them. Two paths push to the site's backend: the
[push in the build](#the-backend-push-in-the-build), and the backend
release push by hand:

```bash
CONVEX_DEPLOYMENT=dev:tacit-salmon-216 QUILLTIP_NETWORK_GUARD_OPT_IN=testnet \
  QUILLTIP_SITE_BACKEND_DEPLOY=tacit-salmon-216 \
  bun run deploy:backend /absolute/private/push-summary.txt
```

It refuses a checkout with uncommitted changes or a `HEAD` that is not on
`origin/main`, then runs the network guard. The guard accepts a live target
only when `QUILLTIP_SITE_BACKEND_DEPLOY` names `tacit-salmon-216` and every
Convex target is that deployment. It refuses `upbeat-mockingbird-579`, the
record of the earlier site, for every push. The push output goes only
through `scripts/deploy/filtered.sh`, which prints fixed labels and counts
and stops on anything shaped like an address, a key or a row. Add `--check`
to run every check without pushing. Set the variables per command, never in
a file.

The reading-room writer/title index backfills automatically after the Convex
functions are deployed. The internal `readingRoomIndex:backfill` job checkpoints
each batch. The Reading Room scans published articles in bounded batches until
the state row reports `complete: true`, then uses the compact index. Check that
state and verify a narrow title search, a broad writer search, and pagination
against the intended backend after deploy. The job reads existing articles and
writes search metadata only.

When a deploy changes what the index stores (for example, names without
accents for Search), rebuild it once with one call to the internal
`readingRoomIndex:restartBackfill`: it sets the state row back to
`complete: false` with no cursor and schedules `readingRoomIndex:backfill`.
Do not patch the state row by hand. Until the backfill finishes, every reader
of the index sees it as incomplete: the Reading Room's writer and title search
at `/articles` falls back to bounded scans (`scanRequired`), and Search finds
writers by handle only and answers `incomplete: true` ("Search is not ready
yet." when it finds nothing). Check that the state row is `complete: true`
again, then that a name written with an accent is found by its plain spelling.

The frontend and Convex code negotiate support for cursor scans. Existing
frontend sessions continue to use the legacy search contract. New frontend
sessions enable bounded search when the backend advertises support.

Convex environment is separate from Vercel/local environment. On
`tacit-salmon-216`, `SITE_URL` is `https://www.quilltip.me`, `PASSKEY_RP_ID` is
`quilltip.me`, and `PASSKEY_ORIGINS` lists `https://www.quilltip.me` and
`https://quilltip.me`. A preview host that shares a backend with the site is
listed in `PASSKEY_PREVIEW_ORIGINS`: it is its own relying party, so a passkey
made there works only there. Change these only within an authorized release, with
`bunx convex env set` run through `scripts/deploy/filtered.sh`.

Use [setup](SETUP.md) for configuration responsibilities. Verify the frontend
points to the intended backend; align contract IDs and Stellar networks.

Article images, uploads, avatars and covers load only from the backend's own
file storage (`<CONVEX_CLOUD_URL>/api/storage/…`) and the listed hosts in
`lib/security/imageSources.ts`. The frontend reads that origin from
`NEXT_PUBLIC_CONVEX_URL`, so the two must name the same deployment origin; a
custom domain on one side hides every uploaded image. Run the image-host check
against the release's backend. Use the
[approved read setup](operations/chain-runbook.md#read-only-operations-on-the-live-deployment)
and save the report to a new private file:

```bash
CONVEX_DEPLOY_KEY="$LIVE_READ_KEY" QUILLTIP_LIVE_BACKEND_OPERATIONAL_APPROVAL=tacit-salmon-216 \
  QUILLTIP_LIVE_OUTPUT=/absolute/private/release-image-hosts.json \
  bun scripts/live-read.ts run articleImageHosts:countImageHosts
```

In the private report, check that `storageOrigin` equals the origin of the
frontend's `NEXT_PUBLIC_CONVEX_URL`. The report also counts the images readers
no longer see (`publishedRefused`) per host and the profile photos shown as
initials (`avatars`, `refused`).

### Balance tip limits

A reader's balance tip limits are set in dollars and converted to XLM at the
price each tip is quoted at:

- `TAB_TIP_MAX_CENTS`: the most one tip may be. Default `500` ($5).
- `TAB_DAILY_LIMIT_CENTS`: the most a reader's tips may add up to in a UTC
  day, counted in the tips' own cents. Default `2000` ($20).

Both take whole cents written as digits only, from `1` to `999999` (no
leading zero, no decimal point: `500`, not `500.0` or `$5`). Any other value
stops balance tips with `TAB_CONFIG_INVALID`.

`TAB_TIP_MAX` and `TAB_DAILY_LIMIT` (XLM base units) are guards against a
broken price. Their defaults are 100 XLM a tip and 400 XLM a day: $5 and $20
at $0.05 a Lumen. The dollar limits hold at any price down to $0.05. Below
it the guards bind, so a reader meets 100 XLM a tip and 400 XLM a day, and a
price read far too low cannot make a $5 tip more than 100 XLM.

A deployment that sets them to small values, such as the former 5 XLM and
20 XLM, keeps those as the limits a reader meets: at $0.1235 a Lumen the
largest tip is $0.61 and a day stops at $2.47, and the day's remainder shown
to the reader is wrong after a price move. Unset them, or set them to guard
values, when this version deploys.

A tip is priced only with a price younger than 30 minutes; with none, no new
tip is priced and the reads state no limits. A tip prepared before that is
still accepted within 5 minutes, at the price it was quoted at.

### Hold back new tips

`TAB_NEW_TIPS_PAUSED` on the backend refuses each new tip from a balance. Any
value but `false` does, so a typing fault stops tips and never lets one
through. Unset it, or set it to `false`, to end the pause.

What goes on: a tip that is prepared, signed or saved, a tip paid from a
wallet, the first practice money, top-ups, settlement and withdrawals. No tip
goes by itself once the pause ends; the reader presses again.

What a reader hears:

- A new tip: "Tipping is busy right now. You were not charged."
- The same passage or article and the same amount as a tip that was accepted
  or can still be: "Checking your earlier tip for this." This also meets a
  reader who wants to give the same tip a second time. They are not told that
  tips are held back, and can give it once the pause is over.
- A first tip that a signed-out reader wants to save for later: "Quilltip
  cannot save a tip right now. Nothing was sent." The account they made for
  it stays, and first practice money comes as before. A reader whose first tip
  waits or went out already hears that instead.

To see that it holds, press one tip from a balance that nobody gave before: it
is refused, and no tip is prepared. A release from before this setting ignores
it, so check again after a step back. Without a reader at hand, ask the backend
that runs now: `npx convex run tabs:newTipsPause` prints the time and whether a
new tip is held back, and writes nothing. A release that does not know this
command gives an error, which says nothing about the pause.

### Step back to a release without tip numbers

An older release does not know which request ids stand for one tip, and it does
not read that old pages were ended. On it a page that stood open could make the
same tip a second time. So new tips are held back for as long as it runs, and
no waiting time ends that.

Step back to the release directly before this one and no further, and to none
that does not know the pause: `git grep -c TAB_NEW_TIPS_PAUSED <commit> -- convex`
must name a file. Otherwise go forward with a repair.

Back:

1. Hold back new tips, as above, and see that `tabs:newTipsPause` answers
   `"paused": true`. From here on the pause stays on until step 8.
2. Run `tabs:checkWayBack` without arguments and write its answer down. If
   `silent` is not 0, or it gives no answer, this release may itself make a
   joined tip a second time: the pause then stays on, also after the way
   forward, until the cause is found. The step back is still allowed, for the
   older release makes no new tip either.
3. Push the older release, and ask `tabs:newTipsPause` again: that release
   answers now. If it does not say `"paused": true`, set `SETTLEMENT_ENABLED` to
   `false` at once. That stops each tip from a balance, signed ones too.

Forward:

4. Push the newer release and leave the pause on.
5. Before anything else, run `tabs:checkWayBack` with the time that step 2
   answered: `{"before": "<at>"}`. All of this must hold, or the pause stays on
   and nothing is renewed:
   - `paused` is `true`;
   - `cutoff` is the one from step 2;
   - `olderTips` has `count` 0, and `more` is `false`. Otherwise the pause did
     not hold all the time. An open page can then make such a tip a second time,
     also after the numbers are renewed, and no step here ends that;
   - in `joins`, `count` is not smaller than in step 2 and `newestAt` not
     earlier, `answered` is not smaller, `noTip` is not larger, and `silent`
     is 0.
6. If step 3 turned `SETTLEMENT_ENABLED` off, set it to `true` again.
7. Renew the tip numbers, as below, until it answers `"complete": true`.
8. End the pause and press one tip: it is one tip.

The check writes nothing, and names no reader, tip or amount. A join says that
two ids stand for one tip. The check counts the newest 1,000 and asks the newest
20 as a press does. `answered` found the tip, `noTip` has none yet, and a press
on a `silent` one would make a second tip. With `more` there are other joins,
and `count` does not show that one is lost. With `answered` 0 nothing but the
number of the joins was proven. `olderTips` counts what an older release began
since `before`: tips from a balance, and first tips that were saved. `cutoff`
says since when old pages are ended, and whether the rule refuses them.
`openPrepares` and `renewal` say what the renewal waits for, and whether it is
complete.

### Renew the tip numbers

An open page keeps the number that its next tip is compared with. An older
release changes no number when it takes a tip, so after one ran for a while, an
open page can hold a number that hides a tip. Renew the numbers once the newer
release runs again, and only then let new tips go on:

1. Hold back new tips, as above, from before the older release runs until the
   last step here.
2. Run `tabs:renewNumbers` with `{"apply": true}`, and again until it answers
   `"complete": true`. Wait for that word and for no clock. While a tip can
   still be accepted it writes nothing: `open` says how many there are, and
   `lastEndsAt` when the last of them ends. `more` means that a list was too
   long to read to its end; run it again a few minutes later. If `more` stays,
   tips from wallets fill the list: they go on during the pause. Unset
   `WALLET_TIPS_ENABLED`, wait for `complete`, and set it again. Until then a
   wallet can start no tip, and one that was started goes on. The writer's
   list of tips leaves wallet tips out, while the totals count them. A gap
   stays: a wallet tip that is added to the totals while the switch is off
   never gets its row in that list, also after the switch is on again. Write
   down both times: a tip whose `earningsAppliedAt` lies between them has no
   row.
3. End the pause.

Without `apply` it gives the same answer and never writes. A run after it is
complete changes nothing as a rule. It renews once more after a withdrawal
ended, because nothing says which release read that, where an older release
prepared or accepted a tip since, and where more tips were made since than it
reads. Without the pause it is refused with `TIPS_ARE_ON`.
Afterwards a page that stood open takes its new number by itself; a press from
before is refused once and not charged. A page of an earlier release sends no
new tip until it is loaded again. Its reader hears what stands in the next
section, also when the pages were not ended.

### End new tips from old pages

A page of a release from before the tip numbers names no number with a press,
so nothing says whether that press is from before another tab's tip. Once few
such pages stand open, end their new tips:

1. Run `tabs:endOldPages` without arguments. It writes nothing. `lastDay`
   counts the tips that pages prepared in the last day: `old` named no number,
   `new` named one. `more` means that there were more than it counts.
2. Run it with `{"ended": true}`. `since` says from when it holds. Another run
   keeps that time.

What goes on: a tip that such a page prepared, signed or saved, and one that it
saves later. A tip that has to be prepared anew does not: when it is not signed
in time, the page asks under a new id, and hears one of the first two answers
below.

What a reader on such a page hears:

- A new tip: "Tips on this article are not working. You were not charged." The
  page asks no more until it is loaded again, and then it is a newer one.
- The same passage or article and the same amount as a tip that was accepted
  or can still be: "Checking your earlier tip for this." There is no time limit
  on it: a second tip on purpose reads that too.
- A first tip: the first practice money comes, the tip does not.

`{"ended": false}` lets them tip again, until the numbers are renewed for the
first time. That is a decision of its own, for it brings back presses that
nothing compares. After a renewal it changes nothing for them: such a page
sends no new tip until it is loaded again. Do not clear it for a step back: an
older release does not read it and leaves it as it is, and so does the renewal
of the numbers. Hold back new tips for as long as that release runs.

## Soroban contracts

Contract deployment is a separate operation from deploying the web app/backend.
Check the affected crate with the commands in the
[workflow](workflow/repo-workflow.md), then use the installed Stellar CLI's
`contract build --help` and `contract deploy --help` for its supported artifact and
network options. Confirm signer, network, initialization, and resulting contract
ID before updating configuration. Record the deployment and check the relevant
wallet-to-ledger-to-Convex flow; see the
[testnet deployment record](contracts/v2-testnet-deployment.md).

### Rolling back live session checks

Keep the expanded schema throughout rollback. Older validators reject rows
with `sessionId` in `tabWithdrawals`, `sponsoredCalls` and `uploadTickets`.
Keep `tabPrepareOwners` and its index, including while old requests settle.

1. Stop new conversions and keep passkey additions closed. Inventory pending
   approvals and dispatched hashes without logging account data.
2. Before rollback, test the candidate against a populated local copy using
   synthetic rows of both shapes. Verify schema validation succeeds unchanged,
   retired sessions remain refused and dispatched work still reconciles once.
3. Roll back the UI first. Only roll back functions to a compatible version
   retaining the expanded schema and session checks. Otherwise keep the
   backend in place and roll forward. Verify reads and reconciliation again.

Do not restore deleted sessions, strip fields, replay sends or restore an old
database. Keep deployment output filtered to avoid printing row contents.
