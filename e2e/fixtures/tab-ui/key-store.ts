/**
 * The key store behind the #700 states. The first attempt's key step stalls
 * as the scenario says; the retry's key work is the fixture's own, so the
 * tests do not hang on a key write that CI's Linux WebKit sometimes never
 * finishes (#658, batch five's CI). The keys are real WebCrypto Ed25519 keys,
 * made during the page's setup, outside any timed step, and kept in memory
 * behind the store interface the product uses (`services.keyStore()`): it
 * calls `generate`, `list`, `getByPublicKey`, `bindKeyIds` and `forget`, and
 * reads nothing back through IndexedDB.
 *
 * The `real` plan keeps the library's IndexedDB store and only counts calls:
 * the one test that runs the real key step end to end.
 */
import {
  TabClientError,
  sessionKeyStatus,
  type LocalSessionKeyInfo,
  type SessionKey,
  type SessionKeyScope,
  type SessionKeyStore,
} from '../../../lib/stellar/v2/tab'
import { bytesToHex } from '../../../lib/stellar/v2/tab/bytes'
import { supportsEd25519WithRetry } from '../key-support'
import type { KeyStepPlan, Scenario } from './scenarios'

/**
 * What the key store did for the operations, read by the tests. Public keys
 * and counts only: the private keys are non-extractable CryptoKeys.
 */
export type KeyStepLog = {
  generateCalls: number
  /** The public key the first, late `generate` stored. */
  late: string | null
  /** The public key `generate` gave the retry (its second call). */
  retry: string | null
  /** Public keys every `generate` gave, in the order it gave them. */
  given: string[]
  /** Public keys deleted from the store. */
  removed: string[]
  /**
   * WebCrypto `generateKey` calls from the Ed25519 support check, the
   * fixture's own repeats included.
   */
  supportChecks: number
  /**
   * Support checks the fixture ran again because the engine rejected one
   * (#658, #905): `supportChecks` less these is what the flow asked for.
   */
  supportCheckRepeats: number
}

export const newKeyStepLog = (): KeyStepLog => ({
  generateCalls: 0,
  late: null,
  retry: null,
  given: [],
  removed: [],
  supportChecks: 0,
  supportCheckRepeats: 0,
})

/**
 * Rejections the next support checks get, as CI's Linux WebKit sometimes
 * gives one (#658): set by the page's `rejectSupportChecks`, counted in
 * `supportChecks` like any other check (#905).
 */
export const supportCheckFaults = { reject: 0 }

/** A real WebCrypto key, made before the timed step. */
export type ReadyKey = {
  publicKey: string
  raw: Uint8Array
  privateKey: CryptoKey
}

/**
 * Attempts at each ready key. CI's Linux WebKit sometimes rejects an Ed25519
 * `generateKey` at once (`OperationError`, run 46208870984); a fixture must
 * not fail to start for that. This is fixture setup only: the product's
 * own key step is not retried, and its handling of a failed generation is
 * tested by the library's unit tests and by `op-key-real`.
 */
export const KEYGEN_ATTEMPTS = 3
const KEYGEN_PAUSE_MS = 50

const errorName = (error: unknown) =>
  error instanceof Error ? error.name : String(error)

/**
 * Makes `count` Ed25519 keys as the library's `generate` does, without
 * storing them. A rejected `generateKey` is tried again, up to
 * `KEYGEN_ATTEMPTS` times; each retried failure is a step in the start-up
 * report (`note`), and the start fails after the last, naming every failure.
 */
export async function makeReadyKeys(
  count: number,
  note: (step: string) => void = () => {}
): Promise<ReadyKey[]> {
  const subtle = globalThis.crypto.subtle
  const keys: ReadyKey[] = []
  for (let i = 0; i < count; i++) {
    const failures: string[] = []
    let pair: CryptoKeyPair | null = null
    for (let attempt = 1; !pair && attempt <= KEYGEN_ATTEMPTS; attempt++) {
      try {
        pair = (await subtle.generateKey({ name: 'Ed25519' }, false, [
          'sign',
          'verify',
        ])) as CryptoKeyPair
      } catch (error) {
        failures.push(errorName(error))
        if (attempt < KEYGEN_ATTEMPTS) {
          note(
            `fixture keygen attempt ${attempt} failed (${errorName(error)}), retried`
          )
          await new Promise((r) => setTimeout(r, KEYGEN_PAUSE_MS))
        }
      }
    }
    if (!pair) {
      const named = `${failures.length} times (${failures.join(', ')})`
      note(`fixture keygen failed ${named}`)
      throw new Error(
        `The fixture could not make a key: generateKey failed ${named}.`
      )
    }
    const raw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey))
    keys.push({ publicKey: bytesToHex(raw), raw, privateKey: pair.privateKey })
  }
  return keys
}

/**
 * The page's first WebCrypto `generateKey` from here on never settles: in
 * `probe-hang` that is the support check inside the first `generate`. Later
 * calls go through, or reject as `supportCheckFaults` says. Every call is
 * counted.
 */
function stallFirstSupportCheck(log: KeyStepLog): void {
  const subtle = globalThis.crypto.subtle
  const through = subtle.generateKey
  let stalled = false
  subtle.generateKey = function (this: SubtleCrypto, ...args: unknown[]) {
    log.supportChecks += 1
    if (stalled && supportCheckFaults.reject > 0) {
      supportCheckFaults.reject -= 1
      return Promise.reject(
        new DOMException('Rejected by the test (#905).', 'OperationError')
      )
    }
    if (!stalled) {
      stalled = true
      return new Promise<never>(() => {})
    }
    return (through as (...a: unknown[]) => Promise<unknown>).apply(this, args)
  } as typeof through
}

type Held = { info: LocalSessionKeyInfo; key: ReadyKey }

const inScope = (scope: SessionKeyScope, info: LocalSessionKeyInfo) =>
  info.tabContractId === scope.tabContractId &&
  info.readerAddress === scope.readerAddress

/**
 * The in-memory store for the `hang`, `late` and `probe-hang` plans: the
 * first `generate` does what the plan says, every later one gives the next
 * ready key at once (after the library's support check in `probe-hang`).
 */
export function memoryKeyStore(
  plan: KeyStepPlan,
  log: KeyStepLog,
  readyKeys: () => ReadyKey[]
): SessionKeyStore {
  const held = new Map<string, Held>()

  const take = () => {
    const key = readyKeys().shift()
    if (!key) throw new Error('The fixture has no ready key left.')
    return key
  }
  function handle(h: Held): SessionKey {
    const info: LocalSessionKeyInfo = {
      ...h.info,
      keyIds: [...h.info.keyIds],
      unusable: h.info.unusable ? { ...h.info.unusable } : null,
    }
    return {
      info,
      publicKey: () => h.key.raw.slice(),
      sign: async (message) =>
        new Uint8Array(
          await globalThis.crypto.subtle.sign(
            'Ed25519',
            h.key.privateKey,
            message as Uint8Array<ArrayBuffer>
          )
        ),
      forget: () =>
        store.forget(
          {
            tabContractId: info.tabContractId,
            readerAddress: info.readerAddress,
          },
          info.publicKey
        ),
      status: (serverKey, currentLedger) =>
        sessionKeyStatus({ serverKey, localKey: info, currentLedger }),
    }
  }
  function keep(scope: SessionKeyScope, key: ReadyKey): SessionKey {
    const h: Held = {
      key,
      info: {
        tabContractId: scope.tabContractId,
        readerAddress: scope.readerAddress,
        publicKey: key.publicKey,
        keyIds: [],
        extractable: false,
        backend: 'webcrypto',
        createdAt: Date.now(),
        unusable: null,
      },
    }
    held.set(key.publicKey, h)
    log.given.push(key.publicKey)
    return handle(h)
  }
  const mine = (scope: SessionKeyScope) =>
    [...held.values()].filter((h) => inScope(scope, h.info))

  const store: SessionKeyStore = {
    async generate(scope) {
      log.generateCalls += 1
      const call = log.generateCalls
      if (call === 1 && plan.generate === 'hang')
        return new Promise<SessionKey>(() => {})
      if (call === 1 && plan.generate === 'late') {
        const key = take()
        await new Promise((r) => setTimeout(r, plan.lateMs ?? 0))
        log.late = key.publicKey
        return keep(scope, key)
      }
      if (plan.generate === 'probe-hang') {
        if (call === 1) stallFirstSupportCheck(log)
        // The library's own support check, as its `generate` runs it: a new
        // one for every attempt unless an earlier one settled. A rejected
        // check is the engine's (#658), tried again by the fixture.
        const repeated = () => {
          log.supportCheckRepeats += 1
        }
        if (!(await supportsEd25519WithRetry({ onRetry: repeated })))
          throw new Error('This browser has no WebCrypto Ed25519.')
      }
      const key = keep(scope, take())
      if (call === 2) log.retry = key.info.publicKey
      return key
    },
    async bindKeyIds(scope, serverKeys) {
      const bound: SessionKey[] = []
      for (const server of serverKeys) {
        const h = server.publicKey
          ? held.get(server.publicKey.toLowerCase())
          : undefined
        if (!h || !inScope(scope, h.info)) continue
        if (h.info.keyIds.includes(server.keyId)) continue
        h.info.keyIds = [...h.info.keyIds, server.keyId]
        bound.push(handle(h))
      }
      return bound
    },
    async get(scope, keyId) {
      const h = mine(scope).find((m) => m.info.keyIds.includes(keyId))
      return h ? handle(h) : null
    },
    async getByPublicKey(scope, publicKey) {
      const h = held.get(publicKey.toLowerCase())
      return h && inScope(scope, h.info) ? handle(h) : null
    },
    async list(scope) {
      return mine(scope)
        .sort((a, b) => a.info.createdAt - b.info.createdAt)
        .map(handle)
    },
    async markUnusable(scope, publicKey, reason) {
      const h = held.get(publicKey.toLowerCase())
      if (h && inScope(scope, h.info))
        h.info.unusable = { reason, at: Date.now() }
    },
    async forget(scope, publicKey) {
      const h = held.get(publicKey.toLowerCase())
      if (h && inScope(scope, h.info)) held.delete(h.info.publicKey)
      log.removed.push(publicKey)
    },
    async status(scope, serverKey, currentLedger) {
      const h = mine(scope).find(
        (m) => m.info.publicKey === serverKey.publicKey?.toLowerCase()
      )
      return sessionKeyStatus({
        serverKey,
        localKey: h ? h.info : null,
        currentLedger,
      })
    },
  }
  return store
}

/** The library's IndexedDB store, counted: the `real` plan. */
export function countedKeyStore(
  real: SessionKeyStore,
  log: KeyStepLog
): SessionKeyStore {
  return {
    ...real,
    async generate(scope) {
      log.generateCalls += 1
      const key = await real.generate(scope)
      log.given.push(key.info.publicKey)
      return key
    },
    async forget(scope, publicKey) {
      await real.forget(scope, publicKey)
      log.removed.push(publicKey)
    },
  }
}

type ProtectedKeys = Scenario['protectedKeys']

/**
 * The product's protected-key check in a #764 state: its answer, no answer
 * (a rejection), or, unset, the library's own check.
 */
export function protectedKeySupport(
  plan: ProtectedKeys
): (() => Promise<boolean>) | undefined {
  switch (plan) {
    case 'supported':
      return async () => true
    case 'unsupported':
      return async () => false
    case 'stops':
      return () => Promise.reject(new Error('The fixture gives no answer.'))
    case undefined:
      return undefined
  }
}

/**
 * The store of a browser without protected keys (#764): `generate` rejects
 * as the library's does there, with PROTECTED_KEY_UNSUPPORTED and no key
 * made, and is counted. An in-page key made before still lists and signs.
 */
export function withoutProtectedKeys(
  plan: ProtectedKeys,
  store: SessionKeyStore,
  log: KeyStepLog
): SessionKeyStore {
  if (plan !== 'unsupported' && plan !== 'stops') return store
  return {
    ...store,
    async generate() {
      log.generateCalls += 1
      throw new TabClientError(
        'PROTECTED_KEY_UNSUPPORTED',
        'This browser cannot make a protected key (fixture).'
      )
    },
  }
}
