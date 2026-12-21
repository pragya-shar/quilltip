# Reviewing an installed collectible resume

This procedure covers the v3 testnet tool. The command only reads and simulates.
No file, successful simulation or review authorizes an operation.

## Choose one exit

| Step              | Required history and running code                                                        | Fee budget |
| ----------------- | ---------------------------------------------------------------------------------------- | ---------- |
| `resume-abort`    | Proven restore and pause, original code still paused, no upgrade dispatch in any segment | Recovery   |
| `resume`          | Proven upgrade, target code still paused, no rollback                                    | Forward    |
| `resume-rollback` | Proven upgrade and code rollback, original code still paused                             | Recovery   |

An upgrade recorded as sending rules out abort even if it failed or expired.
Reconcile any outstanding envelope first. If there is no allowed exit, stay
paused and return for a new decision. The only purpose of repeating an
unproven landing is to record its proof. Never submit it again for proof.
The forward plan never selects abort. An abort needs no unused target code.
It leaves the original collection, history and links in place and ends the run.

Set a separate `fees.steps["resume-abort"]` ceiling. Before pausing, reserve
the larger of the abort fee and the rollback plus recovery resume fees, with
enough spendable balance for each signer. Keep both prior charge totals when
moving to a reconciled segment. Earlier experimental v3 files lack required
fields. Keep them as evidence and never retrofit or replace a live history.
The two earlier formats retain their original wire formats.

## Establish the source of the review

The independent reviewer gives the operator a private JSON review and three
evidence records. Separately, through a prearranged authenticated channel,
the reviewer gives the operator the exact file SHA-256, intended step, run ID
and ledger. The operator checks the sender, compares these values and verifies
each evidence digest against the records. Stop on any disagreement, missing
page, stale data or unexplained change.

Use `--review` for the file and `--review-sha256` for the independently received
digest. A caller of the library supplies the same digest as `reviewSha256`.
Never derive this input from the candidate file, its directory or its producer
on the operator's machine. The tool can compare bytes. It cannot authenticate
the reviewer or establish that the underlying evidence is complete.

Use the exact `ResumeReview` version 2 fields in [expect.ts](expect.ts).
Bind the step, run ID, running hash, digest of the parsed expectation serialized
with `JSON.stringify`, and digest of the current journal including its final LF.
Use lowercase hexadecimal SHA-256 throughout. The review must reach the last
landing ledger, be at most ten minutes old and at most thirty seconds ahead.
Only the independent reviewer can clear these fields.

- `accountsReconciled` and `accountsSha256` cover all four accounts, signer
  policies, starting and current sequences, outcomes, outside activity, fees,
  spendable balances and every linked segment. Account for every dispatch.
- `rolesClean` and `rolesSha256` cover the instance and code, pause, lifetime,
  admin, absence of a pending transfer, exact pauser and upgrader members,
  indexes and counts, absence of role admins and attesters, and the entire
  expected token inventory including owners, balances, article links and royalties.
- `approvalsClear` and `approvalsSha256` cover token approvals and all operator
  pairs. Reconstruct the pairs from complete indexed approval history since
  deployment in this epoch, including revocations. Verify coverage through the
  review ledger and read their current entries. Known-key reads alone cannot
  exclude other operators. Stop if history or current state is unavailable.

The operator keeps one active machine and an independent journal digest after
each step. Each v3 record includes a checksum over its contents and the
preceding checksum. A complete tail can still be lost and a full chain can be
rewritten. Compare against the independent digest and chain evidence before
continuing. Keep the worker quiet. Recheck the review, journal and on-chain
state around any prompt. A changed review requires a new dry run.

## Holder custody

The tool cannot intercept a holder calling the contract directly as admin.
Only the holder controls the keys. The holder agrees to use only the reviewed
path and to make no parallel or direct calls. Confirm the roles and signing
policies again on the day. Any unexpected activity stops the procedure.
Each operation still requires separate approval and a reviewed holder interface.
