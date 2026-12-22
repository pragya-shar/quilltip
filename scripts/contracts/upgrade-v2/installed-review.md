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
Before sending a pause require at least 519,120 ledgers of original code
lifetime. Reserve at least 720 ledgers above the rollback floor of 518,400.
Measure the pause through review and recovery in the combined rehearsal.
If the allowance is too short, raise the floor and repeat the review.
Before sending an abort require more than 120 ledgers. Both margins are
operational allowances. Recheck them after each prompt.
If the original is missing or archived, reconcile and stop.

After an interruption, record proof of an already landed pause even below
the floor if the original code is live and no upgrade was dispatched.
This records an existing outcome and sends nothing. The original must also
be live to prove a landed abort. If 120 ledgers or fewer remain after
proving the pause, reconcile and stop. Never bypass the margin or continue
to an upgrade with less than the full rollback lifetime.

Set a separate `fees.steps["resume-abort"]` ceiling. Before pausing, reserve
the larger of the abort fee and the rollback plus recovery resume fees, with
enough spendable balance for each signer. Keep both prior charge totals when
moving to a reconciled segment. Earlier experimental v3 files lack required
fields. Keep them as evidence and never retrofit or replace a live history.
The v1 and v2 wire formats are unchanged.

Record the affordable count before the pause. Divide the unspent recovery
budget by the abort ceiling and round down. Bound that count by the admin's
spendable funds at the same ceiling. Reconcile every failed attempt, deduct
actual charges and check the new bid before a separately approved retry.
If the remaining budget or funds cannot cover it, reconcile and stop.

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
the reviewer or establish that the underlying evidence is complete. Only the
format of the three evidence hashes is checked by the tool. The operator must
compare them with the three original records described below.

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

The operator keeps one active machine. Before each run, announce its step,
run ID and segment out of band to the coordinator and independent tester.
Both acknowledge and record the start. Before any v3 journal-writing
invocation, including proof retries and opening a recovery segment, collect
the following two private replies separately. The coordinator sends the first
and the independent tester sends the second. Use single spaces, without
brackets or a trailing line break.

```text
coordinator start <operation> <runId> <expectation> <journalSha256>
tester start <operation> <runId> <expectation> <journalSha256>
```

Use the step name or `begin-recovery` for the operation. The parsed expectation
digest identifies the segment including its path and prior checkpoint.
The final field hashes every journal byte before this invocation. For a new
segment it hashes the empty byte string. Compare against both independent
records before collecting replies. Supply the two exact strings as
`startAcknowledgements.coordinator` and `startAcknowledgements.tester` or as
the same pair to `beginRecovery`. The tool checks them under lock and flushes
the start record before any prompt. A refusal after that point changes the
journal. Obtain new acknowledgements and a new resume review on retry.
Anyone with the expectation and journal can type both statements. The tool
cannot prove who agreed. The coordinator and tester each keep their own
list of starts sent and end digests. Both compare their records with the
journal before any resume. Dry reads leave the log alone.

At the end of every run and every
segment, including refusals and absent outcomes, send the journal digest
to both over that channel. Both record it separately. If any start lacks
its matching end record, stop and reconcile even if the last recorded
digest matches the file. Before any resume compare the file with
both last recorded digests. The record chain has no key. A whole chain can be
rewritten and a complete tail can be dropped. Only the independent comparison
detects a missing refusal before send or a missing upgrade dispatch followed
by an absent outcome. The latter would reopen the abort route. Stop if either
record is missing or differs. Keep the worker quiet. Recheck the review,
journal and on-chain state around any prompt. A changed review requires
a new dry run.

## Interruption after only the header

The first write creates the header. The next write records both replies
before any signer prompt. The tool refuses a header alone. Keep other
operators and workers stopped. Leave the journal and lock untouched until
the process is confirmed gone and both reviewers finish these checks.

1. Preserve the exact bytes and their SHA-256. Compare the announced run,
   operation and expectation with both independent lists. Each must contain
   exactly one start for this run and segment, with the SHA-256 of the empty
   byte string as its journal digest. A later start means records are missing.
   Require exactly one complete `open` line and its final LF, with no other
   bytes. Rebuild the line in the order used by [the journal](log.ts)
   (`at`, `version`, `runId`, `event`, `expectation`, `network`, `contract`,
   `oldWasmSha256`, `newWasmSha256`, `recordSha256`). Take `at` from the
   file. It must be no earlier than the announced start in either list and
   no later than the last possible process activity. The checksum alone
   cannot establish the time. Match every other header field to the reviewed
   v3 expectation.
   Recompute `recordSha256` as the digest of the JSON array containing
   `Quilltip installed journal v3` and the line object without that field.
   Compare the entire serialized line byte for byte. Verify any predecessor
   separately against its last end digest.
2. A short file alone cannot rule out a dropped tail. For the original
   `restore-roles` or a new `begin-recovery` segment, compare all four
   account sequences against the reviewed starting sequences. Verify
   complete successful and failed transaction history from the last
   reconciled ledger through a fresh common ledger. Require its close
   time to be at least 120 seconds after the last instant the stopped
   process could have run and strictly past any possible envelope expiry.
   Stop if that instant cannot be bounded. Include fee-bumped envelopes,
   restores, contract calls and changes to every expected key.
   Require no dispatch, fee, sequence change or landed operation for this
   attempt and no change to the reviewed contract state. Confirm with each
   holder and the sending process records that no prompt, signed envelope
   or pending submission exists. Stop on a gap, disagreement or ambiguity.
3. Only after both reviewers record that outcome and the final digest,
   preserve the file under a unique UTC-dated name in the same private
   directory. Move it without overwriting anything, verify the digest
   again and never delete, truncate or append to it. Retain the lock
   evidence as well. Restart only with a newly reviewed expectation,
   fresh run ID and unused path, the same reconciled prior history and
   fees, a fresh dry review and two new acknowledgements. A partial line,
   another record or any uncertain transaction requires reconciliation
   instead.

## Holder custody

The tool cannot intercept a holder calling the contract directly as admin.
Only the holder controls the keys. The holder agrees to use only the reviewed
path and to make no parallel or direct calls. Confirm the roles and signing
policies again on the day. Any unexpected activity stops the procedure.
Each operation still requires separate approval and a reviewed holder interface.
