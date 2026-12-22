// Run with Bun after the integration runner has started standalone Quickstart.
// Only ephemeral local accounts. No browser, passkey provider or sponsor backend.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  authorizeEntry,
  Keypair,
  nativeToScVal,
  Operation,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { contractErrorEvent } from '../../lib/stellar/v2/failure-events'
import {
  Harness,
  LOCAL_PASSPHRASE,
  XLM,
  events,
  scAddress,
} from '../../scripts/integration/harness'

const [mode, wasm] = process.argv.slice(2)
assert((mode === 'legacy' || mode === 'checked') && wasm)
const checked = mode === 'checked'
const h = new Harness()
await h.assertLocalNetwork()
const [admin, first, second] = (await h.accounts(3)) as [
  Keypair,
  Keypair,
  Keypair,
]
const token = h.ensureNativeSac(admin)
const tab = h.deploy(h.uploadWasm(wasm, admin), admin, {
  admin: admin.publicKey(),
  pauser: admin.publicKey(),
  upgrader: admin.publicKey(),
  settler: first.publicKey(),
  treasury: second.publicKey(),
  token,
  max_balance: String(BigInt(1000) * XLM),
  min_deposit: String(XLM),
  acceptor_key: randomBytes(32).toString('hex'),
})
const u32 = (n: number) => nativeToScVal(n, { type: 'u32' })
const amount = nativeToScVal(XLM, { type: 'i128' })
const bytes = (b: Buffer) => xdr.ScVal.scvBytes(b as never)
const log = (data: unknown) =>
  console.log(
    JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? String(v) : v))
  )
log({ mode, tab, token })
for (const session of [false, true]) {
  const reader = await h.account()
  const id = reader.publicKey()
  const address = scAddress(id)
  const publicKey = randomBytes(32)
  const key = bytes(publicKey)
  const until = u32((await h.latestLedger()) + 1000)
  const method = session ? 'open_session' : 'deposit'
  const terms = session
    ? [address, amount, key, until, amount]
    : [address, amount]
  const call = async (
    source: Keypair,
    fn: string,
    args: xdr.ScVal[],
    auth?: xdr.SorobanAuthorizationEntry[]
  ) =>
    new TransactionBuilder(await h.server.getAccount(source.publicKey()), {
      fee: '1000000',
      networkPassphrase: LOCAL_PASSPHRASE,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: tab,
          function: fn,
          args,
          auth,
        })
      )
      .setTimeout(180)
      .build()
  const state = async () => ({
    account: (await h.invokeRaw(tab, 'account', [address], first)) as {
      balance: bigint
      withdraw_unlock: number
      next_key_id: number
    },
    gift: await h.invokeRaw(tab, 'gift', [address], first),
    wallet: await h.balance(id),
    held: await h.balance(tab),
  })
  async function submit(
    label: string,
    tx: Transaction,
    source: Keypair,
    expected: 'success' | 'host' | 58 | 61 = 'success'
  ) {
    const sourceBefore = await h.balance(source.publicKey())
    tx.sign(source)
    const hash = Buffer.from(tx.hash()).toString('hex')
    // Keep the envelope hash locally. Ignore the submit reply and recover from RPC.
    await h.server.sendTransaction(tx)
    const result = await h.server.pollTransaction(hash, { attempts: 30 })
    assert(result.status !== 'NOT_FOUND', hash)
    const sourceSpent = sourceBefore - (await h.balance(source.publicKey()))
    const success = expected === 'success'
    let diagnosticSource = 'parsed'
    let diagnostics = result.diagnosticEventsXdr ?? []
    // Some RPC versions nest diagnostics under events. The parsed result
    // exposes only the top-level form, so read the same hash in raw form.
    if (!success && diagnostics.length === 0) {
      const raw = (await h.server._getTransaction(hash)) as {
        events?: { diagnosticEventsXdr?: string[] }
        diagnosticEventsXdr?: string[]
      }
      diagnosticSource = raw.events?.diagnosticEventsXdr ? 'raw.events' : 'raw'
      diagnostics = (
        raw.events?.diagnosticEventsXdr ??
        raw.diagnosticEventsXdr ??
        []
      ).map((e) => xdr.DiagnosticEvent.fromXdr(e, 'base64'))
    }
    const refusal = contractErrorEvent(diagnostics)
    const receipt =
      result.status === 'SUCCESS'
        ? events(result).filter((e) => e.contractId === tab)
        : []
    log({
      method,
      label,
      source: source.publicKey(),
      hash,
      ledger: result.ledger,
      status: result.status,
      fee: result.resultXdr.feeCharged,
      resultXdr: result.resultXdr.toXdr('base64'),
      sourceSpent,
      refusal,
      diagnostics: diagnostics.map((e) => e.toXdr('base64')),
      diagnosticSource,
      diagnosticEvents: diagnostics,
      receipt,
      state: await state(),
    })
    assert.equal(result.status, success ? 'SUCCESS' : 'FAILED')
    if (source !== reader)
      assert.equal(sourceSpent, result.resultXdr.feeCharged)
    if (!success) {
      assert.equal(result.events.contractEventsXdr.flat().length, 0)
      if (expected === 'host') {
        assert.equal(refusal, null)
        assert(
          diagnostics.some(({ event }) => {
            const body = event.body
            if (body.type !== 'v0') return false
            const error = body.v0.topics[1]
            return error?.type === 'scvError' && error.error.type === 'sceAuth'
          }),
          label
        )
      } else
        assert.deepEqual(refusal, { contractId: tab, code: expected }, label)
    }
    return receipt
  }
  async function direct(fn: string, args: xdr.ScVal[]) {
    return submit(
      fn,
      (await h.server.prepareTransaction(
        await call(reader, fn, args)
      )) as Transaction,
      reader
    )
  }
  async function review(
    source: Keypair,
    unlock: number,
    life = 100,
    alternate = false,
    shared?: Buffer
  ) {
    const deadline = shared
      ? shared.readUInt32BE()
      : (await h.latestLedger()) + life
    const ref = shared ?? randomBytes(32)
    ref.writeUInt32BE(deadline)
    const fn = alternate
      ? session
        ? 'deposit_checked'
        : 'open_session_checked'
      : method + (checked ? '_checked' : '')
    const base = alternate
      ? session
        ? [address, amount]
        : [address, amount, key, until, amount]
      : terms
    const args = checked
      ? [...base, u32(unlock), bytes(ref), u32(deadline)]
      : base
    const raw = await call(source, fn, args)
    const sim = await h.server.simulateTransaction(raw)
    assert(rpc.Api.isSimulationSuccess(sim) && sim.result)
    assert.equal(sim.result.auth.length, 1)
    const approval = await authorizeEntry(
      sim.result.auth[0]!,
      reader,
      deadline,
      LOCAL_PASSPHRASE
    )
    const signed = await call(source, fn, args, [approval])
    const tx = (await h.server.prepareTransaction(signed)) as Transaction
    log({
      method,
      fn,
      id,
      unlock,
      deadline,
      ref: ref.toString('hex'),
      reviewLedger: await h.latestLedger(),
    })
    return { tx, signed, ref, deadline, args, fn, approval }
  }
  // Simulate the same arguments without the old credential to separate the
  // contract refusal from host nonce or signature expiration.
  async function reason(
    reviewed: Awaited<ReturnType<typeof review>>,
    code: number
  ) {
    const sim = await h.server.simulateTransaction(
      await call(first, reviewed.fn, reviewed.args)
    )
    assert(rpc.Api.isSimulationError(sim))
    assert(sim.error.includes(`Error(Contract, #${code})`), sim.error)
    log({ method, ref: reviewed.ref.toString('hex'), simulationCode: code })
  }
  async function refuse(
    label: string,
    tx: Transaction,
    source: Keypair,
    expected: 'host' | 58 | 61
  ) {
    const before = await state()
    await submit(label, tx, source, expected)
    assert.deepEqual(await state(), before)
  }
  await direct('deposit', [address, amount])
  const stale = await review(first, 0)
  await direct('withdraw_start', [address])
  const waiting = await state()
  assert(waiting.account.withdraw_unlock > 0)
  if (!checked) {
    // Refresh resources for the cancellation event without changing reader auth.
    const old = await submit(
      'reviewed before wait',
      (await h.server.prepareTransaction(stale.signed)) as Transaction,
      first
    )
    assert(old.some((e) => e.name === 'withdraw_cancelled'))
    assert.equal((await state()).account.withdraw_unlock, 0)
    await submit(
      'fresh authorization for same terms',
      (await review(second, 0)).tx,
      second
    )
    assert.equal((await state()).account.balance, BigInt(3) * XLM)
    continue
  }
  await refuse('wait started', stale.tx, first, 58)
  await reason(stale, 58)
  const removed = await review(first, waiting.account.withdraw_unlock)
  const replaced = await review(second, waiting.account.withdraw_unlock)
  await direct('deposit', [address, amount])
  await refuse('wait removed', removed.tx, first, 58)
  await reason(removed, 58)
  await direct('withdraw_start', [address])
  const before = await state()
  assert.notEqual(
    before.account.withdraw_unlock,
    waiting.account.withdraw_unlock
  )
  await refuse('wait replaced', replaced.tx, second, 58)
  await reason(replaced, 58)
  const unlock = before.account.withdraw_unlock
  const firstLedger = await h.latestLedger()
  const winner = await review(second, unlock)
  const receipt = await submit('other relayer, reply lost', winner.tx, second)
  assert.deepEqual(
    receipt.map((e) => e.name),
    [
      'withdraw_cancelled',
      'deposited',
      ...(session ? ['key_registered'] : []),
      'funding_applied',
    ]
  )
  const balance = before.account.balance + XLM
  for (const event of receipt) assert.equal(event.topics[1], id)
  assert.deepEqual(receipt[0]!.data, { balance })
  assert.deepEqual(receipt[1]!.data, { amount: XLM, balance_after: balance })
  if (session) {
    const registered = receipt[2]!.data as {
      key_id: number
      public_key: Uint8Array
      valid_until: number
      spend_limit: bigint
    }
    assert.equal(registered.key_id, before.account.next_key_id)
    assert(publicKey.equals(registered.public_key))
    assert.equal(registered.valid_until, scValToNative(until))
    assert.equal(registered.spend_limit, XLM)
  }
  const applied = receipt.at(-1)!
  assert.equal(applied.topics[1], id)
  assert.equal(
    Buffer.from(applied.topics[2] as Uint8Array).toString('hex'),
    winner.ref.toString('hex')
  )
  assert.deepEqual(applied.data, {
    amount: XLM,
    expected_unlock: unlock,
    last_valid: winner.deadline,
    ...(session ? { key_id: before.account.next_key_id } : {}),
  })
  // An observer who has only the reader and reference can find the winner.
  const page = await h.server.getEvents({
    startLedger: firstLedger,
    filters: [{ type: 'contract', contractIds: [tab] }],
    limit: 100,
  })
  assert(page.oldestLedger <= firstLedger && page.events.length < 100)
  const matches = page.events.filter(
    (e) =>
      e.topic.length === 3 &&
      scValToNative(e.topic[0]!) === 'funding_applied' &&
      scValToNative(e.topic[1]!) === id &&
      winner.ref.equals(scValToNative(e.topic[2]!))
  )
  assert.equal(matches.length, 1)
  const recovered = matches[0]!
  assert.equal(recovered.txHash, Buffer.from(winner.tx.hash()).toString('hex'))
  assert.deepEqual(scValToNative(recovered.value), applied.data)
  const ordered = (rows: typeof page.events) =>
    rows
      .filter((e) => e.txHash === recovered.txHash)
      .sort((a, b) => a.id.localeCompare(b.id))
  const effects = ordered([...page.events].reverse())
  const complete = (rows: typeof page.events) => {
    const found = ordered(rows)
    return (
      found.length === receipt.length &&
      found.every((e, i) => scValToNative(e.topic[0]!) === receipt[i]!.name)
    )
  }
  assert(complete([...page.events].reverse()))
  for (const effect of effects)
    assert(!complete(page.events.filter((e) => e.id !== effect.id)))
  assert.deepEqual(
    effects.map((e) => ({
      topics: e.topic.map((t) => scValToNative(t)),
      data: scValToNative(e.value),
    })),
    receipt.map(({ topics, data }) => ({ topics, data }))
  )
  log({
    method,
    recovered: recovered.txHash,
    ledger: recovered.ledger,
    eventIds: effects.map((e) => e.id),
  })
  const after = await state()
  assert.deepEqual(after, {
    ...before,
    wallet: before.wallet - XLM,
    held: before.held + XLM,
    account: {
      ...before.account,
      balance: before.account.balance + XLM,
      withdraw_unlock: 0,
      next_key_id: before.account.next_key_id + Number(session),
    },
  })
  const cross = await review(second, 0)
  const other = await review(first, 0, 100, true, cross.ref)
  await submit('zero wait before and after', cross.tx, second)
  await refuse('fresh authorization across methods', other.tx, first, 61)
  await reason(other, 61)
  const once = await review(first, 0)
  const replay = (await h.server.prepareTransaction(
    await call(second, once.fn, once.args, [once.approval])
  )) as Transaction
  await submit('one approval', once.tx, first)
  await refuse('same approval via second source', replay, second, 'host')
  const expired = await review(first, 0, 5)
  while ((await h.latestLedger()) <= expired.deadline)
    await new Promise((resolve) => setTimeout(resolve, 500))
  await refuse('expired', expired.tx, first, 'host')
  await reason(expired, 59)
  const fresh = await review(first, 0)
  const duplicate = await review(second, 0, 100, false, fresh.ref)
  await submit('new review', fresh.tx, first)
  await refuse('same method fresh authorization', duplicate.tx, second, 61)
  await reason(duplicate, 61)
  assert.equal((await state()).account.balance, BigInt(6) * XLM)
}
