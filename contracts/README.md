# QuillTip contracts

Soroban contracts for QuillTip payments v2. The specification is
[docs/architecture/v2-spec.md](../docs/architecture/v2-spec.md); the crate
layout and pins are in section 1 and the test and build rules in section 8.

All payment development targets Stellar **testnet**.

## Layout

| Path           | Crate                  | Kind          | Status                                |
| -------------- | ---------------------- | ------------- | ------------------------------------- |
| `shared/`      | `quilltip-shared`      | rlib          | Constants, identifiers, TTL, fee math |
| `core/`        | `quilltip-core`        | cdylib + rlib | Skeleton                              |
| `tab/`         | `quilltip-tab`         | cdylib + rlib | Implemented (see below)               |
| `article-nft/` | `quilltip-article-nft` | cdylib + rlib | Article NFT (replaces the v1 crate)   |

`Cargo.toml` defines the workspace, the exact dependency pins and the shared
release profile. `rust-toolchain.toml` pins Rust 1.94.1 and `wasm32v1-none`.
`Cargo.lock` is committed and every command uses `--locked`.

The v1 article NFT source stays in git history; its last version on
`overhaul/v2` is at commit `c8746e8`. The v1 tipping contract (`tipping/`)
was removed after the cutover hold; its last version on `overhaul/v2` is at
commit `6bad610`.

## Shared crate

`quilltip-shared` is used by all three contracts and mirrors the off-chain
encoders in Convex and the client.

| Module      | Contents                                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| `constants` | `DAY`, `TTL_THRESHOLD`, `TTL_EXTEND_TO`, `FEE_BPS`, `BPS_DENOMINATOR`, Tab signing domains, `MAX_RECEIPTS_PER_PAIR` |
| `errors`    | Error-code ranges: Core 1–29, Tab 30–69, NFT 70–89, reserved 90–99                                                  |
| `ids`       | Identifier types, `is_zero`, `article_ref`, `article_id`, `highlight_id`                                            |
| `ttl`       | `extend_instance`, `extend_persistent`, `extend_temporary`, `ledgers_until`                                         |
| `fee`       | Checked `fee`, `fee_and_net`, `tab_fee` (cumulative rule) and `share`, with property tests                          |
| `payload`   | `TipReceipt`, `VoucherPayload`, `AcceptancePayload` and their signed bytes                                          |
| `merkle`    | `receipt_leaf`, `merkle_root`, `merkle_proof`, `verify_receipt` (OpenZeppelin `Verifier<Sha256>`)                   |
| `roles`     | Self-administered `upgrader` role: only an upgrader grants, revokes or re-admins it                                 |

### Test vectors

`shared/test-vectors.json` fixes identifiers, voucher payload bytes for G/G,
G/C and C/C reader and writer pairs, acceptance payloads, signatures, receipt
leaves, Merkle roots and proofs. Every key in it is a deterministic test key.
`shared/tests/test_vectors.rs` recomputes every value and verifies every
signature and proof. Canonical article bytes are added by the canonical
article bytes issue.

Regenerate only for an intended encoding change:

```bash
cd contracts && QUILLTIP_WRITE_TEST_VECTORS=1 cargo test -p quilltip-shared --test test_vectors
```

```bash
npx prettier --write contracts/shared/test-vectors.json
```

## Tab contract

`tab/` implements `docs/architecture/v2/03-tab-contract.md`. Tests live in
`tab/src/test/` and name the invariants they cover (`I-n`, section 7.1).

| Path                              | Contents                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| `tab/test-vectors.json`           | Settlement sequence: payload and acceptance bytes, signatures and expected contract results  |
| `tab/testdata/upgrade_probe.wasm` | Upgrade test fixture: this crate built with `--features upgrade-probe` (`src/probe.rs`)      |
| `tab/fuzz/`                       | cargo-fuzz targets `settle_vouchers` and `voucher_decode` (own workspace, nightly toolchain) |

`tab/testdata/tab_v3_2773ff1e.wasm` is the old-state upgrade fixture: the
Tab code deployed on testnet before grants, read from the network (SHA-256
`2773ff1e…`).

The resource figures at the maximum batch print with:

```bash
cargo test -p quilltip-tab resource -- --nocapture
```

The Wasm-mode resource test reads `quilltip_tab.wasm` from `QUILLTIP_WASM_DIR`
(CI sets it to the reproducible build output) or from the file named by
`QUILLTIP_TAB_WASM`:

```bash
QUILLTIP_WASM_DIR=<dir with quilltip_tab.wasm> cargo test -p quilltip-tab resource -- --ignored --nocapture
```

Regenerate the Tab vectors only for an intended encoding change:

```bash
QUILLTIP_WRITE_TAB_VECTORS=1 cargo test -p quilltip-tab tab_settlement_vectors
```

```bash
npx prettier --write contracts/tab/test-vectors.json
```

Rebuild the upgrade fixture only when the storage layout changes:

```bash
stellar contract build --locked --package quilltip-tab --features upgrade-probe --out-dir target/probe && cp target/probe/quilltip_tab.wasm tab/testdata/upgrade_probe.wasm
```

Run a fuzz target (from `tab/fuzz/`):

```bash
RUSTFLAGS='--cfg curve25519_dalek_backend="serial"' cargo +nightly fuzz run settle_vouchers -- -max_total_time=600
```

The `--cfg` keeps `curve25519-dalek` off its AVX-512 backend (RUSTSEC-2026-0620)
on x86_64. Keep it in `RUSTFLAGS` on every run; cargo-fuzz appends `RUSTFLAGS`
to its own flags.

On macOS, the OpenZeppelin dependencies fail to link with the coverage symbols.
Run with `--sanitizer none` and
`RUSTFLAGS='-C link-arg=-Wl,-undefined,dynamic_lookup --cfg curve25519_dalek_backend="serial"'`.

## Article NFT contract

`article-nft/` implements `docs/architecture/v2/04-nft-contract.md`: `mint`
by the article's author on the Core total, and `mint_eligible` by an
`attester` on the Core total plus an attested Tab total. Tests live in
`article-nft/src/test/`.

`article-nft/testdata/nft_v3_8dd9df14.wasm` is the old-state upgrade fixture:
the NFT code deployed on testnet before `mint_eligible`, read from the network
(SHA-256 `8dd9df14…`). The upgrade tests write state with it, upgrade in place
to this crate's code and roll back. The local-network NFT suite deploys it,
upgrades it to the built Wasm and grants `attester`.

## Commands

Run from `contracts/`:

```bash
cargo fmt --all --check
```

```bash
cargo clippy --workspace --all-targets --locked -- -D warnings
```

```bash
cargo test --workspace --locked
```

```bash
stellar contract build --locked --optimize
```

```bash
cargo deny --locked check
```

`deny.toml` sets the dependency policy: RustSec advisories, licenses, duplicate
versions, wildcards, and crates.io as the only source. CI runs it with
cargo-deny 0.20.2 for this workspace and for `tab/fuzz` (`--manifest-path
tab/fuzz/Cargo.toml --config deny.toml`). Each exception names its crate and reason.

Commit any test snapshot that `cargo test` writes under `*/test_snapshots/`.
CI fails when a test changes or adds a file under `contracts/`.

## Reproducible build

```bash
scripts/contracts/build-reproducible.sh
```

The script builds one committed tree in a digest-pinned `rust:1.94.1` container
for `linux/amd64`, with the checksum-verified Stellar CLI 30.0.1 release binary.
It passes `--meta source_repo` and `--meta commit_sha`, writes `SHA256SUMS` and
`sizes.tsv`, and fails when a Wasm exceeds 120,000 bytes. CI runs it twice and
compares the hashes.

The Wasm embeds the commit, so its hash and size belong to one commit. The
sizes and hashes of a commit are in the build's `sizes.tsv` and `SHA256SUMS`:
CI writes both to the job summary and uploads them as an artifact.

## TypeScript bindings

`lib/stellar/v2/bindings/{core,tab,nft}` holds client bindings generated from
the built Wasm with the SDK's `stellar-js generate`. Do not edit them by hand.
After a contract interface change, build the Wasm and regenerate:

```bash
bun scripts/contracts/bindings.ts --wasm-dir contracts/target/wasm32v1-none/release
```

CI regenerates the bindings from the reproducible build with `--check` and
fails when the committed files differ.

`lib/stellar/v2/tab/encoding.ts` builds voucher payloads, acceptance payloads,
tip receipts and Merkle proofs in TypeScript. `scripts/chain/tab-encoding.test.ts`
checks it against the Rust test vectors.

`lib/stellar/v2/ids.ts` derives `article_ref` and the author-bound
`article_id` as bytes for calls through the bindings.
`scripts/chain/v2-ids.test.ts` checks it against the same vectors and against
`convex/lib/chain/ids.ts`.

## Local network integration

The suite in `scripts/integration` deploys Core, Tab and the article NFT to a
local Stellar Quickstart network and runs every flow through the generated
bindings: registration, direct, highlight, split and batch tips, tab deposits,
session keys, vouchers, `settle`, `settle_own`, claims, the withdrawal lock,
NFT mint and transfer, pause, an upgrade with `migrate`, and the NFT's
`mint_eligible` after an in-place upgrade from the deployed code. It asserts events
and balances to the stroop and records fees and resource use. It needs Docker
and the Stellar CLI 30.x.

```bash
bun run test:local-network
```

The runner refuses to start unless the network guard resolves to `LOCAL`
(standalone passphrase, RPC on localhost). It starts a digest-pinned Quickstart
container named `quilltip-local-network` when no local RPC answers. Add
`--stop` to remove the container afterwards. It writes `measurements.json`,
`events.json` and `event-fixtures.json` to `contracts/target/integration`, or
to the directory given with `--out <dir>`.
`scripts/integration/summary.ts <dir>` prints the fee table.
`scripts/chain/fixtures/v2-local-events.json` is a copy of
`event-fixtures.json` for the Convex tests.

This suite cannot reach the 120-day TTL or the three-day withdrawal delay, so
completed withdrawals stay covered by the contract unit tests.

### Archived entries and the NFT upgrade

`scripts/contracts/upgrade-v2/rehearsal/run.ts` starts another network, on which a new
persistent entry is archived after 120 ledgers and evicted soon after. On it
the suite takes the NFT from the code deployed on testnet to the built code
with `scripts/contracts/upgrade-v2`, back, and forward again. It shows that a
transaction restores the archived code and role entries it needs: the upload,
the upgrade, `revoke_role` and `mint_eligible`.

```bash
bun run test:local-network:nft-upgrade --wasm-dir <dir with the contract Wasm files>
```

It binds port 8012 (`--port`), refuses a port in use, and removes only the
container it started. It takes about ten minutes and CI does not run it.

## NFT upgrade tool

Before an upgrade that adds collectible sales on Stellar testnet, complete these checks.

1. Read the installed code hash and byte count to identify the old pin. Keep that code entry live for rollback. If an earlier approved build must go first, use its saved, verified file.
2. Run the [reproducible build](#reproducible-build) twice on the exact merged commit in separate directories. Compare both hashes and files. The build embeds the commit. Take the new hash and byte count from that build, never from a local rehearsal digest. Review the pair in `CODE_PINS` and its test separately.
3. Rehearse the upgrade and rollback locally with the exact release file. Sell a collectible minted under the old code and check the owner, both payments and the article record. Deploy the indexer’s `article_sold` handler before enabling the new contract code.
4. After the upgrade verify the installed hash, unchanged state and `schema_version` 1. This change needs no `migrate`. Check the old code remains available for rollback.

`scripts/contracts/upgrade-v2` upgrades the deployed NFT in place and
authorizes the account that calls `mint_eligible`. Each step reads the chain,
is skipped when it is done, and is proven by a read:

| Step            | Signer   | Effect                                             |
| --------------- | -------- | -------------------------------------------------- |
| `upload`        | deployer | The new code is on the ledger, or restored         |
| `extend`        | deployer | The new code lives for 120 days                    |
| `upgrade`       | upgrader | The contract runs the new code; its state is equal |
| `account`       | deployer | The minter account exists with its funding         |
| `grant`         | admin    | The minter is the one `attester`                   |
| `extend-role`   | deployer | The minter's role entry lives for 120 days         |
| `rollback-code` | upgrader | The contract runs the old code again               |
| `revoke`        | admin    | Nobody is `attester`                               |

```bash
bun run contracts:upgrade-v2 --expect <file> --wasm <file>
```

The command only reads and simulates. It prints the state of every step, each
call with its fee and its ledger keys beside the keys it may have, the lifetimes,
the budgets, and under `blockers` everything that stands in the way; the exit
code is then 3. Without a blocker, a dry run of the step under `next` would
plan: both ask the same function. With `--step <name>` it prints the plan of
that step and its confirmation value. A send needs a signer, which only a caller
of `runStep` can give.

- **One pair of codes.** The hash of the deployed code and of the new one are
  constants of the tool (`CODE_PINS`).
- **One file, one log.** The expectation file names its step log, outside the
  repository. The first line of the log holds the digest of that file, so a
  changed file refuses the old log (`LOG_ANCHOR`).
- **Order.** A step refuses until the steps before it are on the chain. A step
  that landed without a proof is never sent again: its rerun only reads. Until
  that proves it, the other steps forward refuse. `rollback-code` and `revoke`
  never wait for it.
- **The log accounts for every send.** The expectation file holds the sequence
  number of each signing account before the first step. When an account has sent
  more than the log knows, every step refuses (`UNKNOWN_SEND`).
- **A new run after a lost log.** Nothing imports or repairs a log. After a lost
  log, a send from outside the tool, or a proof that cannot pass, write a new
  expectation file: another `stepLog`, the sequence numbers of now, and under
  `chargedBefore` the stroops that the window was charged so far for each way,
  read from the chain. First wait until the last envelope can no longer land.
  The new file also keeps the way back open. The tool does not detect a log that
  a person edited so that it still agrees with itself and the chain.
- **The minter has its planned balance.** After the minter has paid a fee,
  `account`, `grant` and `extend-role` refuse; a new run states the new balance.
  `revoke` does not look at it.
- **One attester, and no role above it.** When a second account holds `attester`,
  `revoke` sends nothing (`OTHER_ATTESTER`). When a role administers `attester`,
  the report has a blocker (`ROLE_ADMIN_SET`). `rollback-code` runs in both.
- **The signer sees the planned envelope only.** `envelope.ts` lists for each
  step the ledger keys it reads and those it writes. Another key, a missing one,
  another permission, a restore of what is not archived, or any authorization but
  the one of the call itself refuses before the signature.
- **Two budgets.** `fees.forward` and `fees.back` each count their own steps. A
  step forward also leaves its signer what its step of the way back may cost. The
  confirmation value approves a step up to its ceiling; the printed fee is an
  estimate.
- **Time.** An envelope can land for 120 seconds. No signature starts with under
  45 of them left, and nothing is sent with under 10.
- **Requests.** Every request to the server counts. The command stops before it
  makes more than `--max-requests` (30 when not given), and its last line is the
  count.
- **Files.** No part of the path of an input file or of the log may be a symbolic
  link, and no JSON object may name a field twice. A `.lock` file beside the log
  is never removed by another run.

## Testnet deployment

`scripts/contracts/deploy-v2-testnet.ts` deploys one contract set (`--set
integration|live`) and writes `docs/contracts/v2-testnet-deployment.md`
([section 8.4](../docs/architecture/v2/08-testing-and-deployment.md#84-testnet-deployment-procedure)).

- **Guard:** `assertScriptStellarTestnetOnly` runs before any work. Mainnet is
  refused in every form, and every submission first asks the RPC server for
  its passphrase.
- **Steps:** `build` (twice, hashes must match), `keys`, `upload`, `deploy`
  (Core, then Tab and the NFT with the Core address), `verify` (reads back
  every setting and compares the on-chain Wasm with the build), `smoke` (the
  twelve flows) and `evidence`.
- **Resuming:** each step records its result in a state file and is skipped
  on a rerun. Contract addresses come from a fixed salt per set, contract and
  commit, so a rerun finds a contract even if the state file was lost.
- **Keys:** keys are Stellar CLI identities in `--keys-dir/<set>`, which must
  be outside the repository (mode 700 and 600). No secret is printed.

Rehearse on a local network first (Quickstart, `LOCAL` guard mode):

```bash
stellar container start local
```

```bash
QUILLTIP_NETWORK_GUARD_OPT_IN=local NEXT_PUBLIC_STELLAR_NETWORK=LOCAL NEXT_PUBLIC_SOROBAN_RPC_URL=http://localhost:8000/rpc NEXT_PUBLIC_HORIZON_URL=http://localhost:8000 NEXT_PUBLIC_NETWORK_PASSPHRASE='Standalone Network ; February 2017' bun run contracts:deploy-v2 --set integration --commit <sha> --keys-dir <dir outside the repo>
```

On testnet, use `QUILLTIP_NETWORK_GUARD_OPT_IN=testnet`,
`NEXT_PUBLIC_STELLAR_NETWORK=TESTNET`, the testnet RPC URL and passphrase, and
a commit on `origin/overhaul/v2`.

## Operations

Guarded tools for a deployed set: TTL report and extension, restore of
archived entries, redeploy after a testnet reset, role and pause commands, and
event backfill for the indexer. Each is a dry run unless `--submit` is given.
Procedures, including the scheduled extension:
[chain operations runbook](../docs/operations/chain-runbook.md).
