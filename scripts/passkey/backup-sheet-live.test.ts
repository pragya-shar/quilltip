/// <reference types="vite/client" />
/**
 * The passkeys sheet's own source (`components/you/passkeys/live.ts`) against
 * the functions it calls: real registrations, real assertions and real signed
 * entries from a software authenticator, checked by the server's code. Only
 * the network is stood in for (`chainOf`).
 */
import { convexTest } from 'convex-test'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  CREATE_HOLD_MS,
  createLivePasskeys,
  type LiveDeps,
} from '../../components/you/passkeys/live'
import type { PromptStep } from '../../components/you/passkeys/flow'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { ActionCtx } from '../../convex/_generated/server'
import {
  runBeginProveBackup,
  runCompleteAddProofAndPrepare,
  runCompleteProveBackup,
  runInspectAccount,
  runPrepareRemoval,
  runStartAddBackup,
  runSubmitAdd,
  runSubmitAddCandidate,
  runSubmitRemoval,
  type BackupPublicChainDeps,
} from '../../convex/lib/passkey/backupPublicFlow'
import {
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'
import {
  checkRegistration,
  type VerifiedRegistration,
} from '../../convex/lib/passkey/webauthn'
import schema from '../../convex/schema'
import {
  createCredential,
  getAssertion,
  type SoftCredential,
} from './authenticator'

const modules = import.meta.glob('../../convex/**/*.*s')
const server = api.passkeyBackupPublic

const ORIGIN = 'http://localhost:3000'
const RP_ID = 'localhost'
const PASSPHRASE = 'Test SDF Network ; September 2015'
const ACCOUNT = 'CA3D5KRYM6CB7OWQ6TWYRR3Z4T7GNZLKERYNZGGA5SOAOPIFY6YQGAXE'
const VERIFIER = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const OTHER = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')
const START = 1_750_000_000_000
const MINUTE = 60_000

type Passkey = { credential: SoftCredential; checked: VerifiedRegistration }
const keyOf = ({ checked }: Passkey) =>
  signerKeyHexFor(checked.publicKeyRaw, checked.credentialId)!

async function newPasskey(userHandle: string): Promise<Passkey> {
  const challenge = 'c2VlZC1jaGFsbGVuZ2U'
  const { credential, response } = await createCredential({
    challenge,
    origin: ORIGIN,
    rpId: RP_ID,
    userHandle,
  })
  const checked = await checkRegistration(response, {
    challenge,
    origin: ORIGIN,
    rpId: RP_ID,
  })
  return { credential, checked }
}

const rule = (id: number, keyHex: string): ResolvedRule => ({
  id,
  type: 'Default',
  of: [],
  name: 'backup',
  validUntil: null,
  signerIds: [id + 1],
  policyIds: [],
  signers: [{ kind: 'External', verifier: VERIFIER, keyHex }],
  policies: [],
})

const buffer = (b64url: string) =>
  Uint8Array.from(Buffer.from(b64url, 'base64url')).buffer

/** One account with its first passkey, and a second one if asked for. The
 * session is of the last passkey. */
async function world({ backup }: { backup?: 'tested' | 'untested' } = {}) {
  const t = convexTest(schema, modules)
  const k1 = await newPasskey('dWgtazE')
  const k2 = backup ? await newPasskey('dWgtazI') : null
  const here = backup === 'tested' ? k2! : k1
  const ids = await t.run(async (ctx) => {
    const now = START
    const userId = await ctx.db.insert('users', {
      username: 'pub_reader',
      usernameLower: 'pub_reader',
      name: 'Public Reader',
      stellarAddress: ACCOUNT,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      stellarAddressVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    const stored = ({ checked, credential }: Passkey) => ({
      credentialId: checked.credentialId,
      publicKey: checked.publicKey,
      publicKeyRaw: checked.publicKeyRaw,
      userHandle: credential.userHandle,
      rpId: RP_ID,
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: checked.aaguid,
      createdAt: now,
      lastUsedAt: now,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      ...stored(k1),
      ...(k2 ? { convertedGeneration: 0 } : {}),
      account: {
        contractId: ACCOUNT,
        salt: '11'.repeat(32),
        deployer: 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7',
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        birthWasmHash: WASM_HASH,
        updatedAt: now,
      },
    })
    if (k2)
      for (const [ruleId, k] of [k1, k2].entries()) {
        await ctx.db.insert('passkeySigners', {
          parentId,
          ...stored(k),
          state: 'active',
        })
        await ctx.db.insert('passkeySignerRules', {
          parentId,
          credentialId: k.checked.credentialId,
          publicKeyRaw: k.checked.publicKeyRaw,
          ruleId,
          ...(k === k1 || backup === 'tested'
            ? { lifecycle: 'proven_usable' as const, provenAt: now }
            : { lifecycle: 'added_unproven' as const }),
          label: k === k1 ? 'primary' : 'backup',
          createdAt: now + ruleId,
          updatedAt: now + ruleId,
        })
      }
    const sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: now + 60 * MINUTE,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId,
      userId,
      parentId,
      credentialId: here.checked.credentialId,
      generation: 0,
      verifiedAt: now,
      expiresAt: now + 60 * MINUTE,
    })
    return { userId, sessionId }
  })
  const chain = chainOf(t, k2 ? [keyOf(k1), keyOf(k2)] : [keyOf(k1)])
  return { t, ids, chain, here, k1, k2 }
}
type World = Awaited<ReturnType<typeof world>>
type T = World['t']

/** The network and the sponsor: an approval lands as the server's own store
 * records it, with the server's own check of what was signed. */
function chainOf(t: T, keys: string[]) {
  const state = {
    ledger: 1_000,
    rules: keys.map((key, id) => rule(id, key)),
    next: keys.length,
    /** False: sent, and not confirmed yet. */
    lands: true,
    /** Entries the server's check accepted. */
    signed: 0,
  }
  const reading = (): RulesReading => ({
    state: 'complete',
    ledger: state.ledger,
    next: state.next,
    count: state.rules.length,
    wasm: WASM_HASH,
    rules: state.rules,
  })
  const checks = () => ({
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    reading: reading(),
  })
  const claim = () => ({ txHash: 'bb'.repeat(32), ...checks() })
  const pending = { ok: false, stage: 'pending', code: 'BACKUP_TX_PENDING' }
  /** A removal that was sent while `lands` was false. */
  let held = async () => {}
  const land = async () => {
    state.lands = true
    await held()
  }
  /** What was sent while `lands` was false never comes to the network: its
   * time runs out, and no ledger has it. */
  let gone = async () => {}
  const fail = async () => {
    state.lands = true
    state.ledger += 1_000
    await gone()
  }
  const absent = () => ({
    ...checks(),
    provenAbsentTxHashes: ['bb'.repeat(32)],
    now: Date.now(),
  })
  let nonce = 9000
  const deps = {
    readAccountRules: async () => ({
      ...checks(),
      sponsorBalanceStroops: '900000000',
    }),
    estimateAddFees: async () => ({
      ok: true,
      estimatedAddFeeStroops: '462942',
      estimatedRentFeeStroops: '2031364',
      estimatedRemovalFeeStroops: '358476',
      unsignedAddStroops: '231471',
      unsignedRemoveStroops: '119492',
      sponsorBalanceStroops: '900000000',
      removalProbeRuleId: 0,
    }),
    estimateRemovalFee: async () => ({
      ok: true,
      estimatedFeeStroops: '358476',
      unsignedFeeStroops: '119492',
      sponsorBalanceStroops: '900000000',
    }),
    submitSignedAdd: async (
      args: Parameters<BackupPublicChainDeps['submitSignedAdd']>[0]
    ) => {
      await t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
        opId: args.opId,
        userId: args.userId,
        sessionId: args.sessionId,
        signedEntryB64: args.signedEntryB64,
        ...claim(),
        now: Date.now(),
        sponsorBalanceStroops: '900000000',
      })
      state.signed += 1
      if (!state.lands) {
        gone = async () =>
          void (await t.mutation(
            internal.passkeyBackupStore.reconcileBackupAdd,
            { opId: args.opId, ...absent() }
          ))
        return pending
      }
      state.ledger += 2
      state.rules.push(rule(state.next++, args.signerKeyHex))
      await t.mutation(internal.passkeyBackupStore.reconcileBackupAdd, {
        opId: args.opId,
        ...checks(),
        actualFeeStroops: '100000',
        now: Date.now(),
      })
      return { ok: true, txHash: 'bb'.repeat(32), feeStroops: '100000' }
    },
    submitSignedRemoval: async (
      args: Parameters<BackupPublicChainDeps['submitSignedRemoval']>[0]
    ) => {
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: args.opId,
        submittedMaxFeeStroops: '358476',
        userId: args.userId,
        sessionId: args.sessionId,
        signedEntryB64: args.signedEntryB64,
        ...claim(),
        now: Date.now(),
        sponsorBalanceStroops: '900000000',
      })
      state.signed += 1
      const land = async () => {
        state.ledger += 2
        state.rules = state.rules.filter((r) => r.id !== args.targetRuleId)
        await t.mutation(internal.passkeyBackupStore.reconcileBackupRemoval, {
          opId: args.opId,
          ...checks(),
          // Read after the rules, as the server's own action reads it.
          tabNextKeyId: { nextKeyId: 1, readAtLedger: state.ledger + 1 },
          actualFeeStroops: '90000',
          now: Date.now(),
        })
      }
      if (!state.lands) {
        held = land
        gone = async () =>
          void (await t.mutation(
            internal.passkeyBackupStore.reconcileBackupRemoval,
            { opId: args.opId, ...absent() }
          ))
        return pending
      }
      await land()
      return { ok: true, txHash: 'bb'.repeat(32), feeStroops: '90000' }
    },
    reconcileDrift: async (userId: Id<'users'>) =>
      t.mutation(internal.passkeyBackupStore.reconcileDrift, {
        userId,
        ...checks(),
        tabNextKeyId: { nextKeyId: 1, readAtLedger: state.ledger + 1 },
        now: Date.now(),
      }),
    scheduleRentRenewal: async () => {},
    logDetail: async () => {},
    now: () => Date.now(),
    randomNonce: () => String(++nonce),
    env: () => ({
      ...process.env,
      JWT_PRIVATE_KEY: 'test-jwt-secret-key-for-prove-token',
      PASSKEY_RP_ID: RP_ID,
      PASSKEY_ORIGINS: ORIGIN,
    }),
  } as unknown as BackupPublicChainDeps
  return { state, deps, land, fail }
}

type Any<Type extends 'query' | 'mutation' | 'action'> = FunctionReference<
  Type,
  'public' | 'internal'
>

/** The client's calls, answered by the functions' own code. */
function clientOf({ t, ids, chain }: World) {
  const ctx = {
    runQuery: (fn: Any<'query'>, args: object) => t.query(fn, args),
    runMutation: (fn: Any<'mutation'>, args: object) => t.mutation(fn, args),
    runAction: (fn: Any<'action'>, args: object) => t.action(fn, args),
    scheduler: { runAfter: async () => '' as Id<'_scheduled_functions'> },
  } as unknown as ActionCtx
  const { deps } = chain
  const run: Record<string, (args: never) => Promise<unknown>> = {
    inspectAccount: () => runInspectAccount(ctx, ids, deps),
    startAddBackup: (a: { origin: string }) =>
      runStartAddBackup(ctx, ids, a.origin, deps),
    submitAddCandidate: (a) => runSubmitAddCandidate(ctx, ids, a, deps),
    completeAddProofAndPrepare: (a) =>
      runCompleteAddProofAndPrepare(ctx, ids, a, deps),
    submitAdd: (a) => runSubmitAdd(ctx, ids, a, deps),
    prepareRemoval: (a) => runPrepareRemoval(ctx, ids, a, deps),
    submitRemoval: (a) => runSubmitRemoval(ctx, ids, a, deps),
    beginProveBackup: (a: { origin: string }) =>
      runBeginProveBackup(ctx, ids, a.origin, deps),
    completeProveBackup: (a) => runCompleteProveBackup(ctx, ids, a, deps),
  }
  const called: string[] = []
  const nameOf = (fn: Any<'action' | 'mutation'>) => {
    const name = getFunctionName(fn).split(':')[1]!
    called.push(name)
    return name
  }
  const user = t.withIdentity({ subject: `${ids.userId}|${ids.sessionId}` })
  return {
    called,
    mine: () => user.query(server.myPasskeys, {}),
    convex: {
      action: (fn: never, args: never) => run[nameOf(fn)]!(args),
      mutation: (fn: Any<'mutation'>, args: object) => {
        nameOf(fn)
        return user.mutation(fn, args)
      },
    } as unknown as LiveDeps['convex'],
  }
}

/** A device: it holds passkeys, and answers a prompt with the one asked for,
 * or with `picks` where the site leaves the choice to the person. */
function deviceOf(first: SoftCredential) {
  const device = {
    holds: [first],
    picks: first,
    /** Ids each prompt was limited to. */
    limits: [] as (string[] | null)[],
  }
  const find = (ids: string[] | null) => {
    device.limits.push(ids)
    const found = ids
      ? device.holds.find((k) => ids.includes(k.id))
      : device.picks
    if (!found) throw new DOMException('none', 'NotAllowedError')
    return found
  }
  const create: LiveDeps['create'] = async ({ optionsJSON }) => {
    const { credential, response } = await createCredential({
      challenge: optionsJSON.challenge,
      origin: ORIGIN,
      rpId: optionsJSON.rp.id!,
      userHandle: optionsJSON.user.id,
    })
    device.holds.push(credential)
    return response as Awaited<ReturnType<NonNullable<LiveDeps['create']>>>
  }
  const get: LiveDeps['get'] = async ({ optionsJSON }) =>
    (await getAssertion(
      find(optionsJSON.allowCredentials?.map((c) => c.id) ?? null),
      { challenge: optionsJSON.challenge, origin: ORIGIN, rpId: RP_ID }
    )) as Awaited<ReturnType<NonNullable<LiveDeps['get']>>>
  const credentials = {
    get: async ({ publicKey }: CredentialRequestOptions) => {
      const id = (source: BufferSource) =>
        Buffer.from(source as Uint8Array).toString('base64url')
      const a = await getAssertion(
        find(publicKey!.allowCredentials!.map((c) => id(c.id))),
        { challenge: id(publicKey!.challenge), origin: ORIGIN, rpId: RP_ID }
      )
      return {
        id: a.id,
        rawId: buffer(a.rawId),
        type: 'public-key',
        response: {
          authenticatorData: buffer(a.response.authenticatorData),
          clientDataJSON: buffer(a.response.clientDataJSON),
          signature: buffer(a.response.signature),
        },
      } as unknown as Credential
    },
  }
  return { device, create, get, credentials }
}

function sheetOf(w: World) {
  const client = clientOf(w)
  const { device, ...browser } = deviceOf(w.here.credential)
  const read = () => ({ sequence: w.chain.state.ledger, readAt: Date.now() })
  let reading = read()
  const live = createLivePasskeys({
    convex: client.convex,
    chain: {
      rpcUrl: 'http://localhost/rpc',
      chain: {
        networkPassphrase: PASSPHRASE,
        coreContractId: OTHER,
        tabContractId: OTHER,
        tokenContractId: OTHER,
        verifierContractId: VERIFIER,
      },
    },
    clock: { refresh: async () => (reading = read()), current: () => reading },
    closePrompt: () => {},
    origin: ORIGIN,
    ...browser,
  })
  /** As the sheet does it: ready first, then the press. */
  const step = async (name: PromptStep) => {
    const ready = await live.ready(name)
    expect(ready, name).toHaveProperty('until')
    return live.press(name, new AbortController().signal)
  }
  return { ...client, device, live, step }
}

beforeEach(() => {
  // The prompts' own short waits stay real.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START + MINUTE)
  vi.stubEnv('PASSKEY_BACKUP', 'true')
  vi.stubEnv('SPONSOR_ENABLED', 'true')
  vi.stubEnv('SPONSOR_SEND_STOP', '')
  vi.stubEnv('JWT_PRIVATE_KEY', 'test-jwt-secret-key-for-prove-token')
  vi.stubEnv('PASSKEY_RP_ID', RP_ID)
  vi.stubEnv('PASSKEY_ORIGINS', ORIGIN)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const done = (action: 'add' | 'remove', onlyStayKeyVerified = false) => ({
  end: 'answered',
  answer: { kind: 'done', action, onlyStayKeyVerified },
})

test('a backup is added with three prompts and tested with a fourth', async () => {
  const w = await world()
  const s = sheetOf(w)
  expect(await s.step('create')).toEqual({ end: 'next' })
  const [first, backup] = s.device.holds
  expect(await s.step('check')).toEqual({ end: 'next' })
  expect(await s.step('approve')).toEqual(done('add'))
  expect(w.chain.state.signed).toBe(1)
  expect((await s.mine())!.passkeys.map((k) => [k.here, k.tested])).toEqual([
    [true, true],
    [false, false],
  ])

  // The device offers both. The first one tests nothing.
  expect(await s.step('test')).toEqual({
    end: 'answered',
    answer: { kind: 'needs_test' },
  })
  s.device.picks = backup!
  expect(await s.step('test')).toEqual(done('add'))
  expect((await s.mine())!.passkeys.every((k) => k.tested)).toBe(true)
  expect(s.device.limits).toEqual([
    [backup!.id],
    [first!.id],
    // As at a sign-in: any passkey of the site.
    null,
    null,
  ])
})

test('an older sign-in makes a backup too, and an ended one makes none', async () => {
  const s = sheetOf(await world())
  later(50 * MINUTE)
  for (const name of ['create', 'check'] as const)
    expect(await s.step(name)).toEqual({ end: 'next' })
  expect(await s.step('approve')).toEqual(done('add'))
  // The session of this world ends an hour after its start.
  const over = sheetOf(await world())
  later(11 * MINUTE)
  expect(await over.live.ready('create')).toEqual({
    answer: { kind: 'sign_in_again' },
  })
})

test('a closed approval prompt asks the server for nothing, and a later one is prepared anew', async () => {
  const w = await world()
  const s = sheetOf(w)
  await s.step('create')
  await s.step('check')
  const [first] = s.device.holds
  s.device.holds = s.device.holds.slice(1)
  expect(await s.step('approve')).toEqual({ end: 'cancelled' })
  s.device.holds.unshift(first!)
  const before = s.called.length
  expect(await s.live.ready('approve')).toHaveProperty('until')
  expect(s.called.length).toBe(before)

  // Its time is over: another request for the same new passkey.
  later(3 * MINUTE)
  w.chain.state.ledger += 36
  expect(await s.step('approve')).toEqual(done('add'))
  expect(s.called.slice(before)).toEqual([
    'completeAddProofAndPrepare',
    'submitAdd',
  ])
  expect(s.device.holds).toHaveLength(2)
})

test('a new passkey that waited too long is not approved', async () => {
  const s = sheetOf(await world())
  await s.step('create')
  await s.step('check')
  later(9 * MINUTE)
  expect(await s.live.ready('approve')).toEqual({
    answer: { kind: 'retry_now', lostStillWorks: false },
  })
  expect(await s.live.press('approve', new AbortController().signal)).toEqual({
    end: 'stale',
  })
})

test('a lost passkey is removed, and the answer carries the proof', async () => {
  const w = await world({ backup: 'tested' })
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  const plan = await s.live.look({ lost: lost.id })
  expect(plan).toEqual({
    answer: {
      kind: 'next_step',
      doneCount: 0,
      totalToday: 1,
      remainingTomorrow: 0,
      nextUsesEndDate: false,
    },
    until: expect.any(Number),
  })
  expect(await s.step('remove')).toEqual(done('remove', true))
  expect(w.chain.state.signed).toBe(1)
  expect(await s.mine()).toMatchObject({
    passkeys: [{ here: true }],
    now: null,
  })
  // Prepared once: the look held what the press needed.
  expect(s.called).toEqual(['prepareRemoval', 'submitRemoval'])
})

test('another sheet goes on with a removal of two steps, without the lost passkey’s name', async () => {
  const w = await world({ backup: 'tested' })
  // The lost passkey stands in two rules on the account.
  w.chain.state.rules.push(rule(2, keyOf(w.k1)))
  w.chain.state.next = 3
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  expect(await s.live.look({ lost: lost.id })).toMatchObject({
    answer: { doneCount: 0, totalToday: 2 },
  })
  w.chain.state.lands = false
  expect(await s.step('remove')).toEqual({
    end: 'answered',
    answer: { kind: 'waiting', left: { step: 1, today: 2, tomorrow: 0 } },
  })
  // The live read, which a sheet opened now would show, says the same.
  expect((await s.mine())!.now).toEqual({
    kind: 'waiting',
    left: { step: 1, today: 2, tomorrow: 0 },
  })
  await w.chain.land()
  s.live.leave()

  const again = sheetOf(w)
  const mine = (await again.mine())!
  expect(mine.passkeys).toHaveLength(1)
  expect(mine.now).toMatchObject({
    kind: 'unfinished_removal',
    variant: 'chain_unreadable',
    cause: 'removal',
    mode: 'act',
  })
  // A button for a passkey added outside Quilltip never goes on with it.
  const stale = await sheetOf(w).live.look('added')
  expect(stale.answer).not.toMatchObject({ kind: 'next_step' })
  expect(stale).not.toHaveProperty('until')
  expect(await again.live.look('open')).toMatchObject({
    answer: { kind: 'next_step', doneCount: 1, totalToday: 2 },
    until: expect.any(Number),
  })
  expect(await again.step('remove')).toEqual(done('remove', true))
  expect((await again.mine())!.now).toBeNull()
})

test('a second step that does not go through is asked for once more', async () => {
  const w = await world({ backup: 'tested' })
  w.chain.state.rules.push(rule(2, keyOf(w.k1)))
  w.chain.state.next = 3
  const s = sheetOf(w)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  await s.live.look({ lost: lost.id })
  await s.step('remove')
  w.chain.state.lands = false
  await s.live.look('open')
  expect(await s.step('remove')).toMatchObject({
    answer: { kind: 'waiting' },
  })
  await w.chain.fail()
  // The live read says only that the account is still closed.
  expect((await s.mine())!.now).toMatchObject({
    kind: 'unfinished_removal',
    variant: 'chain_unreadable',
    cause: 'removal',
  })
  expect(await s.live.look('open')).toMatchObject({
    answer: { kind: 'next_step', doneCount: 1 },
  })
})

/** Someone changed the account with another tool, and Quilltip saw it. */
async function changedOutside(w: World, rules: ResolvedRule[]) {
  const { state, deps } = w.chain
  state.rules = rules
  state.next = Math.max(...rules.map((r) => r.id)) + 1
  state.ledger += 5
  await deps.reconcileDrift(w.ids.userId)
}

test('a passkey added outside Quilltip is removed, and both of the person’s own stay', async () => {
  const w = await world({ backup: 'tested' })
  const stranger = await newPasskey('c3RyYW5nZXI')
  const own = w.chain.state.rules
  await changedOutside(w, [...own, rule(2, keyOf(stranger))])
  const s = sheetOf(w)
  expect((await s.mine())!.now).toMatchObject({
    kind: 'unfinished_removal',
    cause: 'outside',
    mode: 'act',
  })
  expect(await s.live.look('account')).toMatchObject({
    answer: { variant: 'other_rule_active', cause: 'outside', mode: 'act' },
    added: true,
  })
  expect(await s.live.look('added')).toMatchObject({
    answer: { kind: 'next_step', doneCount: 0, totalToday: 1 },
    until: expect.any(Number),
  })
  expect(await s.step('remove')).toEqual(done('remove'))
  expect(w.chain.state.rules).toEqual(own)
  const mine = (await s.mine())!
  expect(mine.passkeys).toHaveLength(2)
  expect(mine.now).toBeNull()
})

test('with the switch off, the list still shows how a change ended', async () => {
  const removing = await world({ backup: 'tested' })
  vi.stubEnv('PASSKEY_BACKUP', '')
  const s = sheetOf(removing)
  const lost = (await s.mine())!.passkeys.find((k) => !k.here)!
  await s.live.look({ lost: lost.id })
  expect(await s.step('remove')).toEqual(done('remove', true))
  expect(await s.mine()).toMatchObject({
    addEnabled: false,
    passkeys: [{ here: true }],
    now: null,
  })
  expect(await s.live.look('account')).toEqual({ answer: 'none' })
})

test('with the switch off, the list still shows how an outside change ended', async () => {
  const one = await world()
  const stranger = await newPasskey('c3RyYW5nZXI')
  await changedOutside(one, [
    ...one.chain.state.rules,
    rule(1, keyOf(stranger)),
  ])
  vi.stubEnv('PASSKEY_BACKUP', '')
  const s = sheetOf(one)
  await s.live.look('added')
  expect(await s.step('remove')).toEqual(done('remove', true))
  expect(await s.mine()).toMatchObject({ passkeys: [{}], now: null })
})

test('with the switch turned off meanwhile, a backup that is not added leaves the list', async () => {
  const adding = await world()
  const s = sheetOf(adding)
  adding.chain.state.lands = false
  for (const name of ['create', 'check', 'approve'] as const) await s.step(name)
  vi.stubEnv('PASSKEY_BACKUP', '')
  expect((await s.mine())!.now).toEqual({ kind: 'waiting' })
  await adding.chain.fail()
  expect(await s.mine()).toMatchObject({
    passkeys: [{ here: true }],
    now: null,
  })
})

test('what does not go through leaves the list as it was, and no word of a change', async () => {
  const removing = await world({ backup: 'tested' })
  const s = sheetOf(removing)
  const before = (await s.mine())!
  const lost = before.passkeys.find((k) => !k.here)!
  removing.chain.state.lands = false
  await s.live.look({ lost: lost.id })
  await s.step('remove')
  expect(await s.mine()).toMatchObject({
    passkeys: [{ here: true }],
    now: { kind: 'waiting' },
  })
  await removing.chain.fail()
  expect(await s.mine()).toEqual(before)

  const adding = await world()
  const a = sheetOf(adding)
  adding.chain.state.lands = false
  for (const name of ['create', 'check', 'approve'] as const) await a.step(name)
  expect((await a.mine())!.now).toEqual({ kind: 'waiting' })
  await adding.chain.fail()
  expect(await a.mine()).toMatchObject({
    passkeys: [{ here: true, tested: true }],
    now: null,
  })
})

test('while something added outside Quilltip is still there, the account stays closed', async () => {
  const w = await world({ backup: 'tested' })
  const own = w.chain.state.rules
  const stranger = await newPasskey('c3RyYW5nZXI')
  await changedOutside(w, [...own, rule(2, keyOf(stranger))])
  const s = sheetOf(w)
  w.chain.state.lands = false
  await s.live.look('added')
  await s.step('remove')
  expect((await s.mine())!.now).toEqual({ kind: 'waiting' })
  await w.chain.fail()
  expect((await s.mine())!.now).toMatchObject({
    kind: 'unfinished_removal',
    cause: 'outside',
  })
  // It can be asked for again: the sheet says that this one did not go through.
  expect(await s.live.look('account')).toMatchObject({
    answer: { variant: 'other_rule_active', cause: 'outside', mode: 'act' },
    added: true,
  })
})

test('a passkey of the person’s own that another tool changed is not taken for an added one', async () => {
  const w = await world({ backup: 'tested' })
  const [first, second] = w.chain.state.rules
  await changedOutside(w, [{ ...first!, validUntil: 5_000 }, second!])
  const s = sheetOf(w)
  expect(await s.live.look('account')).toMatchObject({
    answer: { cause: 'outside' },
    added: false,
  })
  expect(w.chain.state.signed).toBe(0)
})

test('a read of an account with nothing open says so', async () => {
  const s = sheetOf(await world({ backup: 'tested' }))
  expect(await s.live.look('account')).toEqual({ answer: 'none' })
  // Nothing to go on with: the account is read in the same go.
  expect(await s.live.look('open')).toEqual({ answer: 'none' })
  expect(s.called).toEqual([
    'inspectAccount',
    'prepareRemoval',
    'inspectAccount',
  ])
})

test('a sheet that goes away lets go of what nobody approved, and of nothing else', async () => {
  const w = await world()
  const s = sheetOf(w)
  await s.step('create')
  await s.step('check')
  s.live.leave()
  await vi.waitFor(() =>
    expect(s.called.slice(-2)).toEqual([
      'cancelPrepared',
      'cancelAddEnrollment',
    ])
  )
  await vi.waitFor(async () => {
    const [ops, enrollments] = await w.t.run((ctx) =>
      Promise.all([
        ctx.db.query('passkeyBackupOps').collect(),
        ctx.db.query('passkeyBackupEnrollments').collect(),
      ])
    )
    expect(ops.map((op) => op.status)).toEqual(['cancelled'])
    expect(enrollments.map((one) => one.stage)).toEqual(['cancelled'])
  })

  // Sent, and not confirmed: that is the person's word, and it stays.
  const sent = sheetOf(w)
  w.chain.state.lands = false
  await sent.step('create')
  await sent.step('check')
  expect(await sent.step('approve')).toEqual({
    end: 'answered',
    answer: { kind: 'waiting' },
  })
  const calls = sent.called.length
  sent.live.leave()
  expect(sent.called.length).toBe(calls)
  expect((await sent.mine())!.now).toEqual({ kind: 'waiting' })
})

test('the options of a prompt are used again while they hold, and not after', async () => {
  const s = sheetOf(await world())
  const [a, b] = await Promise.all([
    s.live.ready('create'),
    s.live.ready('create'),
  ])
  expect(a).toEqual({ until: Date.now() + CREATE_HOLD_MS })
  expect(b).toEqual(a)
  later(CREATE_HOLD_MS - 1_000)
  expect(await s.live.ready('create')).toEqual(a)
  expect(s.called).toEqual(['startAddBackup'])
  later(1_000)
  expect(await s.live.press('create', new AbortController().signal)).toEqual({
    end: 'stale',
  })
  await s.live.ready('create')
  expect(s.called).toEqual(['startAddBackup', 'startAddBackup'])
})
