/**
 * Tab session keys in the browser (docs/architecture/v2/03-tab-contract.md,
 * section 3.5; 06-app-integration.md, section 6.6).
 *
 * - A key is an ed25519 pair. With WebCrypto Ed25519 the private key is a
 *   non-extractable `CryptoKey`: scripts can use it but cannot read it.
 * - Where WebCrypto Ed25519 is missing, the fallback is `@noble/curves` with
 *   the 32-byte seed in IndexedDB. Such a key is `extractable: true`, and the
 *   caller passes that flag to `tabs.prepareOpen` / `prepareRegisterKey` so
 *   Convex and the UI can show it.
 * - Records are keyed by Tab contract, reader address and public key. A new
 *   key is pending (`keyIds: []`) until `bindKeyIds` matches it, by public
 *   key, to the `key_id` the chain assigned.
 *
 * The private key never leaves this module: no function returns the seed or
 * the `CryptoKey`.
 */
import { ed25519 } from '@noble/curves/ed25519'

import { bytesToHex, hexToBytes } from './bytes'
import { TabClientError } from './errors'
import {
  KEYS_STORE,
  KEY_REF_INDEX,
  LEDGER_STORE,
  inTransaction,
  request,
  type TabDbOptions,
} from './idb'

/** Ledgers per day at 5 s per ledger (spec 3.1, `DAY`). */
export const DAY_LEDGERS = 17_280
/** Convex stops accepting under a key this many ledgers before `valid_until`. */
export const ACCEPT_MARGIN_LEDGERS = DAY_LEDGERS

export type SessionKeyScope = {
  /** The Tab contract (`C…`). */
  tabContractId: string
  /** The reader's verified Stellar address. */
  readerAddress: string
}

export type SessionKeyBackend = 'webcrypto' | 'noble'

/** What a caller may read about a local key. */
export type LocalSessionKeyInfo = {
  tabContractId: string
  readerAddress: string
  /** ed25519 public key, lowercase hex. */
  publicKey: string
  /** On-chain `key_id`s bound to this public key; empty while pending. */
  keyIds: number[]
  /** True for the `@noble/curves` fallback: the seed is readable by scripts. */
  extractable: boolean
  backend: SessionKeyBackend
  createdAt: number
  /** Set when the local ledger check stopped this key (spec 5.6, step 2). */
  unusable: { reason: string; at: number } | null
}

/** The stored record. Never returned to callers. */
type KeyRecord = {
  tab: string
  reader: string
  publicKey: string
  keyIds: number[]
  keyRefs: string[]
  backend: SessionKeyBackend
  extractable: boolean
  createdAt: number
  unusable: { reason: string; at: number } | null
  /** Present for `webcrypto`. */
  privateKey?: CryptoKey
  /** Present for `noble`. */
  seed?: Uint8Array
}

export type SessionKey = {
  readonly info: LocalSessionKeyInfo
  /** The raw 32-byte public key. */
  publicKey(): Uint8Array
  /** ed25519 signature over `message` directly, with no pre-hash. */
  sign(message: Uint8Array): Promise<Uint8Array>
  /** Deletes this key and its local ledgers from this browser. */
  forget(): Promise<void>
  /** The key's status against the server's view of it. */
  status(serverKey: ServerSessionKey | null, currentLedger: number): KeyStatus
}

/** The server's record of a key, as `tabs.getMyTab` returns it. */
export type ServerSessionKey = {
  keyId: number
  publicKey: string | null
  validUntilLedger: number
  revoked: boolean
}

/**
 * - `ready`: this browser holds the key and Convex accepts tips under it.
 * - `missing`: Convex has an active key this browser does not hold
 *   (cleared site data or storage eviction).
 * - `expired`: within 1 day of `valid_until` or past it; Convex refuses tips.
 * - `revoked`: revoked on chain or in the app.
 * - `unusable`: this browser stopped the key after a ledger mismatch.
 * - `pending`: generated here and not yet registered on chain.
 * - `none`: no key at all.
 */
export type KeyStatus =
  | 'ready'
  | 'missing'
  | 'expired'
  | 'revoked'
  | 'unusable'
  | 'pending'
  | 'none'

export type SessionKeyStoreOptions = TabDbOptions & {
  /** Defaults to `globalThis.crypto`. */
  crypto?: Crypto
  /** Skip WebCrypto and use the fallback (tests and the fixture page). */
  forceFallback?: boolean
  /**
   * What `generate` does when this browser cannot hold a protected key: no
   * WebCrypto Ed25519, or IndexedDB refusing the CryptoKey twice (#764).
   * - `'in-page-key'` (the default): make the extractable `@noble/curves`
   *   key, as before.
   * - `'reject'`: make no key and reject with `PROTECTED_KEY_UNSUPPORTED`.
   * A failed attempt is not this case: it always ends in
   * `CRYPTO_UNAVAILABLE`.
   */
  whenNoProtectedKey?: 'in-page-key' | 'reject'
  now?: () => number
  /** The pause between WebCrypto attempts. Tests pass a fake clock. */
  sleep?: (ms: number) => Promise<void>
}

export type GenerateOptions = {
  /**
   * Stops `generate` between steps: no further attempt starts and no key is
   * stored once it aborts. It rejects with the signal's reason. The key
   * step aborts it at its time limit (lib/tab-ui/key-step.ts), so a late
   * attempt cannot start a new one.
   */
  signal?: AbortSignal
}

function keyRef(tab: string, reader: string, keyId: number): string {
  return `${tab}|${reader}|${keyId}`
}

function infoOf(record: KeyRecord): LocalSessionKeyInfo {
  return {
    tabContractId: record.tab,
    readerAddress: record.reader,
    publicKey: record.publicKey,
    keyIds: [...record.keyIds],
    extractable: record.extractable,
    backend: record.backend,
    createdAt: record.createdAt,
    unusable: record.unusable ? { ...record.unusable } : null,
  }
}

function checkScope(scope: SessionKeyScope): void {
  if (
    typeof scope?.tabContractId !== 'string' ||
    !/^C[A-Z2-7]{55}$/.test(scope.tabContractId) ||
    typeof scope.readerAddress !== 'string' ||
    !/^[GC][A-Z2-7]{55}$/.test(scope.readerAddress)
  )
    throw new TabClientError(
      'INVALID_INPUT',
      'The key scope needs a Tab contract id and a reader address.'
    )
}

function checkKeyId(keyId: number): void {
  if (!Number.isInteger(keyId) || keyId < 0 || keyId > 0xffff_ffff)
    throw new TabClientError('INVALID_INPUT', 'keyId must be a u32')
}

/**
 * The pure status rule. Order: revoked, expired, missing, unusable, ready.
 * Revocation and expiry win because no new key material can fix them here.
 */
export function sessionKeyStatus(input: {
  serverKey: ServerSessionKey | null
  localKey: LocalSessionKeyInfo | null
  currentLedger: number
  acceptMarginLedgers?: number
}): KeyStatus {
  const { serverKey, localKey, currentLedger } = input
  const margin = input.acceptMarginLedgers ?? ACCEPT_MARGIN_LEDGERS
  if (!serverKey) {
    return localKey && localKey.keyIds.length === 0 ? 'pending' : 'none'
  }
  if (serverKey.revoked) return 'revoked'
  if (currentLedger + margin >= serverKey.validUntilLedger) return 'expired'
  if (
    !localKey ||
    !serverKey.publicKey ||
    localKey.publicKey !== serverKey.publicKey.toLowerCase() ||
    !localKey.keyIds.includes(serverKey.keyId)
  )
    return 'missing'
  if (localKey.unusable) return 'unusable'
  return 'ready'
}

/**
 * The reader's overall quick-tip state for the UI: the newest `ready` key,
 * else the newest key Convex would still accept (`missing` or `unusable`),
 * else a local key awaiting registration (`pending`), else the newest key's
 * status (`expired` or `revoked`), else `none`.
 */
export function tabKeyState(input: {
  serverKeys: ServerSessionKey[]
  localKeys: LocalSessionKeyInfo[]
  currentLedger: number
  acceptMarginLedgers?: number
}): { status: KeyStatus; keyId: number | null } {
  const byNewest = [...input.serverKeys].sort((a, b) => b.keyId - a.keyId)
  const statuses = byNewest.map((serverKey) => ({
    keyId: serverKey.keyId,
    status: sessionKeyStatus({
      serverKey,
      localKey:
        input.localKeys.find((k) => k.keyIds.includes(serverKey.keyId)) ?? null,
      currentLedger: input.currentLedger,
      acceptMarginLedgers: input.acceptMarginLedgers,
    }),
  }))
  const ready = statuses.find((s) => s.status === 'ready')
  if (ready) return ready
  const active = statuses.find(
    (s) => s.status === 'missing' || s.status === 'unusable'
  )
  if (active) return active
  if (input.localKeys.some((k) => k.keyIds.length === 0 && !k.unusable))
    return { status: 'pending', keyId: null }
  return statuses[0] ?? { status: 'none', keyId: null }
}

/**
 * The answer of a WebCrypto Ed25519 check. `failed` is not an answer: the
 * check did not finish, and the next check runs again (#764).
 */
type WebCryptoCheck =
  | { kind: 'supported' }
  | { kind: 'unsupported' }
  | { kind: 'failed'; step: string; error: unknown }

/** The first answer in this page; null until a check gives one. */
let webCryptoSupport: boolean | null = null

/**
 * WebCrypto key attempts in one `generate` (#764). The one failure seen (CI,
 * WebKit) passed on the next try, so two retries cover a passing failure;
 * more would only delay the "try again" a reader can choose themselves.
 */
export const WEBCRYPTO_ATTEMPTS = 3
/**
 * The pause before attempt 2; attempt 3 waits twice as long (100 then
 * 200 ms). It gives a busy engine a moment; a passing failure needs no more.
 * Added time in the worst case: 300 ms of pauses plus two more failed
 * attempts, well inside the key step's 10 s limit (#700).
 */
export const WEBCRYPTO_RETRY_PAUSE_MS = 100

/**
 * True when this engine generates and uses a non-extractable WebCrypto
 * Ed25519 key, false when it does not. Cached per page load once a check
 * gives an answer. A check that fails for another reason is not an answer:
 * it rejects with `CRYPTO_UNAVAILABLE`, nothing is cached, and the next call
 * checks again. A check still running is not shared, so a check that never
 * settles holds only its own caller (#700).
 */
export async function supportsWebCryptoEd25519(
  cryptoImpl: Crypto | undefined = globalThis.crypto
): Promise<boolean> {
  const check = await checkWebCrypto(cryptoImpl)
  if (check.kind === 'failed')
    throw new TabClientError(
      'CRYPTO_UNAVAILABLE',
      'The WebCrypto Ed25519 check did not finish.',
      check.error,
      [`check.${check.step}: ${errorName(check.error) ?? 'unknown'}`]
    )
  return check.kind === 'supported'
}

async function checkWebCrypto(
  cryptoImpl: Crypto | undefined
): Promise<WebCryptoCheck> {
  const cached = cryptoImpl === globalThis.crypto
  if (cached && webCryptoSupport !== null)
    return { kind: webCryptoSupport ? 'supported' : 'unsupported' }
  const check = await probe(cryptoImpl)
  if (cached && check.kind !== 'failed')
    webCryptoSupport ??= check.kind === 'supported'
  return check
}

/**
 * Only a definite "not supported" is `unsupported`: no `subtle` (an insecure
 * context has none), or a `NotSupportedError`. That is what algorithm
 * normalization gives for a name the engine does not know, in the spec and
 * in each engine without Ed25519:
 * - Spec: https://w3c.github.io/webcrypto/#algorithm-normalization-normalize-an-algorithm
 *   (step 5: no match returns a NotSupportedError).
 * - Chromium: third_party/blink/renderer/modules/crypto/normalize_algorithm.cc,
 *   ParseAlgorithmDictionary, "Unrecognized name" as a NotSupportedError.
 *   https://chromium.googlesource.com/chromium/src/+/HEAD/third_party/blink/renderer/modules/crypto/normalize_algorithm.cc
 * - Firefox: dom/crypto/WebCryptoTask.cpp, an unknown name fails with
 *   NS_ERROR_DOM_NOT_SUPPORTED_ERR.
 *   https://searchfox.org/mozilla-central/source/dom/crypto/WebCryptoTask.cpp
 * - WebKit: Source/WebCore/crypto/SubtleCrypto.cpp,
 *   normalizeCryptoAlgorithmParameters returns NotSupportedError.
 *   https://github.com/WebKit/WebKit/blob/main/Source/WebCore/crypto/SubtleCrypto.cpp
 * - Cross-engine tests: WPT WebCryptoAPI/generateKey/failures.js, "Bad
 *   algorithm" cases expect NotSupportedError.
 * Ed25519 shipped in Chrome 137, Firefox 129 and Safari 17 (MDN
 * browser-compat-data, api/SubtleCrypto.json). No engine is known to report
 * an unknown algorithm with another error. Anything else, including a key
 * that comes back extractable or a signature that does not verify, is a
 * failed check, never a reason for the fallback.
 */
async function probe(cryptoImpl: Crypto | undefined): Promise<WebCryptoCheck> {
  const subtle = cryptoImpl?.subtle
  if (
    !subtle ||
    typeof subtle.generateKey !== 'function' ||
    typeof subtle.sign !== 'function' ||
    typeof subtle.verify !== 'function'
  )
    return { kind: 'unsupported' }
  let step = 'generateKey'
  try {
    const pair = (await subtle.generateKey({ name: 'Ed25519' }, false, [
      'sign',
      'verify',
    ])) as CryptoKeyPair
    if (pair.privateKey.extractable !== false)
      return {
        kind: 'failed',
        step: 'extractable',
        error: new Error('The WebCrypto key came back extractable.'),
      }
    step = 'sign'
    const message = new Uint8Array([1])
    const signature = await subtle.sign('Ed25519', pair.privateKey, message)
    step = 'verify'
    if (!(await subtle.verify('Ed25519', pair.publicKey, signature, message)))
      return {
        kind: 'failed',
        step: 'verify',
        error: new Error('The WebCrypto signature did not verify.'),
      }
    return { kind: 'supported' }
  } catch (error) {
    return errorName(error) === 'NotSupportedError'
      ? { kind: 'unsupported' }
      : { kind: 'failed', step, error }
  }
}

function errorName(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null
    ? (error as { name?: unknown }).name?.toString()
    : undefined
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Throws the signal's reason once it aborts. */
function stopIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted)
    throw signal.reason ?? new DOMException('Aborted', 'AbortError')
}

function isDataCloneError(error: unknown): boolean {
  const inner =
    error instanceof TabClientError ? (error.cause as unknown) : error
  return (
    typeof inner === 'object' &&
    inner !== null &&
    (inner as { name?: string }).name === 'DataCloneError'
  )
}

export type SessionKeyStore = {
  /**
   * Generates and stores a pending key. Send its `publicKey` and
   * `extractable` to `tabs.prepareOpen` or `tabs.prepareRegisterKey`, then
   * `open_session` / `register_key`; call `bindKeyIds` once Convex lists it.
   */
  generate(
    scope: SessionKeyScope,
    generateOptions?: GenerateOptions
  ): Promise<SessionKey>
  /**
   * Binds pending keys to the on-chain ids Convex reports, matching by public
   * key. Returns the keys that gained an id.
   */
  bindKeyIds(
    scope: SessionKeyScope,
    serverKeys: Pick<ServerSessionKey, 'keyId' | 'publicKey'>[]
  ): Promise<SessionKey[]>
  /** The key bound to `keyId`, or null when this browser does not hold it. */
  get(scope: SessionKeyScope, keyId: number): Promise<SessionKey | null>
  getByPublicKey(
    scope: SessionKeyScope,
    publicKey: string
  ): Promise<SessionKey | null>
  list(scope: SessionKeyScope): Promise<SessionKey[]>
  /** Stops this browser from signing with the key (spec 5.6, step 2). */
  markUnusable(
    scope: SessionKeyScope,
    publicKey: string,
    reason: string
  ): Promise<void>
  /** Deletes the key and all its local ledgers. */
  forget(scope: SessionKeyScope, publicKey: string): Promise<void>
  /** The key status for `keyId` against the server record. */
  status(
    scope: SessionKeyScope,
    serverKey: ServerSessionKey,
    currentLedger: number
  ): Promise<KeyStatus>
}

export function createSessionKeyStore(
  options: SessionKeyStoreOptions = {}
): SessionKeyStore {
  const cryptoImpl = options.crypto ?? globalThis.crypto
  const now = options.now ?? (() => Date.now())

  function handle(record: KeyRecord): SessionKey {
    const publicKey = hexToBytes(record.publicKey, 32, 'publicKey')
    const info = infoOf(record)
    return {
      info,
      publicKey: () => publicKey.slice(),
      async sign(message: Uint8Array): Promise<Uint8Array> {
        if (!(message instanceof Uint8Array))
          throw new TabClientError('INVALID_INPUT', 'message must be bytes')
        if (record.backend === 'webcrypto') {
          if (!record.privateKey || !cryptoImpl?.subtle)
            throw new TabClientError(
              'CRYPTO_UNAVAILABLE',
              'WebCrypto is not available to use this key.'
            )
          return new Uint8Array(
            await cryptoImpl.subtle.sign(
              'Ed25519',
              record.privateKey,
              message as Uint8Array<ArrayBuffer>
            )
          )
        }
        if (!record.seed)
          throw new TabClientError('KEY_NOT_FOUND', 'The key seed is missing.')
        return ed25519.sign(message, record.seed)
      },
      forget: () => store.forget(scopeOf(record), record.publicKey),
      status: (serverKey, currentLedger) =>
        sessionKeyStatus({ serverKey, localKey: info, currentLedger }),
    }
  }

  function scopeOf(record: KeyRecord): SessionKeyScope {
    return { tabContractId: record.tab, readerAddress: record.reader }
  }

  async function newRecord(
    scope: SessionKeyScope,
    useWebCrypto: boolean
  ): Promise<KeyRecord> {
    const base = {
      tab: scope.tabContractId,
      reader: scope.readerAddress,
      keyIds: [] as number[],
      keyRefs: [] as string[],
      createdAt: now(),
      unusable: null,
    }
    if (useWebCrypto && cryptoImpl?.subtle) {
      const pair = (await cryptoImpl.subtle.generateKey(
        { name: 'Ed25519' },
        false,
        ['sign', 'verify']
      )) as CryptoKeyPair
      const raw = new Uint8Array(
        await cryptoImpl.subtle.exportKey('raw', pair.publicKey)
      )
      return {
        ...base,
        publicKey: bytesToHex(raw),
        backend: 'webcrypto',
        extractable: false,
        privateKey: pair.privateKey,
      }
    }
    if (!cryptoImpl?.getRandomValues)
      throw new TabClientError(
        'CRYPTO_UNAVAILABLE',
        'This browser has no secure random source.'
      )
    const seed = cryptoImpl.getRandomValues(new Uint8Array(32))
    return {
      ...base,
      publicKey: bytesToHex(ed25519.getPublicKey(seed)),
      backend: 'noble',
      extractable: true,
      seed,
    }
  }

  async function put(record: KeyRecord): Promise<void> {
    await inTransaction(options, [KEYS_STORE], 'readwrite', async (tx) => {
      await request(tx.objectStore(KEYS_STORE).add(record))
    })
  }

  async function readOne(
    scope: SessionKeyScope,
    publicKey: string
  ): Promise<KeyRecord | null> {
    return inTransaction(options, [KEYS_STORE], 'readonly', async (tx) => {
      const found = await request(
        tx
          .objectStore(KEYS_STORE)
          .get([scope.tabContractId, scope.readerAddress, publicKey])
      )
      return (found as KeyRecord | undefined) ?? null
    })
  }

  async function update(
    scope: SessionKeyScope,
    publicKey: string,
    change: (record: KeyRecord) => void
  ): Promise<void> {
    await inTransaction(options, [KEYS_STORE], 'readwrite', async (tx) => {
      const keys = tx.objectStore(KEYS_STORE)
      const found = (await request(
        keys.get([scope.tabContractId, scope.readerAddress, publicKey])
      )) as KeyRecord | undefined
      if (!found)
        throw new TabClientError('KEY_NOT_FOUND', 'No such session key.')
      change(found)
      await request(keys.put(found))
    })
  }

  const store: SessionKeyStore = {
    async generate(scope, generateOptions = {}) {
      checkScope(scope)
      const { signal } = generateOptions
      const sleep = options.sleep ?? pause
      const fallback = async () => {
        const record = await newRecord(scope, false)
        stopIfAborted(signal)
        await put(record)
        return handle(record)
      }
      stopIfAborted(signal)
      if (options.forceFallback) return fallback()
      // The fallback key is readable by scripts, so only a definite answer
      // selects it: the engine has no WebCrypto Ed25519, or IndexedDB twice
      // refuses to store the CryptoKey. A failed attempt is tried again, up
      // to WEBCRYPTO_ATTEMPTS, and then the step fails with no key (#764).
      // `detail` names each failed attempt's step and error, never a key.
      const detail: string[] = []
      let lastError: unknown
      let refusedClones = 0
      // The one policy point for a browser that cannot hold a protected key.
      const noProtectedKey = (reason: string) => {
        if (options.whenNoProtectedKey === 'reject')
          throw new TabClientError(
            'PROTECTED_KEY_UNSUPPORTED',
            'This browser cannot keep a protected quick-tip key.',
            lastError,
            [...detail, reason]
          )
        return fallback()
      }
      for (let attempt = 1; attempt <= WEBCRYPTO_ATTEMPTS; attempt++) {
        if (attempt > 1) await sleep(WEBCRYPTO_RETRY_PAUSE_MS * (attempt - 1))
        stopIfAborted(signal)
        const check = await checkWebCrypto(cryptoImpl)
        stopIfAborted(signal)
        if (check.kind === 'unsupported')
          return noProtectedKey(`${attempt} check: unsupported`)
        if (check.kind === 'failed') {
          lastError = check.error
          detail.push(
            `${attempt} check.${check.step}: ${errorName(check.error) ?? 'unknown'}`
          )
          continue
        }
        let record: KeyRecord
        try {
          record = await newRecord(scope, true)
        } catch (error) {
          lastError = error
          detail.push(`${attempt} make: ${errorName(error) ?? 'unknown'}`)
          continue
        }
        stopIfAborted(signal)
        try {
          await put(record)
          return handle(record)
        } catch (error) {
          if (!isDataCloneError(error)) throw error
          // An engine that generates the key but cannot store a CryptoKey
          // in IndexedDB falls back rather than losing the key on reload.
          // Engines seen to refuse it (all since fixed): Safari 10 in
          // embedders without the key-wrapping callback (WebKit bug 162554,
          // fixed 2016), service workers in WebKit (bug 183167, fixed 2024),
          // older Firefox for some key types (Mozilla bug 1434898).
          lastError = error
          refusedClones += 1
          detail.push(`${attempt} store: DataCloneError`)
          if (refusedClones >= 2) return noProtectedKey('store: refused twice')
        }
      }
      throw new TabClientError(
        'CRYPTO_UNAVAILABLE',
        'This browser could not make a device key. Try again.',
        lastError,
        detail
      )
    },

    async bindKeyIds(scope, serverKeys) {
      checkScope(scope)
      const bound: KeyRecord[] = []
      await inTransaction(options, [KEYS_STORE], 'readwrite', async (tx) => {
        const keys = tx.objectStore(KEYS_STORE)
        for (const serverKey of serverKeys) {
          if (!serverKey.publicKey) continue
          checkKeyId(serverKey.keyId)
          const found = (await request(
            keys.get([
              scope.tabContractId,
              scope.readerAddress,
              serverKey.publicKey.toLowerCase(),
            ])
          )) as KeyRecord | undefined
          if (!found || found.keyIds.includes(serverKey.keyId)) continue
          found.keyIds = [...found.keyIds, serverKey.keyId].sort(
            (a, b) => a - b
          )
          found.keyRefs = found.keyIds.map((id) =>
            keyRef(found.tab, found.reader, id)
          )
          await request(keys.put(found))
          bound.push(found)
        }
      })
      return bound.map(handle)
    },

    async get(scope, keyId) {
      checkScope(scope)
      checkKeyId(keyId)
      const found = await inTransaction(
        options,
        [KEYS_STORE],
        'readonly',
        async (tx) =>
          (await request(
            tx
              .objectStore(KEYS_STORE)
              .index(KEY_REF_INDEX)
              .get(keyRef(scope.tabContractId, scope.readerAddress, keyId))
          )) as KeyRecord | undefined
      )
      return found ? handle(found) : null
    },

    async getByPublicKey(scope, publicKey) {
      checkScope(scope)
      const found = await readOne(scope, publicKey.toLowerCase())
      return found ? handle(found) : null
    },

    async list(scope) {
      checkScope(scope)
      const all = await inTransaction(
        options,
        [KEYS_STORE],
        'readonly',
        async (tx) =>
          (await request(
            tx
              .objectStore(KEYS_STORE)
              .getAll(
                IDBKeyRange.bound(
                  [scope.tabContractId, scope.readerAddress, ''],
                  [scope.tabContractId, scope.readerAddress, '￿']
                )
              )
          )) as KeyRecord[]
      )
      return all.sort((a, b) => a.createdAt - b.createdAt).map(handle)
    },

    async markUnusable(scope, publicKey, reason) {
      checkScope(scope)
      await update(scope, publicKey.toLowerCase(), (record) => {
        record.unusable ??= { reason, at: now() }
      })
    },

    async forget(scope, publicKey) {
      checkScope(scope)
      const id = [
        scope.tabContractId,
        scope.readerAddress,
        publicKey.toLowerCase(),
      ]
      await inTransaction(
        options,
        [KEYS_STORE, LEDGER_STORE],
        'readwrite',
        async (tx) => {
          const keys = tx.objectStore(KEYS_STORE)
          const found = (await request(keys.get(id))) as KeyRecord | undefined
          if (!found) return
          const ledgers = tx.objectStore(LEDGER_STORE)
          for (const keyId of found.keyIds) {
            // `[]` sorts after every string, so this covers every writer.
            await request(
              ledgers.delete(
                IDBKeyRange.bound(
                  [found.tab, found.reader, keyId, ''],
                  [found.tab, found.reader, keyId, []]
                )
              )
            )
          }
          await request(keys.delete(id))
        }
      )
    },

    async status(scope, serverKey, currentLedger) {
      const local = await store.get(scope, serverKey.keyId)
      return sessionKeyStatus({
        serverKey,
        localKey: local?.info ?? null,
        currentLedger,
      })
    },
  }
  return store
}
