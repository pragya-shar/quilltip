import {
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  WebAuthnError,
} from '@simplewebauthn/browser'
import type { ConvexReactClient } from 'convex/react'
import type { FunctionArgs } from 'convex/server'
import { api } from '@/lib/convex/api'
import {
  MAX_LEDGER_AGE_MS,
  MIN_REQUEST_TIME_MS,
  MIN_SIGNATURE_LEDGERS,
  PasskeyApprovalRefused,
  type PasskeyRequest,
} from '@/lib/passkey/approve'
import type { BackupAnswer } from '@/lib/passkey/backupAnswers'
import {
  approveBackupAdd,
  approveBackupExpire,
  approveBackupRemove,
} from '@/lib/passkey/backupFlow'
import { createLedgerClock, type LedgerClock } from '@/lib/passkey/ledgerClock'
import { startPromptSeen } from '@/lib/passkey/promptSeen'
import { buildTipsChain, type TipsChain } from '@/lib/passkey/tipsChain'
import type { SignedBalanceCall } from '@/lib/balance/signer'
import type { Looked, PressEnd, Ready } from './flow'
import {
  standingId,
  type AddChange,
  type Ask,
  type Made,
  type Prepared,
  type RemoveChange,
  type Removing,
  type Standing,
} from './prepared'
import type { PasskeysSource } from './source'

type Reason = FunctionArgs<
  (typeof api)['passkeyBackupPublic']['prepareRemoval']
>['reason']
type Change = AddChange | RemoveChange

export type LiveDeps = {
  convex: Pick<ConvexReactClient, 'action' | 'mutation'>
  chain?: TipsChain | null
  clock?: LedgerClock
  create?: typeof startRegistration
  get?: typeof startAuthentication
  /** Closes the prompt `create` or `get` opened. */
  closePrompt?: () => void
  /** For the approvals, which ask the browser themselves. */
  credentials?: Pick<CredentialsContainer, 'get'>
  origin?: string
  now?: () => number
}

/** How long what a prompt needs is used, from the moment it came: counted on
 * this page, because a phone's clock can be minutes off. The server keeps a
 * challenge 5 minutes and a new passkey 10, a prompt can stand for 2, and a
 * new passkey has two more prompts after the first. */
export const CHALLENGE_HOLD_MS = 3 * 60_000
export const CREATE_HOLD_MS = 5 * 60_000
export const CREATED_HOLD_MS = 8 * 60_000
/** An approval is not asked for in the last moments of its request. */
const APPROVAL_MARGIN_MS = 15_000
/** The signer refuses an older reading of the ledger. */
const LEDGER_HOLD_MS = MAX_LEDGER_AGE_MS - 5_000

const answered = (answer: BackupAnswer | null): PressEnd => ({
  end: 'answered',
  answer,
})
/** Said only where nothing was approved. */
const UNCHANGED: BackupAnswer = { kind: 'retry_now', lostStillWorks: false }
const NOT_NOW: BackupAnswer = {
  kind: 'retry_later',
  context: 'add',
  lostStillWorks: false,
}
/** To a page that does not wait for an answer any more. */
const NOBODY = { answer: null }

const reasonOf = (of: Removing): Reason =>
  of === 'open'
    ? { kind: 'continue' }
    : of === 'added'
      ? { kind: 'stray' }
      : { kind: 'lost', passkeyId: of.lost }

/** Each request that prepares a change ends the one before it, in the order
 * they reach the server. So a page sends them one after the other: an earlier
 * one that was slow never ends a later one. */
const lines = new WeakMap<object, Promise<unknown>>()
function inLine<T>(
  line: object,
  signal: AbortSignal,
  send: () => Promise<T>
): Promise<T | null> {
  const turn = (lines.get(line) ?? Promise.resolve()).then(() =>
    signal.aborted ? null : send()
  )
  lines.set(
    line,
    turn.catch(() => {})
  )
  return turn
}

/** Why a prompt gave nothing. Nothing was approved in any of these. */
function refusedBy(error: unknown): PressEnd {
  if (error instanceof PasskeyApprovalRefused) {
    switch (error.code) {
      case 'PASSKEY_CANCELLED':
        return { end: 'cancelled' }
      case 'REQUEST_STALE':
      case 'LEDGER_UNKNOWN':
        return { end: 'stale' }
      case 'LEDGER_DISAGREES':
        return answered(NOT_NOW)
      default:
        return answered(UNCHANGED)
    }
  }
  const cause = error instanceof WebAuthnError ? error.cause : error
  switch ((cause as Error | null)?.name) {
    case 'NotAllowedError':
    case 'AbortError':
      return { end: 'cancelled' }
    case 'InvalidStateError':
      return { end: 'held' }
    default:
      return answered(UNCHANGED)
  }
}

/**
 * The account's passkeys at the server and in this browser. Everything a prompt
 * needs is asked for before its button is pressed: a phone opens a prompt only
 * inside the press.
 */
export function createLivePasskeys({
  convex,
  chain = buildTipsChain(),
  clock = chain ? createLedgerClock({ rpcUrl: chain.rpcUrl }) : undefined,
  create = startRegistration,
  get = startAuthentication,
  closePrompt = () => WebAuthnAbortService.cancelCeremony(),
  credentials,
  origin = window.location.origin,
  now = Date.now,
}: LiveDeps): Omit<PasskeysSource, 'usePasskeys' | 'useSignOut'> {
  /** Approved, or let go already. */
  const over = new Set<string>()
  function letGo(it: Standing) {
    const id = standingId(it)
    if (over.has(id)) return
    over.add(id)
    const call =
      'opId' in it
        ? convex.mutation(api.passkeyBackupPublic.cancelPrepared, it)
        : convex.mutation(api.passkeyBackupPublic.cancelAddEnrollment, it)
    // Where it does not arrive, the server ends it by its own time.
    void call.catch(() => {})
  }

  const until = (from: number, hold: number) => {
    const end = from + hold
    return end > now() ? end : null
  }
  const lasting = (held: Prepared, end: number): Prepared =>
    held.until === end ? held : { ...held, until: end }

  /** Until when a prepared approval can be asked for, with a reading of the
   * ledger that is this page's own. Null: not any more. */
  async function approvable(change: Change): Promise<number | null> {
    const last =
      change.maxTime * 1000 - MIN_REQUEST_TIME_MS - APPROVAL_MARGIN_MS
    if (last <= now()) return null
    const reading = await clock!.refresh({ server: change.preparedLedger })
    if (
      change.signatureExpirationLedger <
      reading.sequence + 2 * MIN_SIGNATURE_LEDGERS
    )
      return null
    return Math.min(last, reading.readAt + LEDGER_HOLD_MS)
  }
  /** The same of a change that has just come. */
  async function approvableNow(change: Change): Promise<number | null> {
    const end = await approvable(change).catch(() => null)
    if (!end) letGo({ opId: change.opId })
    return end
  }
  /** What is held, for as long as it can be approved. Another one is not
   * prepared while its button can be pressed: that would end this one. */
  async function still(
    held: Extract<Prepared, { change: Change }>
  ): Promise<Prepared | null> {
    const end = await approvable(held.change)
    return end ? lasting(held, end) : held.until > now() ? held : null
  }

  const prepareRemoval = (of: Removing, signal: AbortSignal) =>
    inLine(convex, signal, () =>
      convex.action(api.passkeyBackupPublic.prepareRemoval, {
        reason: reasonOf(of),
      })
    )
  const prepareAdd = (made: Made, signal: AbortSignal, responseJson?: string) =>
    inLine(convex, signal, () =>
      convex.action(api.passkeyBackupPublic.completeAddProofAndPrepare, {
        enrollmentId: made.begun.enrollmentId,
        ...(responseJson ? { responseJson } : {}),
      })
    )

  async function answerTo(
    ask: Ask,
    held: Prepared | null,
    signal: AbortSignal
  ): Promise<Ready> {
    switch (ask.step) {
      case 'create': {
        if (held?.step === 'create') {
          const end = until(held.begun.at, CREATE_HOLD_MS)
          if (end) return { held: lasting(held, end) }
        }
        const got = await convex.action(
          api.passkeyBackupPublic.startAddBackup,
          { origin }
        )
        if (!got.ok) return { answer: got.answer }
        const begun = { ...got, at: now() }
        return {
          held: { step: 'create', begun, until: begun.at + CREATE_HOLD_MS },
        }
      }
      case 'check': {
        const { made } = ask
        const end = until(made.begun.at, CREATED_HOLD_MS)
        return end
          ? { held: { step: 'check', made, until: end } }
          : { answer: UNCHANGED }
      }
      case 'approve': {
        const same = held?.step === 'approve' ? await still(held) : null
        if (same) return { held: same }
        const { made } = ask
        if (!until(made.begun.at, CREATED_HOLD_MS)) return { answer: UNCHANGED }
        const got = await prepareAdd(made, signal)
        if (!got) return NOBODY
        if (!got.ok) return { answer: got.answer }
        const end = await approvableNow(got)
        return end
          ? { held: { step: 'approve', made, change: got, until: end } }
          : { answer: NOT_NOW }
      }
      case 'test': {
        if (held?.step === 'test' && held.until > now()) return { held }
        const asked = await convex.action(
          api.passkeyBackupPublic.beginProveBackup,
          { origin }
        )
        return asked.ok
          ? { held: { step: 'test', asked, until: now() + CHALLENGE_HOLD_MS } }
          : { answer: asked.answer }
      }
      case 'remove': {
        const same = held?.step === 'remove' ? await still(held) : null
        if (same) return { held: same }
        const { of } = ask
        const got = await prepareRemoval(of, signal)
        if (!got) return NOBODY
        if (!got.ok) return { answer: got.answer }
        const end = await approvableNow(got)
        return end
          ? {
              held: { step: 'remove', of, change: got, until: end },
              step: got.step,
            }
          : { answer: null }
      }
    }
  }

  /** A prompt of the browser's own, opened here, inside the press. */
  async function prompt<T>(
    signal: AbortSignal,
    open: () => Promise<T>
  ): Promise<{ got: T } | { end: PressEnd }> {
    signal.addEventListener('abort', closePrompt, { once: true })
    const asked = open()
    const seen = startPromptSeen()
    try {
      return { got: await asked }
    } catch (error) {
      // A browser can refuse in no time: the pressed button is seen first.
      if (!signal.aborted) await seen.wait()
      return { end: refusedBy(error) }
    } finally {
      seen.end()
      signal.removeEventListener('abort', closePrompt)
    }
  }
  /** The approval opens its own prompt and closes it with the signal. */
  const approval = async (
    asked: Promise<SignedBalanceCall>
  ): Promise<{ entry: string } | { end: PressEnd }> => {
    try {
      const signed = await asked
      return signed.kind === 'auth' && signed.signedEntries.length === 1
        ? { entry: signed.signedEntries[0]! }
        : { end: answered(UNCHANGED) }
    } catch (error) {
      return { end: refusedBy(error) }
    }
  }

  const passkey = (
    asked: { challenge: string; rpId: string; timeout: number },
    credentialId?: string
  ) =>
    get({
      optionsJSON: {
        challenge: asked.challenge,
        rpId: asked.rpId,
        timeout: asked.timeout,
        userVerification: 'required',
        ...(credentialId
          ? { allowCredentials: [{ id: credentialId, type: 'public-key' }] }
          : {}),
      },
    })

  const requestOf = (p: Change): PasskeyRequest => ({
    requestId: p.opId,
    clock: { sequence: p.preparedLedger, closedAt: 0 },
    maxTime: p.maxTime,
    payload: {
      kind: 'auth',
      entries: [
        {
          b64: p.preparedEntryB64,
          contexts: 1,
          expiration: p.signatureExpirationLedger,
        },
      ],
    },
  })
  const approver = (p: Change, signal: AbortSignal) => ({
    account: p.account,
    credentialId: p.approverCredentialId,
    publicKey: p.approverPublicKey,
    ruleId: p.approverRuleId,
    chain: chain!.chain,
    ledger: () => clock!.current(),
    signal,
    now,
    ...(credentials ? { credentials } : {}),
  })

  /** No answer to something that was not approved yet changes nothing. */
  const before = async <T>(call: Promise<T>) =>
    call.catch(() => ({ ok: false as const, answer: UNCHANGED }))
  /** No answer to an approval: it may or may not have arrived. */
  const after = async (
    call: Promise<{ answer: BackupAnswer | null }>
  ): Promise<PressEnd> =>
    call.then(
      ({ answer }) => answered(answer),
      () => ({ end: 'silent' })
    )

  /** From here on the approval is the person's word: nothing lets it go. One
   * that was left in that very moment was let go before it, and is not sent. */
  const approved = (signal: AbortSignal, ...ids: string[]) => {
    if (signal.aborted) return false
    for (const id of ids) over.add(id)
    return true
  }

  async function press(held: Prepared, signal: AbortSignal): Promise<PressEnd> {
    if (held.until <= now()) return { end: 'stale' }
    switch (held.step) {
      case 'create': {
        const { begun } = held
        const p = await prompt(signal, () =>
          create({ optionsJSON: begun.options })
        )
        if ('end' in p) return p.end
        const passkey = await before(
          convex.action(api.passkeyBackupPublic.submitAddCandidate, {
            enrollmentId: begun.enrollmentId,
            responseJson: JSON.stringify(p.got),
          })
        )
        return passkey.ok
          ? { end: 'next', made: { step: 'check', begun, passkey } }
          : answered(passkey.answer)
      }
      case 'check': {
        const { proofChallenge, rpId, timeout, credentialId } =
          held.made.passkey
        const p = await prompt(signal, () =>
          passkey({ challenge: proofChallenge, rpId, timeout }, credentialId)
        )
        if ('end' in p) return p.end
        const change = await before(
          prepareAdd(held.made, signal, JSON.stringify(p.got))
        )
        if (!change) return { end: 'cancelled' }
        if (!change.ok) return answered(change.answer)
        const made: Made = { ...held.made, step: 'approve' }
        return {
          end: 'next',
          made,
          // The ledger is read before it is approved.
          held: { step: 'approve', made, change, until: 0 },
        }
      }
      case 'approve': {
        if (!chain) return { end: 'stale' }
        const { change, made } = held
        const p = await approval(
          approveBackupAdd(approver(change, signal), requestOf(change), {
            name: change.targetName,
            signerKey: change.targetSignerKeyHex,
          })
        )
        if ('end' in p) return p.end
        if (!approved(signal, change.opId, made.begun.enrollmentId))
          return { end: 'cancelled' }
        return after(
          convex.action(api.passkeyBackupPublic.submitAdd, {
            opId: change.opId,
            signedEntryB64: p.entry,
          })
        )
      }
      case 'test': {
        const { asked } = held
        // Any passkey of the site may answer, as at a sign-in: that the
        // backup is offered there is what is tested.
        const p = await prompt(signal, () => passkey(asked))
        if ('end' in p) return p.end
        return after(
          convex.action(api.passkeyBackupPublic.completeProveBackup, {
            token: asked.token,
            responseJson: JSON.stringify(p.got),
          })
        )
      }
      case 'remove': {
        if (!chain) return { end: 'stale' }
        const { change } = held
        const p = await approval(
          change.kind === 'backup_expire'
            ? approveBackupExpire(approver(change, signal), requestOf(change), {
                ruleId: change.targetRuleId,
                validUntil: change.targetValidUntil ?? 0,
              })
            : approveBackupRemove(
                approver(change, signal),
                requestOf(change),
                change.targetRuleId
              )
        )
        if ('end' in p) return p.end
        if (!approved(signal, change.opId)) return { end: 'cancelled' }
        return after(
          convex.action(api.passkeyBackupPublic.submitRemoval, {
            opId: change.opId,
            signedEntryB64: p.entry,
          })
        )
      }
    }
  }

  async function account(): Promise<Looked> {
    const got = await convex.action(api.passkeyBackupPublic.inspectAccount, {})
    if (!got.ok) return { answer: got.answer }
    // Read, and nothing is open.
    if (got.answer === null) return { answer: 'none' }
    return { answer: got.answer, added: got.canRemoveAdded }
  }

  return {
    // Nothing is approved while a prompt is prepared, so with no answer the
    // account is as it was. Where a removal is open that is no comfort: the
    // person is offered to check again.
    ready: (ask, held, signal) =>
      answerTo(ask, held, signal).catch(
        (): Ready => ({ answer: ask.step === 'remove' ? null : NOT_NOW })
      ),
    press,
    async look(at, signal) {
      try {
        if (at === 'account') return await account()
        const got = await prepareRemoval(at, signal)
        if (!got) return NOBODY
        if (got.ok) {
          const end = await approvable(got).catch(() => null)
          return {
            answer: got.step,
            held: { step: 'remove', of: at, change: got, until: end ?? 0 },
          }
        }
        // Nothing left to remove: how the account stands decides.
        return got.answer?.kind === 'retry_now' && got.answer.needsReconcile
          ? await account()
          : { answer: got.answer }
      } catch {
        return NOBODY
      }
    },
    letGo,
  }
}
