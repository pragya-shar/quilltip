/// <reference types="vite/client" />
/**
 * One account and one device for the passkeys sheet's cases, with the
 * functions the sheet calls: real registrations, real assertions and real
 * signed entries from a software authenticator, checked by the server's code.
 * Only the network is stood in for (`chainOf`).
 */
import { convexTest } from 'convex-test'
import { getFunctionName, type FunctionReference } from 'convex/server'
import { vi } from 'vitest'
import {
  createLivePasskeys,
  type LiveDeps,
} from '../../components/you/passkeys/live'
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
export const MINUTE = 60_000

type Passkey = { credential: SoftCredential; checked: VerifiedRegistration }
export const keyOf = ({ checked }: Passkey) =>
  signerKeyHexFor(checked.publicKeyRaw, checked.credentialId)!

export async function newPasskey(userHandle: string): Promise<Passkey> {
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

export const rule = (id: number, keyHex: string): ResolvedRule => ({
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
export async function world({
  backup,
}: { backup?: 'tested' | 'untested' } = {}) {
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
export type World = Awaited<ReturnType<typeof world>>
type T = World['t']

/** Signed out, and in again: with the passkey of the session before, or with
 * an email and a password, which leaves no word of a passkey. */
export async function signedInAgain(
  w: World,
  by: 'passkey' | 'password'
): Promise<World> {
  const { userId } = w.ids
  const sessionId = await w.t.run(async (ctx) => {
    const before = await ctx.db
      .query('passkeySessionBindings')
      .withIndex('by_session', (q) => q.eq('sessionId', w.ids.sessionId))
      .unique()
    if (before) await ctx.db.delete(before._id)
    await ctx.db.delete(w.ids.sessionId)
    const parent = (await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .unique())!
    const now = Date.now()
    const expiresAt = now + 60 * MINUTE
    const id = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: expiresAt,
    })
    if (by === 'passkey')
      await ctx.db.insert('passkeySessionBindings', {
        sessionId: id,
        userId,
        parentId: parent._id,
        credentialId: w.here.checked.credentialId,
        generation: parent.convertedGeneration ?? 0,
        verifiedAt: now,
        expiresAt,
      })
    return id
  })
  return { ...w, ids: { userId, sessionId } }
}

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
export function clientOf({ t, ids, chain }: World) {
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

/** The sheet's own source, on one device. `way`: what lies between the page
 * and the server. */
export function sourceOf(
  w: World,
  way: (convex: LiveDeps['convex']) => LiveDeps['convex'] = (convex) => convex
) {
  const client = clientOf(w)
  const { device, ...browser } = deviceOf(w.here.credential)
  const read = () => ({ sequence: w.chain.state.ledger, readAt: Date.now() })
  let reading = read()
  const live = createLivePasskeys({
    convex: way(client.convex),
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
  return { ...client, device, live }
}

/** Someone changed the account with another tool, and Quilltip saw it. */
export async function changedOutside(w: World, rules: ResolvedRule[]) {
  const { state, deps } = w.chain
  state.rules = rules
  state.next = Math.max(...rules.map((r) => r.id)) + 1
  state.ledger += 5
  await deps.reconcileDrift(w.ids.userId)
}

/** Before each case. */
export function openWorlds() {
  // The prompts' own short waits stay real.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(START + MINUTE)
  vi.stubEnv('PASSKEY_BACKUP', 'true')
  vi.stubEnv('SPONSOR_ENABLED', 'true')
  vi.stubEnv('SPONSOR_SEND_STOP', '')
  vi.stubEnv('JWT_PRIVATE_KEY', 'test-jwt-secret-key-for-prove-token')
  vi.stubEnv('PASSKEY_RP_ID', RP_ID)
  vi.stubEnv('PASSKEY_ORIGINS', ORIGIN)
}
export function closeWorlds() {
  vi.unstubAllEnvs()
  vi.useRealTimers()
}
