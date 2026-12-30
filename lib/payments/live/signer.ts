/**
 * This browser's balance signer: the session key in IndexedDB, the local
 * ledger, and the send of one tip. Loaded with `import()` by the payments
 * provider once a signed-in reader has a balance, so no route's first load
 * carries the Stellar SDK, the key store or IndexedDB code (scripts/perf).
 * No wallet is loaded or asked: a balance tip needs only the verified
 * address, this device's key and the server.
 */
import { StrKey } from '@stellar/stellar-sdk'
import { MAX_KEY_DAYS } from '@/convex/lib/practiceKeyDays'
import {
  DAY_LEDGERS,
  commitAcceptedTip,
  createLocalLedger,
  createSessionKeyStore,
  signTabTip,
  tabConfig,
  receiptLeafHex,
  type PreparedTabTip,
  type SessionKeyScope,
  type SignTabTipResult,
  type SubmitTipArgs,
} from '@/lib/stellar/v2/tab'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'
import { tipOutcome } from '@/system/money/tipOutcome'
import { noteSeenKeyIds, seenKeyIds } from '@/lib/tab-ui/device-memory'
import {
  acceptsUntilLedger,
  deviceKeyView,
  type DeviceKeyView,
} from '@/lib/tab-ui/key-plan'
import { keysThatCount, sentKeyRequests } from '@/lib/addMoney/keyRequests'
import { retireAfterBind } from '@/lib/addMoney/retire'
import { crossTabLocksSupported } from '@/lib/browser/crossTabLock'
import { scopeKeysBound } from '@/lib/addMoney/keyReservation'
import type { OutboxEntry, SignBase } from '../outbox'
import {
  SIGN_REFUSAL_MESSAGES,
  notePrice,
  readPriceMemory,
  signingBounds,
  type SignRefusal,
} from '../signBounds'
import { tokenContractIdFor } from '../tokenSetting'
import { sendBalanceTip, type BalanceTipDeps } from '../tip'
import { pressTooOld } from '../firstTipRequest'

/** Ledgers close about every 5 seconds. */
const LEDGER_MS = 5_000

export type ServerDevice = {
  keyId: number
  publicKey: string | null
  validUntilLedger: number
  revoked: boolean
  /** Registered by a grantor: it spends the practice gift only. */
  granted?: boolean
}

export type DeviceReading = {
  state: 'ready' | 'checking' | 'needs-setup' | 'unavailable'
  keyId: number | null
  view: DeviceKeyView['kind']
  /** This browser holds a granted key that passes the normal signing
   * readiness checks at the current ledger. */
  practiceKeyHere?: boolean
  /** That key's id on chain (0 is one). Not always `keyId`, which can be a
   * key of the reader's own. */
  practiceKeyId?: number
  /** First ledger that will refuse a tip from this practice key. */
  practiceCutoffLedger?: number
  /** The keys of this balance that can still lead to a tip and are not this
   * browser's: on another device, or here before the browser's storage was
   * cleared. A granted key counts after its end too, for as long as it
   * renews with no passkey (`leadsToTips`). Absent when
   * this browser's own keys, or the ledger, could not be read: then no key
   * may be called another device's. */
  otherKeyIds?: number[]
}

/**
 * The balance's device state for a key view. `unchecked` (an approval is
 * held but no ledger was read to check its end) and `pending` (a request
 * that registers this device's key was sent and is being confirmed) wait
 * as `checking`: they never ask for a new approval and never sign.
 */
export function deviceReading(view: DeviceKeyView): DeviceReading {
  if (view.kind === 'ready')
    return { state: 'ready', keyId: view.keyId, view: view.kind }
  if (view.kind === 'storage-unavailable')
    return { state: 'unavailable', keyId: null, view: view.kind }
  if (view.kind === 'unchecked' || view.kind === 'pending')
    return { state: 'checking', keyId: null, view: view.kind }
  return { state: 'needs-setup', keyId: null, view: view.kind }
}

/**
 * Whether whoever holds this key can still tip with no passkey. A key of the
 * reader's own: until Quilltip accepts no tip from it. A granted key renews
 * by its own signature from a day before its end until `MAX_KEY_DAYS` after
 * it (`renewable` in convex/practiceStore.ts), so it counts until then. A
 * stopped key does neither.
 */
function leadsToTips(key: ServerDevice, currentLedger: number): boolean {
  if (key.revoked) return false
  return key.granted === true
    ? currentLedger <= key.validUntilLedger + MAX_KEY_DAYS * DAY_LEDGERS
    : currentLedger < acceptsUntilLedger(key.validUntilLedger)
}

/** The keys that can still lead to a tip, but for this browser's own: `mine`,
 * the ids of every key it holds or ever held. */
function otherLiveKeys(
  devices: readonly ServerDevice[],
  mine: ReadonlySet<number>,
  currentLedger: number | null
): number[] | undefined {
  if (currentLedger === null) return undefined
  return devices
    .filter(
      (d) =>
        d.publicKey !== null &&
        !mine.has(d.keyId) &&
        leadsToTips(d, currentLedger)
    )
    .map((d) => d.keyId)
}

export type Signer = {
  scope: SessionKeyScope
  /** This device's key against the server's list, at the indexer's ledger. */
  deviceState(
    devices: ServerDevice[],
    ledger: { sequence: number; closedAt: number } | null,
    now: number
  ): Promise<DeviceReading>
  send(
    entry: OutboxEntry,
    keyId: number,
    deps: Omit<BalanceTipDeps, 'sign' | 'commit'>
  ): ReturnType<typeof sendBalanceTip>
  /** The on-chain key ids this browser holds for this reader. */
  heldKeyIds(): Promise<number[]>
  /**
   * Once a key this browser sent is bound: stops the older keys in
   * Quilltip and deletes them here. Resolves the key ids stopped.
   */
  retireAfterBind?(stop: (keyId: number) => Promise<unknown>): Promise<number[]>
}

export function createSigner(readerAddress: string): Signer {
  const config = tabConfig()
  const scope: SessionKeyScope = {
    tabContractId: config.tabContractId,
    readerAddress,
  }
  const keys = createSessionKeyStore()
  const ledger = createLocalLedger()
  const signing = {
    keys,
    ledger,
    networkPassphrase: config.networkPassphrase,
    tabContractId: config.tabContractId,
    readerAddress,
  }
  return {
    scope,
    async deviceState(devices, clock, now) {
      // Without a lock across tabs, two tabs could run one tip: no tip is
      // sent from this browser (the send queue's rule 5).
      if (!crossTabLocksSupported())
        return {
          state: 'unavailable',
          keyId: null,
          view: 'storage-unavailable',
        }
      try {
        const bound = await keys.bindKeyIds(
          scope,
          devices.map((d) => ({ keyId: d.keyId, publicKey: d.publicKey }))
        )
        const held = await keys.list(scope)
        // A setup of this page whose key is now bound ends here too.
        scopeKeysBound(
          scope.tabContractId,
          scope.readerAddress,
          new Set(
            held
              .filter((k) => k.info.keyIds.length > 0)
              .map((k) => k.info.publicKey.toLowerCase())
          )
        )
        noteSeenKeyIds(
          scope.tabContractId,
          scope.readerAddress,
          [...bound, ...held].flatMap((k) => k.info.keyIds)
        )
        const currentLedger = clock
          ? clock.sequence +
            Math.max(0, Math.floor((now - clock.closedAt) / LEDGER_MS))
          : null
        // A key prepared for a request never sent counts as nothing.
        const counted = keysThatCount(
          held.map((k) => k.info),
          sentKeyRequests(scope.tabContractId, scope.readerAddress),
          now
        )
        const seen = seenKeyIds(scope.tabContractId, scope.readerAddress)
        const local = { localKeys: counted, currentLedger, seenKeyIds: seen }
        const view = deviceKeyView({ ...local, serverKeys: devices })
        const granted = devices.filter((device) => device.granted === true)
        const practice = deviceKeyView({ ...local, serverKeys: granted })
        const practiceKey =
          practice.kind === 'ready'
            ? granted.find((device) => device.keyId === practice.keyId)
            : undefined
        return {
          ...deviceReading(view),
          practiceKeyHere: !!practiceKey,
          practiceKeyId: practiceKey?.keyId,
          practiceCutoffLedger:
            practiceKey && acceptsUntilLedger(practiceKey.validUntilLedger),
          // Each held key was bound above, by its public key, to the id the
          // server lists it under.
          otherKeyIds: otherLiveKeys(
            devices,
            new Set([...seen, ...held.flatMap((k) => k.info.keyIds)]),
            currentLedger
          ),
        }
      } catch (error) {
        // Storage this browser cannot give (no IndexedDB, or one it refuses
        // with a SecurityError) is unavailable. Any other failed read,
        // InvalidStateError among them (IndexedDB also throws it in passing
        // states), is one read: the device reads as being checked, never
        // as unable to tip, and it is read again (PaymentsEngine).
        return storageRefused(error)
          ? { state: 'unavailable', keyId: null, view: 'storage-unavailable' }
          : { state: 'checking', keyId: null, view: 'unchecked' }
      }
    },
    async heldKeyIds() {
      return (await keys.list(scope)).flatMap((k) => k.info.keyIds)
    },
    retireAfterBind(stop) {
      return retireAfterBind({ scope, store: keys, stop, now: Date.now() })
    },
    async send(entry, keyId, deps) {
      // A voucher already signed is only sent again: nothing new is signed.
      // Anything else is signed only inside this browser's bounds
      // (lib/payments/signBounds.ts), whichever money the key spends: the
      // price and the token before the prepare is asked for; the amount,
      // the writer, the key and the article against the prepared tip; and
      // the press's base, so one press never signs more than its bound.
      const now = Date.now()
      const checked = signingBounds(
        entry,
        { tokenContractId: buildToken(config.networkPassphrase) },
        readPriceMemory(readerAddress),
        now
      )
      // The receipt's article, as Core derives it for the page's writer.
      const article =
        'refused' in checked ? null : derivedArticle(checked.writer, entry)
      const refusal: SignRefusal | null =
        'refused' in checked
          ? checked.refused
          : article === null
            ? 'wrong_writer'
            : null
      if (refusal && !entry.submit) {
        reportRefusal(refusal)
        return {
          kind: 'stopped',
          reason: refusal,
          message: SIGN_REFUSAL_MESSAGES[refusal],
        }
      }
      const bounds = 'refused' in checked || !article ? null : checked
      // The pair before this press's first signature, saved on the entry.
      let base: SignBase | null = entry.signBase ?? null
      // The key and writer of the voucher this flow signed (or the saved
      // one it resends): a confirmed refusal forgets it in the ledger.
      let signedFor: { keyId: number; writer: string } | null = base
      // A voucher signed in this flow whose submit was never called: if the
      // flow ends as not sent (its save failed), it never left the device,
      // and the ledger forgets it.
      let unsent: {
        keyId: number
        writer: string
        prepareId: string
        seq: number
        leafHash: string
      } | null = null
      const forgetRefused = async (
        pair: { keyId: number; writer: string },
        args: SubmitTipArgs
      ) => {
        let leafHash: string
        try {
          leafHash = receiptLeafHex(args.receipt)
        } catch {
          return
        }
        await ledger.forgetPending(
          scope,
          pair.keyId,
          pair.writer,
          args.prepareId,
          { seq: args.receipt.seq, leafHash }
        )
      }
      const sign = async (
        prepared: PreparedTabTip
      ): Promise<SignTabTipResult> => {
        const stop = (reason: 'above_limit') => {
          reportRefusal(reason)
          return {
            kind: 'stop' as const,
            reason,
            message: 'The tip is above the allowed amount.',
          }
        }
        // Never unbounded: a signed entry whose facts fail the check (one
        // saved by an earlier build) is only sent again; a new prepare for
        // it is not signed.
        if (!bounds) return stop('above_limit')
        // A resumed press is bounded on the key and writer it was first
        // signed for, never on another.
        if (
          base &&
          (base.keyId !== prepared.keyId || base.writer !== prepared.writer)
        )
          return stop('above_limit')
        const result = await signTabTip(prepared, {
          ...signing,
          maxAmount: bounds.maxAmount,
          // Priced at the prepare more than 1.1 times above the press's
          // price, the tip names too little for what the reader pressed:
          // refused (`below_limit`) after the prepare's own checks, before
          // anything is signed.
          minAmount: bounds.minAmount,
          pressOld: () =>
            pressTooOld(entry.pressedAt ?? entry.createdAt, Date.now()),
          writer: bounds.writer,
          keyId,
          articleId: article!,
          press: {
            base: base?.cumulative ?? null,
            maxAmount: bounds.maxAmount,
            // Saved before the press's first signature, from the ledger's
            // matched state: if it cannot be saved, nothing is signed.
            noteBase: (cumulative) => {
              const first: SignBase = {
                keyId: prepared.keyId,
                writer: prepared.writer,
                cumulative,
                expiresAt: prepared.expiresAt,
              }
              let saved = false
              try {
                saved = deps.noteSignBase?.(first) ?? false
              } catch {
                saved = false
              }
              if (!saved) throw notSavedError()
              base = first
            },
          },
        })
        if (result.kind === 'stop') reportRefusal(result.reason)
        if (result.kind === 'signed') {
          signedFor = { keyId: prepared.keyId, writer: prepared.writer }
          // A replay may be a voucher an earlier page sent: never forgotten.
          unsent = result.replay
            ? null
            : {
                keyId: prepared.keyId,
                writer: prepared.writer,
                prepareId: prepared.prepareId,
                seq: prepared.seq,
                leafHash: result.voucher.leafHashes.at(-1) ?? '',
              }
        }
        return result
      }
      let submitted: SubmitTipArgs | undefined
      const outcome = await sendBalanceTip(entry, keyId, {
        ...deps,
        submitTip: async (args) => {
          // It may leave the device now: no longer forgotten as unsent.
          if (unsent?.prepareId === args.prepareId) unsent = null
          submitted = args
          return deps.submitTip(args)
        },
        sign,
        commit: async (accepted) => {
          await commitAcceptedTip(accepted, signing)
        },
      })
      // The refusal alone is not final. Closing the prepare can still lose
      // to an acceptance on another device. Wait for the flow's decision.
      // A closed receipt ends retries, but the server did accept its leaf
      // before the pair closed. Keep that evidence in the local ledger.
      if (
        submitted &&
        signedFor &&
        outcome.kind === 'refused' &&
        outcome.code !== 'TAB_NOT_ACCEPTED' &&
        !DEVICE_CODES.has(outcome.code) &&
        tipOutcome(outcome.code) === 'refused'
      )
        await forgetRefused(signedFor, submitted).catch(() => {})
      // Signed, then not saved, so never sent: the reader reads "Nothing was
      // sent", and the ledger must not keep it for a later press's base.
      const left = unsent as {
        keyId: number
        writer: string
        prepareId: string
        seq: number
        leafHash: string
      } | null
      if (left && outcome.kind === 'refused' && outcome.code === 'NOT_SENT')
        await ledger
          .forgetPending(scope, left.keyId, left.writer, left.prepareId, {
            seq: left.seq,
            leafHash: left.leafHash,
          })
          .catch(() => {})
      if (outcome.kind === 'accepted' && entry.priceUsd !== undefined)
        notePrice(readerAddress, entry.priceUsd, Date.now())
      return outcome
    },
  }
}

/**
 * Whether a failed key-store read means this browser has no storage. The
 * tab database wraps what the browser threw (`TabClientError`, with the
 * browser's error as its cause), so the causes are read too.
 */
export function storageRefused(error: unknown): boolean {
  if (typeof globalThis.indexedDB === 'undefined') return true
  let current = error
  for (let depth = 0; depth < 5 && current; depth++) {
    if ((current as { name?: unknown }).name === 'SecurityError') return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

/**
 * The token this signer may sign for: the network's native one, or a
 * valid override, under the passphrase it signs with.
 */
function buildToken(passphrase: string): string | undefined {
  const id = tokenContractIdFor(
    passphrase,
    process.env.NEXT_PUBLIC_TOKEN_CONTRACT_ID
  )
  return id && StrKey.isValidContract(id) ? id : undefined
}

/** The receipt's article id (hex) Core derives for `writer`, or null. */
function derivedArticle(writer: string, entry: OutboxEntry): string | null {
  try {
    return bytesToHex(articleId(writer, articleRef(entry.articleId)))
  } catch {
    return null
  }
}

/**
 * Says, with no reader and no amounts, that this browser refused to sign:
 * the code, the build and the network, for whoever operates it. Only the
 * console today: the site's analytics relay sends a visitor id and the page
 * path, and the backend is what this refusal distrusts.
 */
function reportRefusal(reason: string): void {
  try {
    console.warn(
      `[payments] signing refused: STOPPED_${reason} build=${process.env.NEXT_PUBLIC_BUILD_COMMIT ?? 'unknown'} network=${process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? 'unknown'}`
    )
  } catch {
    // Never in the way of the page.
  }
}

/** Refusal codes only this device makes (the save, the session check, the
 * call limit): one sent by the server is not a confirmed refusal. */
const DEVICE_CODES = new Set(['NOT_SENT', 'NOT_THIS_READER', 'NO_ANSWER'])

/** Shaped as a refusal: nothing was signed, so the tip was not sent. */
function notSavedError(): Error {
  return Object.assign(new Error('the tip could not be saved'), {
    data: { code: 'NOT_SENT', message: 'The tip could not be saved.' },
  })
}
