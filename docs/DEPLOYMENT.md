# Deployment

Deploy only within an authorized release task. First review the diff and
verification results, confirm the target account/project/backend/network, and
check environment configuration. A pushed commit, successful build, and deployed
backend are separate results.

## Frontend

[Vercel configuration](../vercel.json) defines the build/install commands, region,
and headers. Inspect it and the linked Vercel project
rather than relying on a copied settings list. A Git push may trigger Vercel's
connected deployment; inspect the resulting deployment and real app flow.

`GET /api/health` reports the build commit, deployment environment, Stellar
network, and Convex reachability. It returns 200 when the backend answers and 503
otherwise. Use it to confirm which commit a deployment serves.

`PERF_RUN_TOKEN` is test-only: never set it on a deployment. The read check
`perf:prefetch-reads` sets it for its own local app, and the server then sends
it on its public Convex reads (`lib/seo/publicQuery.ts`; see
[page load](performance/page-load.md#link-prefetches-and-backend-reads-630)).

### Previews

A deployment uses the backend named by the `NEXT_PUBLIC_CONVEX_URL` it was
built with: Next.js inlines the value into the bundles, so the backend is
fixed at build time, and a changed setting takes effect only with a new
build. The Vercel project sets the value per environment (Production,
Preview, Development) and, where needed, per branch.

A preview must not use the backend of the released site
(`upbeat-mockingbird-579`). A sign-up, profile change or tip made on a branch
preview is written to the backend it uses, so on the live backend it makes
real accounts and rows next to the readers' own (#959). The setup:

| Environment                   | `NEXT_PUBLIC_CONVEX_URL` names                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| Production                    | `upbeat-mockingbird-579`, the live backend                                                       |
| Preview (every branch)        | a non-production backend: `efficient-tern-39`, the v2 integration backend ([setup](SETUP.md))    |
| Preview, branch `overhaul/v3` | `tacit-salmon-216`, the v3 testnet backend, with the v3 contract ids in the same branch override |

`next.config.ts` checks it (`lib/deploy/previewBackend.ts`): a build whose
`VERCEL_ENV` is `preview` and whose backend is a live deployment stops with
a message that names the branch and the backend. The live deployments are
the list in `convex/lib/networkGuard.ts` plus
`QUILLTIP_PRODUCTION_CONVEX_DEPLOYMENTS`. Production, development, local and
CI builds are not checked. The check reads `VERCEL_ENV`, which Vercel gives
a build only while the project exposes its system environment variables;
without them it cannot tell a preview. It also reads the backend by its
deployment name, so a custom domain in front of a live backend is not
refused. The rule that follows: the client's backend address is always the
deployment's own address (`https://<name>.convex.cloud`), never a custom
domain.

The Preview values that go with the integration backend are the backend
address and the four contract ids the client reads
(`NEXT_PUBLIC_CORE_CONTRACT_ID`, `NEXT_PUBLIC_TAB_CONTRACT_ID`,
`NEXT_PUBLIC_ARTICLE_NFT_CONTRACT_ID`, `NEXT_PUBLIC_TOKEN_CONTRACT_ID`): the
integration set in
[the testnet deployment record](contracts/v2-testnet-deployment.md). Change
them together; with only the backend changed, a preview sends to one
contract set while its backend records another. The integration backend
states its set in a public query, `chain/config:getChainConfig`. On
`efficient-tern-39`, `SITE_URL` and `WALLET_LINK_ORIGINS` name the site
addresses that may link a wallet; the `overhaul/v2` branch alias belongs
there for previews.

The order matters. The hosting setting changes first; the check merges after
it. With the check merged while Preview still names the live backend, every
preview build stops.

To verify a preview, open `GET /api/health` on it. `backendDeployment` names
the backend the build uses (the deployment name, `local`, `other` or
`unset`): on a preview it must be `efficient-tern-39`, or `tacit-salmon-216`
for `overhaul/v3`, with `environment: preview`.

A preview built before the Preview setting named the integration backend
keeps the earlier address, because a build is fixed when it is made: a
sign-up or another write on it still reaches the released site's backend.
Use only previews built after the change; the health page shows each
preview's commit and backend. Remove or protect the older previews in the
hosting project.

For an authorized manual deployment, use the Vercel integration or current CLI
and confirm whether the target is preview or production. Keep the CLI current
with `npm i -g vercel@latest` (or `pnpm add -g vercel@latest`). Never commit tokens
or `.vercel` account linkage. Check protected previews through an authorized
session rather than weakening deployment protection.

## Convex

`bunx convex deploy` targets production by default for a locally configured
project; a deploy key can instead select production or preview. Inspect
`bunx convex deploy --help` and the target before running it. It can typecheck,
regenerate bindings, and push functions, schema, and indexes.

The reading-room writer/title index backfills automatically after the Convex
functions are deployed. The internal `readingRoomIndex:backfill` job checkpoints
each batch. The Reading Room scans published articles in bounded batches until
the state row reports `complete: true`, then uses the compact index. Check that
state and verify a narrow title search, a broad writer search, and pagination
against the intended backend after deploy. The job reads existing articles and
writes search metadata only.

The frontend and Convex code negotiate support for cursor scans. Existing
frontend sessions continue to use the legacy search contract. New frontend
sessions enable bounded search when the backend advertises support.

Convex environment is separate from Vercel/local environment. For an authorized
production auth-origin change:

```bash
bunx convex env set SITE_URL https://quilltip.me --prod
```

Use [setup](SETUP.md) for configuration responsibilities. Verify the frontend
points to the intended backend; align contract IDs and Stellar networks.

Article images, uploads, avatars and covers load only from the backend's own
file storage (`<CONVEX_CLOUD_URL>/api/storage/…`) and the listed hosts in
`lib/security/imageSources.ts`. The frontend reads that origin from
`NEXT_PUBLIC_CONVEX_URL`, so the two must name the same deployment origin; a
custom domain on one side hides every uploaded image. For each release, run
`bunx convex run articleImageHosts:countImageHosts` against the target backend
and check that its `storageOrigin` equals the origin of the frontend's
`NEXT_PUBLIC_CONVEX_URL`. The same report counts, per host, the images readers
no longer see (`publishedRefused`) and the profile photos shown as initials
(`avatars`, `refused`).

## Soroban contracts

Contract deployment is a separate operation from deploying the web app/backend.
Check the affected crate with the commands in the
[workflow](workflow/repo-workflow.md), then use the installed Stellar CLI's
`contract build --help` and `contract deploy --help` for its supported artifact and
network options. Confirm signer, network, initialization, and resulting contract
ID before updating configuration. Record the deployment and check the relevant
wallet-to-ledger-to-Convex flow; see the
[testnet deployment record](contracts/v2-testnet-deployment.md).
