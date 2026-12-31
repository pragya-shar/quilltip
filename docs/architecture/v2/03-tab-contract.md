# 3. Tab contract and protocol (`quilltip-tab`)

[Index](../v2-spec.md)

A tab is a prepaid balance that a reader holds in the Tab contract.

- **Tipping.** The reader tips writers by signing cumulative vouchers off-chain with a session key held in the browser. Convex accepts each voucher and countersigns it.
- **Settlement.** A settler submits many vouchers in one transaction. Settlement moves funds from the reader's balance into the writers' and the treasury's claimable balances, using the 250 bps split.
- **Payout.** Writers and the treasury claim when they choose.
- **Withdrawal.** Readers can withdraw the unspent balance after a waiting period.

**Scope rules:**

- One Tab instance serves one token. A second asset needs a second instance.
- Each voucher pays exactly one writer address. The app offers tab tips only for articles without co-author splits ([section 2.1](02-core-contract.md#21-types)).
- Tab tips do not change `Core.article_total`, so they do not count toward the NFT threshold ([section 4](04-nft-contract.md)).

## 3.1 Constants and types

```rust
pub const FEE_BPS: i128 = 250;
pub const MAX_SETTLE_BATCH: u32 = 32;
pub const MAX_KEY_LIFETIME: u32 = 30 * DAY;
pub const SETTLE_GRACE: u32 = 7 * DAY;
pub const WITHDRAW_DELAY: u32 = 3 * DAY;
pub const MAX_ACCEPTOR_KEYS: u32 = 2;
pub const DOMAIN: &str = "quilltip_tab_v1";               // Symbol
pub const ACCEPT_DOMAIN: &str = "quilltip_tab_accept_v1"; // Symbol

#[contracttype] #[derive(Clone)]
pub struct TabConfig {
    pub token: Address, pub treasury: Address, pub max_balance: i128, pub min_deposit: i128,
    pub acceptor_keys: Vec<BytesN<32>>, // ed25519; [current, previous]
}

#[contracttype] #[derive(Clone)]
pub struct ReaderAccount { pub balance: i128, pub next_key_id: u32, pub withdraw_unlock: u32 } // 0 = none pending

#[contracttype] #[derive(Clone)]
pub struct SessionKey {
    pub public_key: BytesN<32>,   // ed25519
    pub valid_until: u32,         // last ledger Convex may accept vouchers under this key
    pub spend_limit: i128,        // max gross settled under this key, across all writers
    pub spent: i128,
    pub revoked: bool,
}

#[contracttype] #[derive(Clone)]
pub struct Voucher {
    pub reader: Address, pub writer: Address, pub key_id: u32,
    pub cumulative: i128, pub receipts_root: BytesN<32>,
    pub signature: BytesN<64>,                    // session key over VoucherPayload
    pub acceptor: Option<BytesN<32>>,             // acceptor public key; required by settle_own, ignored by settle
    pub acceptance_signature: Option<BytesN<64>>, // acceptor key over AcceptancePayload; present exactly when acceptor is
}

#[contracttype] #[derive(Clone)]
pub struct VoucherPayload { // signed bytes = XDR of this struct
    pub cumulative: i128, pub domain: Symbol, pub key_id: u32, pub network_id: BytesN<32>,
    pub public_key: BytesN<32>, pub reader: Address, pub receipts_root: BytesN<32>,
    pub tab: Address, pub writer: Address,
}

#[contracttype] #[derive(Clone)]
pub struct AcceptancePayload { pub domain: Symbol, pub payload_hash: BytesN<32> } // SHA-256 of VoucherPayload bytes

#[contracttype] #[derive(Clone)]
pub struct SettleSummary { pub settled: u32, pub skipped: u32, pub gross: i128, pub fee: i128 }
```

The acceptance is two optional fields rather than one `Option<Acceptance>`
struct. The `soroban-sdk` 28 test utilities cannot convert an `Option` of a
user-defined struct to XDR, so that shape cannot be tested. A voucher with only
one of the two fields set is treated as not accepted.

Testnet configuration at deploy:

| Setting         | Value                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------- |
| `token`         | Native XLM SAC                                                                                                       |
| `max_balance`   | 10,000,000,000 stroops (1,000 XLM)                                                                                   |
| `min_deposit`   | 10,000,000 stroops (1 XLM)                                                                                           |
| `acceptor_keys` | The testnet acceptor public key, held by Convex ([section 5.11](05-flows-and-admin.md#511-roles-and-administration)) |

## 3.2 Entry points

### Constructor

```rust
fn __constructor(e: Env, admin: Address, pauser: Address, upgrader: Address, settler: Address,
                 token: Address, treasury: Address, max_balance: i128, min_deposit: i128,
                 acceptor_key: BytesN<32>)
```

- **Sets:** the roles, `TabConfig` (`acceptor_keys = [acceptor_key]`), and schema version 1.
- **Preconditions:**
  - `0 < min_deposit <= max_balance`, else `InvalidLimits`.
  - `acceptor_key` is not all zeros, else `InvalidKey`.

### Pause scope

Pause blocks the operations that add funds or keys: `deposit`, `open_session`
and `register_key`.

Pause does **not** block `settle`, `settle_own`, `claim`, `revoke_key`,
`withdraw_start` or `withdraw` (I-27). Settlement therefore keeps paying
accepted vouchers during any pause, and readers keep their exit. The response
to a defect in settlement logic is to revoke the `settler` role and call
`set_acceptor` twice with fresh keys. Together these stop both settlement paths
for new vouchers.
Then upgrade ([section 5.11](05-flows-and-admin.md#511-roles-and-administration)).

### Reader operations

| Function                                                                    | Auth   | Paused  | Preconditions                                                                                                                       | Effects and event                                                                                                                                                                     |
| --------------------------------------------------------------------------- | ------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deposit(reader, amount)`                                                   | reader | blocked | `amount >= min_deposit` (`BelowMinimumDeposit`); `balance + amount <= max_balance` (`BalanceCapExceeded`)                           | 1. SAC `transfer(reader, tab, amount)`. 2. `balance += amount`. 3. If a withdrawal is pending, clear it and emit `WithdrawCancelled`. 4. Emit `Deposited`.                            |
| `register_key(reader, public_key, valid_until, spend_limit) -> u32`         | reader | blocked | `now < valid_until <= now + MAX_KEY_LIFETIME` (`InvalidKeyExpiry`); `public_key` not all zeros and `spend_limit > 0` (`InvalidKey`) | 1. Create `Account` if absent. 2. `key_id = next_key_id`, then `next_key_id += 1`. 3. Write temporary `Session` with TTL `valid_until + SETTLE_GRACE - now`. 4. Emit `KeyRegistered`. |
| `open_session(reader, amount, public_key, valid_until, spend_limit) -> u32` | reader | blocked | `amount >= 0` (`InvalidAmount`); `register_key` checks; when `amount > 0`, the `deposit` checks                                     | `deposit` (when `amount > 0`), then `register_key`, in one invocation and one signature. Same events.                                                                                 |
| `revoke_key(reader, key_id)`                                                | reader | allowed | Key exists (`KeyNotFound`)                                                                                                          | 1. `revoked = true`. 2. `valid_until = min(valid_until, now)`. 3. Emit `KeyRevoked`. Vouchers accepted before revocation can still settle within `SETTLE_GRACE`.                      |
| `withdraw_start(reader)`                                                    | reader | allowed | `balance > 0` (`NothingToWithdraw`); no withdrawal pending (`WithdrawPending`)                                                      | 1. `withdraw_unlock = now + WITHDRAW_DELAY`. 2. Emit `WithdrawStarted`.                                                                                                               |
| `withdraw(reader) -> i128`                                                  | reader | allowed | A withdrawal is pending (`NoWithdrawPending`); `now >= withdraw_unlock` (`WithdrawLocked`)                                          | 1. `amount = balance`. 2. Set `balance = 0` and `withdraw_unlock = 0`. 3. SAC `transfer(tab, reader, amount)`. 4. Emit `Withdrawn`. The `Account` entry is kept (I-28).               |

### Settlement

```rust
fn settle(e: Env, settler: Address, vouchers: Vec<Voucher>) -> SettleSummary
```

- **Auth:** the `settler` role, through OpenZeppelin `only_role`.
- **Paused:** allowed.
- **Batch size:** `1 <= len <= MAX_SETTLE_BATCH`, else `BatchEmpty` or `BatchTooLarge`.

For each voucher, in order:

1. Load `Session(reader, key_id)`. If it is absent, skip with `KEY_UNKNOWN`.
2. If `now > valid_until + SETTLE_GRACE`, skip with `KEY_EXPIRED`.
3. Load `paid = Paid(reader, key_id, writer)`, defaulting to 0. If `cumulative <= paid`, skip with `STALE`.
4. Rebuild `VoucherPayload` from the voucher, the stored `public_key`, `e.ledger().network_id()` and the contract address. Then run `ed25519_verify(public_key, xdr(payload), signature)`.
5. Load `Account(reader)`. It is missing only if I-28 is broken, and then the call fails with `AccountMissing`.
6. Compute `delta = cumulative - paid`.
7. Compute `gross = min(delta, account.balance, spend_limit - spent)`. If `gross == 0`, skip with `SHORTFALL`.
8. Compute the fee on the cumulative paid for this pair, not on the increment (I-13, I-31):
   - `paid_after = paid + gross`
   - `fee = floor(paid_after × 250 / 10,000) − floor(paid × 250 / 10,000)`
   - `net = gross − fee`
9. Write the new state:
   - `Paid = paid_after`, with temporary TTL `max(1, valid_until + SETTLE_GRACE − now)`.
   - `account.balance -= gross`
   - `session.spent += gross`
   - `Claimable(writer) += net`
   - add `fee` to the batch fee total
   - write `Session` and `Account`
10. Emit `TabSettled`.

Each skip emits `VoucherSkipped`. After the loop, add the batch fee total to
`Claimable(treasury)` in one write.

**Conditions that abort the whole transaction.** The settler MUST rule these
out before it submits. Nothing in the batch settles if any of them occurs.

1. **Invalid signature.** `ed25519_verify` traps. This covers any encoding difference in `network_id`, `tab`, `public_key` or address encoding, and any wrong key.
2. **Account missing.** The call fails with `AccountMissing`.
3. **Overflow.** Any checked addition overflows (`Overflow`).
4. **Batch size.** The batch breaks the size rule.
5. **Missing role.** The caller lacks the `settler` role.

The settler builds every payload with the shared encoder, which is checked
against the contract's `voucher_payload` output in the test vectors. It
verifies each signature off-chain and simulates the whole batch. If simulation
fails, the settler splits the batch in halves until it isolates the failing
voucher. That voucher is marked `REJECTED` for review, and the rest are
submitted.

```rust
fn settle_own(e: Env, writer: Address, vouchers: Vec<Voucher>) -> SettleSummary
```

- **Auth:** `writer`. **Paused:** allowed.
- **Call checks:**
  - Every `voucher.writer == writer`. Otherwise `WrongWriter`, and the whole call fails before any voucher is processed.
  - Batch size and the abort conditions of `settle` apply.
- **Per-voucher order:**
  1. Steps 1 to 3 of `settle`, which can skip with `KEY_UNKNOWN`, `KEY_EXPIRED` or `STALE`. The windows are the same, including `SETTLE_GRACE`.
  2. `acceptor` and `acceptance_signature` MUST both be `Some`, and `acceptor` MUST be in `acceptor_keys`. Otherwise skip with `NOT_ACCEPTED`.
  3. Session-key signature check, as in step 4 of `settle`.
  4. `ed25519_verify(acceptor, xdr(AcceptancePayload{ACCEPT_DOMAIN, sha256(voucher payload bytes)}), acceptance_signature)`.
  5. Steps 5 to 10 of `settle`, with `by_writer = true`.
- **Abort conditions** (the whole call fails and nothing settles), in addition to those of `settle`:
  - `WrongWriter`
  - an invalid acceptance signature (a host trap)

  The writer's client verifies both signatures off-chain before it submits.

- **Purpose:** the countersignature proves that Convex accepted the voucher under its rate and balance rules. A session key used outside the app therefore cannot self-settle to an arbitrary address. This keeps the writers' liveness path without widening the stolen-key exposure ([section 3.5](#35-session-keys)).

### Claims and views

| Function                                                                      | Auth | Paused  | Effect and event                                                                                                                                                           |
| ----------------------------------------------------------------------------- | ---- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claim(recipient) -> i128`                                                    | none | allowed | 1. `amount = Claimable(recipient)`; if it is 0, return 0. 2. Remove the entry. 3. SAC `transfer(tab, recipient, amount)`. 4. Emit `Claimed`. Funds go only to `recipient`. |
| `account(reader) -> Option<ReaderAccount>`                                    | none | n/a     | View                                                                                                                                                                       |
| `session_key(reader, key_id) -> Option<SessionKey>`                           | none | n/a     | View                                                                                                                                                                       |
| `paid(reader, key_id, writer) -> i128`                                        | none | n/a     | View                                                                                                                                                                       |
| `claimable(addr) -> i128`                                                     | none | n/a     | View                                                                                                                                                                       |
| `voucher_payload(reader, writer, key_id, cumulative, receipts_root) -> Bytes` | none | n/a     | The exact bytes to sign. Uses the stored `public_key`; fails with `KeyNotFound` if the key is unknown.                                                                     |
| `config() -> TabConfig`                                                       | none | n/a     | View                                                                                                                                                                       |

### Administration

| Function                                 | Auth         | Effect                                                                                                              |
| ---------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------- |
| `set_limits(max_balance, min_deposit)`   | admin        | Updates the limits, with `InvalidLimits` checks. Existing balances above a lower cap stay valid. Emits `LimitsSet`. |
| `set_treasury(treasury)`                 | admin        | New fees accrue to the new address. The old address keeps its claimable balance. Emits `TreasurySet`.               |
| `set_acceptor(public_key)`               | admin        | Sets `acceptor_keys = [public_key, previous current]`, keeping at most two keys. Emits `AcceptorSet`.               |
| `pause`, `unpause`, `upgrade`, `migrate` | as Core      | As Core ([section 2.2](02-core-contract.md#administration)), with the pause scope above                             |
| OpenZeppelin `AccessControl`             | OpenZeppelin | Grant or revoke `settler`. `renounce_admin` is overridden to fail (`AdminRenounceDisabled`).                        |

## 3.3 Storage

| Key                                       | Class            | Type            | TTL                                                      | Growth bound                                            |
| ----------------------------------------- | ---------------- | --------------- | -------------------------------------------------------- | ------------------------------------------------------- |
| `Config`                                  | instance         | `TabConfig`     | instance                                                 | 1                                                       |
| `Account(Address)`                        | persistent       | `ReaderAccount` | `TTL_THRESHOLD`/`TTL_EXTEND_TO` on every write           | One per reader. Never removed (I-28).                   |
| `Claimable(Address)`                      | persistent       | `i128`          | same; removed on claim                                   | One per writer with an unclaimed balance, plus treasury |
| `Session(Address, u32)`                   | temporary        | `SessionKey`    | `valid_until + SETTLE_GRACE - now`, set at registration  | Live keys only (at most 37 days each)                   |
| `Paid(Address, u32, Address)`             | temporary        | `i128`          | `max(1, valid_until + SETTLE_GRACE - now)` at each write | Pairs settled under live keys only                      |
| OpenZeppelin roles, pause, schema version | per OpenZeppelin | n/a             | per OpenZeppelin                                         | Fixed                                                   |

**Why replay state can be temporary** (I-29):

1. The contract accepts a voucher only while `now <= valid_until + SETTLE_GRACE` for its key.
2. `Session` and every `Paid` entry of that key live at least until that ledger.
   - A TTL is never shortened.
   - Revocation lowers `valid_until`, which only shortens the acceptance window.
3. When the window closes, no voucher under the key can be accepted. The entries can then expire safely.
4. `key_id` values are never reused for a reader (I-28), and the payload binds `public_key`. So an expired key's vouchers cannot become valid again under a new registration.

**Effect on rent.** This design removes persistent rent for each pair. In the
feasibility build, temporary `Session` and `Paid` entries cut the rent for each
new pair by about 74%, from about 2.24 M to 0.58 M stroops. These figures come
from the SDK fee estimator, which uses rates from before the October 2026
halving, so the absolute values are overstated.

## 3.4 Voucher format and signing domain

The signed message is the XDR encoding of `VoucherPayload` as an `ScVal::Map`,
produced by `soroban_sdk::xdr::ToXdr`. A `#[contracttype]` struct encodes as a
map with `Symbol` keys in ascending order:

| Key             | Value                                             |
| --------------- | ------------------------------------------------- |
| `cumulative`    | `I128`                                            |
| `domain`        | `Symbol("quilltip_tab_v1")`                       |
| `key_id`        | `U32`                                             |
| `network_id`    | `Bytes(32)`: SHA-256 of the network passphrase    |
| `public_key`    | `Bytes(32)`: the session key's ed25519 public key |
| `reader`        | `Address`                                         |
| `receipts_root` | `Bytes(32)`                                       |
| `tab`           | `Address`: the Tab contract                       |
| `writer`        | `Address`                                         |

**Size.**

- The payload begins `00000011 00000001 00000009` (`SCV_MAP`, present, 9 entries).
- Its length depends on the address types. An account address (`G…`) encodes 4 bytes longer than a contract address (`C…`).
- The shared test vectors fix the exact bytes for G/G, G/C and C/C reader and writer pairs. Without `public_key`, the C/C payload measured 404 bytes.

**Signatures.**

- Session key: an ed25519 signature over these bytes directly, with no pre-hash.
- Acceptor: an ed25519 signature over the XDR of `AcceptancePayload`, whose `payload_hash` is the SHA-256 of these bytes.

**Domain separation.** `domain`, `network_id`, `tab` and `public_key` bind a
voucher to one protocol, network, Tab instance and session key (I-14).

**Client encoding.**

- The client builds the map with `xdr.ScVal.scvMap`, writing the sorted entries explicitly.
- CI compares the result byte for byte with `voucher_payload` for the shared vectors.

**Monotonicity and replay rules:**

1. Within one `(reader, key_id, writer)`, `cumulative` strictly increases. A settled voucher never settles again: `Paid >= cumulative` gives `STALE`.
2. A newer voucher supersedes all earlier ones. The writer is owed `cumulative - Paid`, never more.
3. Counters restart at 0 for every new `key_id`. `key_id` is never reused (I-28).

## 3.5 Session keys

1. **Generation.**
   - The client generates an ed25519 key pair with WebCrypto (`Ed25519`, non-extractable). It stores the key pair in IndexedDB, keyed by user, network and tab contract.
   - No fallback key (#764). A browser that cannot make or store the non-extractable key gets no session key and tips from the wallet. An `@noble/curves` key with the private key in IndexedDB is made only in test fixtures; keys of that kind made before this rule are marked `extractable` in Convex and keep working until they expire or are revoked.
   - Non-extractable stops a script from copying the key, not from using it. The limits below therefore apply to every key.
2. **Registration.** One wallet-signed `register_key` or `open_session` per key.
   - App default lifetime: 7 days. Contract maximum: 30 days.
   - Default `spend_limit`: `min(balance, 500,000,000)` stroops (50 XLM).
3. **Convex limits on acceptance.**
   - Per reader per UTC day: `TAB_DAILY_LIMIT` (default 200,000,000 stroops, 20 XLM).
   - Per tip: at most `TAB_TIP_MAX` (default 50,000,000 stroops, 5 XLM).
   - Per tip: at least the Core `min_tip` of the token.
   - The writer must be the registered author of a registered article with no splits.
4. **Rotation.** The reader registers a new key and signing moves to it. The old key's accepted vouchers still settle. Convex stops accepting under a key 1 day before `valid_until`.
5. **Revocation.** `revoke_key` from the wallet. Convex stops accepting under the key when the user revokes in the app, or when the `KeyRevoked` event arrives.
6. **Loss** (cleared site data, or iOS storage eviction). The reader registers a new key. Accepted vouchers still settle. A key whose local ledger is missing is never used again ([section 5.6](05-flows-and-admin.md#56-tab-tip)).
7. **Exposure bound.**
   - A script running in the app origin can sign vouchers with the key handle. Those vouchers settle only through Convex acceptance: the settler path, or `settle_own` with a countersignature.
   - The loss is therefore bounded by the Convex limits above, the key's `spend_limit` and its lifetime.
   - The content security policy issue removes `'unsafe-inline'` scripts, reducing the chance of such a script ([section 8.8](08-testing-and-deployment.md#88-issue-map)).

## 3.6 Receipts and Merkle root

Each tab tip produces a receipt. Receipts stay off-chain in Convex. The voucher
anchors them through `receipts_root`.

```rust
#[contracttype] // defined in quilltip-shared; never stored on chain
pub struct TipReceipt {
    pub amount: i128,               // gross, > 0
    pub article_id: BytesN<32>,
    pub client_ref: BytesN<16>,
    pub content_hash: BytesN<32>,
    pub cumulative_after: i128,     // Σ amount for seq 1..=this seq
    pub highlight_id: Option<BytesN<32>>,
    pub seq: u32,                   // 1, 2, 3 … per (reader, key_id, writer)
}
```

**Leaf.** `leaf = SHA-256(SHA-256(xdr(ScVal::Map(TipReceipt))))`. The double
hash prevents a 64-byte leaf from being read as an inner node.

**Tree.**

1. Order the leaves by `seq`.
2. At each level, hash adjacent pairs as `SHA-256(min(a,b) ‖ max(a,b))` (bytewise comparison). This is the OpenZeppelin `commutative_hash_pair` rule.
3. Carry an odd final node up unchanged.
4. The root of one leaf is the leaf itself.

**Verification.**

- Proofs verify with OpenZeppelin `crypto::merkle::Verifier<Sha256>` in Rust.
- Convex and the client use a TypeScript port, built on `@noble/hashes`, which the shared vectors check.
- A verifier MUST recompute the leaf from the receipt. It MUST NOT accept a leaf hash supplied by a third party.

**Coverage.**

- A voucher's `receipts_root` covers all receipts of its `(reader, key_id, writer)`, from `seq` 1 to `n`.
- `cumulative` equals receipt `n`'s `cumulative_after`.
- At most `MAX_RECEIPTS_PER_PAIR = 256` receipts are allowed per pair. After that, the client rotates the key.
- At most `MAX_WAITING_TIPS = 60` of them can wait for settlement at one time. Convex refuses the next tip with `TAB_NOT_READY`, before it writes anything, until older tips of the pair are paid. One settled event marks every tip it pays in one Convex mutation, and that mutation has a limit.
- Convex stores the pair's leaf hashes on its `tabVouchers` row, so a submission reads one document.

## 3.7 Liveness and disputes

**No dispute game.** The channel is one-directional and cumulative. The latest
voucher always dominates. The reader cannot lower a signed amount, and the
writer cannot collect more than the signed cumulative. Disputes about which tip
a payment was for are settled off-chain, by Merkle proof against the anchored
root.

**Writer recourse:**

- The contract accepts a countersigned latest voucher from the writer through `settle_own`.
- The Convex queries `getLatestVouchersForWriter` and `writerVoucherPage` return those vouchers to the signed-in writer, only for pairs that are stuck. A pair is stuck when its oldest unpaid tip was accepted more than 24 hours ago, when it is parked since that tip, or when its key's settle window ends within 2 days.
- An export of a stuck pair holds the reader's public Stellar address, because `settle_own` takes it (`Voucher.reader`). It holds no name, article, passage, message or receipt. A pair that settles in the normal way is in no export, and nothing in the answer shows that it was left out.
- **Not built:** no page calls that query, stores a voucher or offers it for download. Until one does, a writer cannot use `settle_own` from Quilltip.

Settlement through `settle_own` does not need the settler to be live. It does
need the writer to have fetched the voucher while Convex was reachable. This
dependency on Convex is stated, not removed.

| Risk                               | Bound                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pause                              | No effect on settlement or exits (I-27).                                                                                                                                                                                                                                                                                                                      |
| Reader withdraws before settlement | The withdrawal waits `WITHDRAW_DELAY` (3 days). Convex settles every pair of a closing account first.                                                                                                                                                                                                                                                         |
| Settler outage                     | The design tolerates an outage of up to `WITHDRAW_DELAY` (3 days) with no writer action, and up to `SETTLE_GRACE` (7 days) with `settle_own`. Alerts fire at 5 minutes of settler lag and again at 1 hour.                                                                                                                                                    |
| Key expires before settlement      | Convex stops accepting 1 day before `valid_until`. The settler orders due pairs by the soonest end of the settle window (`valid_until + SETTLE_GRACE`) and alerts while unsettled value is within 2 days of it. Once the window has ended, the remaining receipts become `UNPAID`, whatever the account status, and the reader's reserved amount is released. |
| Short balance                      | Convex refuses vouchers beyond `balance − outstanding`. If one settles short anyway, the shortfall stays collectable by the same voucher after a deposit.                                                                                                                                                                                                     |
| Shortfall ordering                 | When several writers are owed from one short balance, the settler pays receipts in order of `ACCEPTED` time, oldest first. This is a stated rule, not a contract invariant.                                                                                                                                                                                   |
| Account closed with a shortfall    | Once the key window is over, the remaining receipts become `UNPAID`, as for any account. The writer sees "the reader's tab closed before this tip settled".                                                                                                                                                                                                   |

## 3.8 Settlement policy (Convex settler)

**Cadence.** An accepted tip schedules one settler run: 1 second later when no
tip came in the last minute, else 15 seconds later. Tips accepted before the
run join it, and the first acceptance after it starts the next. A run settles every pair that is ready when it
starts. A run that paid at least one pair and left pairs due starts the next
run at once, up to 20 more runs: a chain is at most 21 runs and 672
vouchers, and the next fallback run starts a new one. A run whose
transaction confirmed and paid nothing starts no chain. A cron runs every
minute as the fallback, by the due rules below. Every run holds a
single-flight lease, so only one settlement or automatic-claim submission is
in flight per settler account.

**How long a tip can wait.** Normally the delay plus one run: under a minute.
When that does not happen:

- A run was lost and released the lease (an RPC error, a thrown run): the
  fallback takes the pair once it is 30 s old, so within about 2 minutes.
- A run stopped while it held the lease (the process ended, or the action
  timed out): every run ends `busy` until the lease lapses after 8 minutes,
  so within about 9 minutes.
- A transaction was sent and never lands: no new settlement is sent until
  its time bound (5 minutes, plus 30 s) has passed on chain, so within
  about 7 minutes.
- The RPC is down, the settler account is empty or its key is missing: no
  bound. The fallback retries every minute and the lag alert fires at 5
  minutes.

`TAB_SETTLE_AFTER_ACCEPT_MS` sets one delay for every run (1 s to 10 min), also
after a quiet minute. The value `off` holds settlement, for maintenance: no run
follows an acceptance, and the cron applies rules 3 and 4 only. Rules 1 and 2
steer only the fallback run: a run that follows an acceptance settles every
ready pair.

**When a pair is due for the cron.** A `(reader, key_id, writer)` pair is due
when any of these holds:

1. Its oldest unsettled receipt is older than 30 s (`TAB_SETTLE_DUE_AGE_MS`).
2. Its unsettled amount is at least 50,000,000 stroops (5 XLM)
   (`TAB_SETTLE_DUE_AMOUNT`).
3. The reader has a pending withdrawal.
4. The key is within 2 days of the end of its settle window.

**Batch order.** Each batch holds up to 32 vouchers:

1. Closing accounts first.
2. Then by the soonest end of the key's settle window.
3. Then by the age of the oldest unsettled receipt.

A batch also ends before the pair that would bring its waiting tips above 60
(`MAX_SETTLE_TIPS`), or all tips of its pairs, the paid ones too, above 500
(`MAX_SETTLE_HISTORY`): Convex records a settlement in one mutation, and that
mutation can look up and read only so much. The first pair always goes,
whatever its counts. The next batch starts with the pair that found no room.

**Pairs that cannot settle now.** They never take a place in a batch:

- A pair skipped as `SHORTFALL`, or paid short (`paid_after < cumulative`:
  the balance or the key's headroom ran out), waits until the reader deposits
  again. A short payment parks it at once, unless an absolute balance from
  after the payment is already applied.
- A pair whose settle window has ended becomes `UNPAID`, once the indexer has
  applied every ledger up to the end of the window.
- A pair that a confirmed settlement skipped for a reason the settler does
  not handle (`NOT_ACCEPTED`, or a code it does not know), or did not answer
  for at all, is parked: its receipts stay accepted, the reader's reservation
  stays, and `TAB_SETTLER_PAIR_PARKED` is logged. Sent again at once it would
  be skipped again ahead of pairs that can settle. The fallback run puts it
  back in the queue one hour after it was parked, after every pair that was
  never parked, at most 6 times; the reader's next deposit puts it back as
  well. After the sixth return it stays parked, and if nothing changes
  before its settle window ends, it becomes `UNPAID` like any pair. The
  writer's earnings read counts parked pairs apart from short ones
  (`parkedPairs`, `oldestParkedAt`), and `tabSettlement:parkedPairs` gives
  operators the count and the oldest. The writer's latest countersigned
  voucher for a parked pair stays available
  (`tabs:getLatestVouchersForWriter`), so the writer can submit it with
  `settle_own` ([section 3.7](#37-liveness-and-disputes)). If the pair was
  parked before, was paid and has a new tip since, that export begins 24
  hours after the new tip.
- A pair that would cost too much waits in the queue. The limit is 0.7 XLM of
  network fee for each pair in the batch, as simulated and again when it is
  signed. A batch over it is taken apart, so a dear pair does not hold up the
  others. Its receipts stay accepted, the reader's reservation stays, and
  every run asks the price again (`TAB_SETTLER_FEE_CEILING`). A pair due by
  rule 3 or 4 cannot wait: it settles alone and first, for up to 100 XLM, but
  never takes the account under its alert balance. Over that too, nothing is
  sent and `TAB_SETTLER_TIP_AT_RISK` is logged in every run. If the price
  stays there until the reader takes the balance out, or until the window
  ends, the pair becomes `UNPAID` and the writer loses the tip.
- A pair whose voucher fails the pre-checks, or fails simulation on its own
  for a reason that voucher causes (an invalid signature, `AccountMissing`,
  `Overflow`), becomes `REJECTED` for review. A failure that every voucher
  shares (for example a missing `settler` role) stops the run and rejects
  nothing.

**Submission steps** ([section 3.2](#settlement)):

1. Run the pre-checks.
2. Simulate.
3. Bisect on failure, and on a fee over the limit.
4. Sign within the limit, and submit.
5. Apply the `TabSettled` and `VoucherSkipped` events.

**Tips that need a person.** The health answer's `needsAttention` is true
while a pair that cannot wait stays unpaid for about 15 minutes (its balance is
closing, or its window ends within 2 days), and while a parked pair is unpaid.
It is read from the stored pairs, not from the log
(`convex/lib/chain/tipAlerts.ts`).

**Balance alert.** An alert fires when the settler account's XLM balance falls
below 50 XLM.

**Expiry alert.** An alert fires on every run while a pair with unsettled value
is within 2 days of the end of its settle window.

## 3.9 Events

| Event                                                 | Topics                                | Data                                                                                                                                                            |
| ----------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Deposited`                                           | `deposited`, `reader`                 | `amount`, `balance_after`                                                                                                                                       |
| `KeyRegistered`                                       | `key_registered`, `reader`            | `key_id`, `public_key`, `valid_until`, `spend_limit`                                                                                                            |
| `KeyRevoked`                                          | `key_revoked`, `reader`               | `key_id`, `valid_until`                                                                                                                                         |
| `TabSettled`                                          | `tab_settled`, `reader`, `writer`     | `key_id`, `cumulative`, `paid_after`, `gross`, `fee`, `receipts_root`, `by_writer` (bool). Derived: `net = gross - fee`, `shortfall = cumulative - paid_after`. |
| `VoucherSkipped`                                      | `voucher_skipped`, `reader`, `writer` | `key_id`, `cumulative`, `reason` (u32: 1 `KEY_UNKNOWN`, 2 `KEY_EXPIRED`, 3 `STALE`, 4 `SHORTFALL`, 5 `NOT_ACCEPTED`)                                            |
| `Claimed`                                             | `claimed`, `recipient`                | `amount`                                                                                                                                                        |
| `WithdrawStarted`                                     | `withdraw_started`, `reader`          | `balance`, `unlock_ledger`                                                                                                                                      |
| `WithdrawCancelled`                                   | `withdraw_cancelled`, `reader`        | `balance`                                                                                                                                                       |
| `Withdrawn`                                           | `withdrawn`, `reader`                 | `amount`                                                                                                                                                        |
| `LimitsSet`, `TreasurySet`, `AcceptorSet`, `Migrated` | name only                             | new values                                                                                                                                                      |

## 3.10 Errors (`TabError`, 30–69)

| Code | Name                  | Code | Name                    |
| ---- | --------------------- | ---- | ----------------------- |
| 30   | `InvalidAmount`       | 39   | `NothingToWithdraw`     |
| 31   | `BelowMinimumDeposit` | 40   | `WithdrawPending`       |
| 32   | `BalanceCapExceeded`  | 41   | `WithdrawLocked`        |
| 33   | `InvalidKeyExpiry`    | 42   | `NoWithdrawPending`     |
| 34   | `InvalidKey`          | 43   | `Overflow`              |
| 35   | `KeyNotFound`         | 44   | `AlreadyMigrated`       |
| 36   | `BatchEmpty`          | 45   | `InvalidLimits`         |
| 37   | `BatchTooLarge`       | 46   | `AdminRenounceDisabled` |
| 38   | `WrongWriter`         | 47   | `AccountMissing`        |

Grants (section 3.12): 48 `GrantCapAboveAmount`, 49 `GrantAccountInUse`, 50 `GrantKeyNotLive`, 51 `GrantNotStarted`, 52 `GrantNothingToKey`, 53 `GrantLimitsUnset`, 54 `GrantDailyCapReached`, 55 `GrantReaderCapReached`, 56 `GrantKeyCapExceeded`, 57 `InvalidGrantLimits`.

`GrantKeyCapExceeded` (56) has two meanings, told apart by the call that returns it: from `grant_session`, the gift's `amount` (or its `spend_limit`) is above `key_cap`, which is a settings mismatch; from `grant_gift` with `Raise`, the live key is already at `key_cap`, and a `New` key is the way on. A `New` key is never refused with 56: it is capped.

## 3.11 Resource bounds (measured)

These figures come from feasibility builds under the SDK's mainnet
per-transaction limits. Every reader and writer is distinct, and the
measurements are in steady state. Instruction counts were taken in native test
mode. The same contract registered as Wasm used about 35% more instructions in
an independent run: 45.0 M at 32 vouchers.

| Path and vouchers                          | Instructions (native) | Write entries |   Write bytes | Event bytes | Result                       |
| ------------------------------------------ | --------------------: | ------------: | ------------: | ----------: | ---------------------------- |
| `settle`, 32                               |                33.3 M |           130 | 26,204–29,020 |      13,696 | fits (the cap, 16% headroom) |
| `settle`, 36                               |                39.2 M |           146 |        29,452 |      15,408 | fits                         |
| `settle`, 38                               |                     — |           154 |             — |      16,264 | fits (independent run)       |
| `settle`, 39 to 40                         |                     — |             — |             — |    > 16,384 | rejected                     |
| `settle_own`, 32 (two ed25519 per voucher) |                47.1 M |           130 |        26,204 |      13,696 | fits                         |

- Write bytes differed between the two independent builds (26,204 against 29,020) because of struct shapes. Both are far below 132,096.
- The resource test MUST record the figures for the CLI-built Wasm. It MUST confirm that 32 vouchers stay at or below 14,000 event bytes and 200 write entries, for both `settle` and `settle_own`.

## 3.12 Grants (practice money)

These calls let a newcomer's first tip go out with no signature from the reader. The practice treasury holds the `grantor` role. It gives the reader a balance and registers the device key that the reader's browser made. The key's cap is the whole gift.

| Function                                                                             | Auth                     | Paused  | Preconditions                                                                                                                                                                                                                                                                                                                                                                                                                  | Effects and events                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------ | ------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grant_session(funder, reader, amount, public_key, valid_until, spend_limit) -> u32` | `funder` holds `grantor` | blocked | `spend_limit <= amount` (`GrantCapAboveAmount`); the `register_key` checks; `valid_until <= now + MAX_GRANT_KEY_LIFETIME` (`InvalidKeyExpiry`); the `deposit` checks; the reader has no balance, no key and no withdrawal (`GrantAccountInUse`)                                                                                                                                                                                | SAC `transfer(funder, tab, amount)`; `balance += amount`; `Gift += amount`; registers the key (always id 0) and marks it `Granted`. Emits `Deposited`, `KeyRegistered` and `SessionGranted`.                                                                                                                                                                                                                              |
| `grant_gift(funder, reader, amount, key: GiftKey) -> u32`                            | `funder` holds `grantor` | blocked | `Raise(id)`: that key is `Granted`, not revoked and not past `valid_until` (`GrantKeyNotLive`), and `amount > 0` (`GrantNothingToKey`). `New(public_key, valid_until)`: the reader was granted before (`GrantNotStarted`), the `register_key` checks and the lifetime cap. `amount > 0`: the `deposit` checks and no withdrawal pending (`WithdrawPending`). `amount == 0`: only `New`, with `Gift > 0` (`GrantNothingToKey`). | With `amount > 0`: SAC `transfer(funder, tab, amount)`, `balance += amount`, `Gift += amount`. `Raise`: that key's `spend_limit += amount`; emits `Deposited`, `GrantKeyRaised` and `GiftGranted`. `New`: registers a new key capped at the whole `Gift` after the call and at `key_cap`, and marks it `Granted`; emits `Deposited` (with an amount), `KeyRegistered` and `SessionGranted`. Returns the granted key's id. |
| `gift(reader) -> i128`, `is_granted_key(reader, key_id) -> bool`                     | none                     | n/a     |                                                                                                                                                                                                                                                                                                                                                                                                                                | Views. `gift` never reads above the balance.                                                                                                                                                                                                                                                                                                                                                                              |

`GiftKey` is `Raise(u32)` or `New(BytesN<32>, u32)`. A gift always lands on a granted key, so a gift can always be tipped: `New` with no amount gives an unspent gift a key on a new phone, or after its key ended.

The rules every grant follows:

- **G-1: two pots; a grant never reduces, locks or redirects money the reader added.**
  - A `Granted` key spends the gift only. Any other key spends the reader's own money (`balance − Gift`) only. A tip is paid from one pot, never split.
  - `withdraw_start` needs `balance > Gift`.
  - `withdraw` pays `balance − Gift` and leaves the gift in the balance, where it can still be tipped and is never withdrawn.
  - No gift with money lands on an account with a pending withdrawal. `New` with no amount moves no money and leaves a pending withdrawal unchanged.
- **G-2: a granted key spends only gift, at most its cap, and lives at most `MAX_GRANT_KEY_LIFETIME` (7 days).** In `settle`, the payable amount for a `Granted` key is `min(delta, Gift, headroom)`, and for any other key `min(delta, balance − Gift, headroom)`.
- **G-3: `grant_session` only onto an unused account.** This also refuses a replay.
- **G-4: pause blocks both calls.**
- **G-5: fees and settlement work as for any other tip.**
- **G-6: `Gift <= balance` always.** Code without these rules (a rollback) can lower the balance and leave `Gift` as it was. Every call that reads `Gift` with the account then lowers the stored `Gift` to the balance first (`gift_within`), so a stale gift never pays out or holds back money that is not there.
- **G-7: a gift lands only on a granted key.** `Raise` raises only a live granted key, by exactly the gift. `New` keys a reader who was granted before. Revoking a granted key leaves `Gift` unchanged, so the gift never becomes withdrawable.
- **G-8: a mark never attaches to a key the reader approved.** Key ids come from `next_key_id`, which only grows, and accounts are never removed, so an id is never reused. Only a grantor's call writes a mark, each on the new id it registers.
- **G-9: settle order never decides whether an accepted tip is paid.** With each tip held to its own pot, every order of `settle`, `settle_own` and a batch pays every tip the server accepted in full.

What the chain enforces and what only the server does:

- **The chain:** everything in G-1 to G-9. A granted key, hostile or stolen, can cost at most the unspent gift of that reader. It can never touch the reader's own money.
- **A stolen grantor key:** it can register keys on readers who were granted before and fund new gifts from its own balance. It can also pay the treasury's own balance out directly, in an ordinary payment the Tab never sees. Settling tips needs the settler role or an acceptor signature, so with a settler or acceptor key as well it can also spend unspent gifts through granted keys. The loss is bounded by the treasury's own balance and the unspent gifts, never a reader's own money. Keep the treasury's balance small: it is the bound. Alone, it can also fill a reader's balance to `max_balance` with a gift on its own key, which blocks that reader's deposits; the admin's `set_limits` lifts the block.
- **The server only:** which device key is granted (the browser's key, from the signed-in request); a reader's daily and total caps; one gift per press of the current offer; later gifts within a quarter of the day's budget; at most two new keys a day; a per-user window; the daily treasury budget; the treasury balance floor; the kill switch; the reservation per pot. No tips to yourself is a server rule for all money.

Storage:

- `Gift(Address)` is a persistent `i128`, removed when it reaches 0. A reader with no entry reads as 0.
- `Granted(Address, u32)` is persistent, extended once, when it is written. A persistent entry is archived, never deleted, and an archived entry cannot read as absent, so the mark always outlives its key's temporary `Session` entry. A granted key therefore never becomes an ordinary key. This does not depend on any network TTL setting, nor on `SETTLE_GRACE` or a key's `valid_until` staying as they are.
- Rent: `Gift` is written by grants and granted-key settlements only, and the first mark only when written, so own-key settlements do not refresh them. After about 120 days without one of those writes they are archived, and the next call for that reader that reads them pays to restore them. No safety effect: an archived entry never reads as absent.
- `ReaderAccount`, `SessionKey` and the schema version are unchanged, so no migration is needed. The test `upgrade_v3` writes state with the previous testnet code, upgrades in place and checks this.

Events:

| Event            | Topics                                | Data                                            |
| ---------------- | ------------------------------------- | ----------------------------------------------- |
| `SessionGranted` | `session_granted`, `funder`, `reader` | `key_id`, `amount`, `spend_limit`, `gift_after` |
| `GiftGranted`    | `gift_granted`, `funder`, `reader`    | `amount`, `gift_after`                          |
| `GrantKeyRaised` | `grant_key_raised`, `reader`          | `key_id`, `spend_limit` (the new cap)           |

`SessionGranted` comes from `grant_session` and from `grant_gift` with `New` (`amount` may be 0). `gift_after` is absolute in both grant events. `TabSettled` carries no gift: the indexer lowers its gift only for a granted key's settlement, applies a grant event only when it is newer than the one that set the gift, and the reconciliation reads `gift(reader)`.

`WithdrawStarted.balance` is still the whole balance. After `Withdrawn`, the balance is the unspent gift; the indexer derives it.

Errors: 48 `GrantCapAboveAmount`, 49 `GrantAccountInUse`, 50 `GrantKeyNotLive`, 51 `GrantNotStarted`, 52 `GrantNothingToKey`.

### Grant limits

The admin bounds the grants made through the Tab: per reader, per key and per UTC day. These limits do not bound the account that holds the grantor role. A grant pulls money from the funder's own account, and the same key can pay that money out directly, without the Tab; so the funder's balance stays the bound on a stolen grantor key (see "What the chain enforces" above). There is no total over all days.

| Function                                                   | Auth  | Preconditions                     | Effects and events                                                      |
| ---------------------------------------------------------- | ----- | --------------------------------- | ----------------------------------------------------------------------- |
| `set_grant_limits(daily_cap, reader_cap, key_cap)`         | admin | each `> 0` (`InvalidGrantLimits`) | Stores `GrantLimits`. Emits `GrantLimitsSet` on every call.             |
| `grant_limits() -> Option<GrantLimits>`                    | none  |                                   | View. `None` until the admin sets them.                                 |
| `grant_day() -> GrantDay`, `granted_total(reader) -> i128` | none  |                                   | Views: the current grant day and what it gave; what a reader was given. |

The rules, checked in `grant_session` and `grant_gift` before any transfer:

- **L-1: with no limits set, every grant is refused** (`GrantLimitsUnset`). After an in-place upgrade from code without limits, grants stay refused until the admin sets them.
- **L-2: only the admin sets the limits.** A grantor cannot raise them.
- **L-3: a daily budget.** A grant day is the ledger's close time in whole days since the Unix epoch, `timestamp / 86_400` (a UTC day). The amounts of all grants on one grant day never add up to more than `daily_cap` (`GrantDailyCapReached`). A new grant day starts at 0, so grants on either side of 00:00 UTC can add up to twice `daily_cap` within two ledgers.
- **L-4: a per-reader total.** The amounts granted to one reader, ever, never add up to more than `reader_cap` (`GrantReaderCapReached`).
- **L-5: a per-key cap.** `grant_session` refuses an `amount` or a `spend_limit` above `key_cap`, and a `Raise` that would take a key above it (`GrantKeyCapExceeded`). A `New` key is capped at `min(gift after the call, key_cap)`: it is never refused for the cap.
- **L-6: a refused grant changes nothing.** The call fails, so its transfer and its counts are rolled back. A grant with no money (`New` with `amount == 0`) counts nothing.
- **L-7: only grants read the limits.** No value of the limits can stop a granted key's tips from settling, a withdrawal or a revocation. Because a `New` key is capped rather than refused, a lowered `key_cap` never leaves a gift without a key that can spend it; a gift above `key_cap` takes more than one key. How many keys a reader gets, and re-keying a gift with no money (`New` with `amount == 0`, which counts nothing), are limited by the server only.

Arithmetic is checked (`Overflow`). A refused call cannot publish an event, because a failed invocation's events are discarded with its state; a refusal is visible as its error code in the transaction result. Besides 53 to 57, a grant can be refused with other codes, among them 31 (`BelowMinimumDeposit`), 32 (`BalanceCapExceeded`), 33 (`InvalidKeyExpiry`), 34 (`InvalidKey`), 40 (`WithdrawPending`), 43 (`Overflow`), 48 to 52 (the grant rules above), 1000 (paused) and 2000 (the caller lacks the grantor role, checked before the limits).

Storage: `GrantLimits` and `GrantDay` in instance storage, and `GrantedTotal(Address)`, a persistent `i128` extended when written. They are new `TabKey` variants. `TabConfig` and every earlier entry are unchanged, so no migration is needed (`SCHEMA_VERSION` stays 1).

| Event            | Topics             | Data                                 |
| ---------------- | ------------------ | ------------------------------------ |
| `GrantLimitsSet` | `grant_limits_set` | `daily_cap`, `reader_cap`, `key_cap` |

Errors: 53 `GrantLimitsUnset`, 54 `GrantDailyCapReached`, 55 `GrantReaderCapReached`, 56 `GrantKeyCapExceeded`, 57 `InvalidGrantLimits`.

The limits bound what a grant through the Tab gives: at most `daily_cap` a UTC day, `reader_cap` per reader and `key_cap` per key. They do not bound a stolen grantor key, which can move its own account's balance without the Tab. That balance stays the bound, so keep it small.

Rollback to code without these rules, and forward again:

1. Switch grants off.
2. Wait until every granted key has ended: its `valid_until` plus `SETTLE_GRACE`, or revoked. Before that, the older code treats a granted key as an ordinary key that spends own money.
3. Then roll back. Under the older code every unspent gift can be withdrawn, and the own and gift split is not kept.
4. Rolling forward again is safe for the money (G-6): no stale gift pays out or holds back money that is not there. It does not restore the split: money the older code moved is not labelled again.
