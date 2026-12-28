import {
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  WebAuthnError,
} from '@simplewebauthn/browser'
import type { ConvexReactClient } from 'convex/react'
import type { FunctionArgs, FunctionReturnType } from 'convex/server'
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
import type { PressEnd, PromptStep, Ready } from './flow'
import type { PasskeysSource } from './source'

const server = api.passkeyBackupPublic
type Server = typeof server
type Answered<Name extends keyof Server> = FunctionReturnType<Server[Name]>
type Got<Name extends keyof Server> = Extract<Answered<Name>, { ok: true }>
type Reason = FunctionArgs<Server['prepareRemoval']>['reason']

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
 * The account's passkeys at the server and in this browser, for one open
 * sheet. Everything a prompt needs is asked for before its button is pressed:
 * a phone opens a prompt only inside the press.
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
}: LiveDeps): Omit<PasskeysSource, 'usePasskeys' | 'signIn'> {
  let adding: (Got<'startAddBackup'> & { at: number; sent: boolean }) | null =
    null
  let candidate: Got<'submitAddCandidate'> | null = null
  let confirming: (Got<'beginConfirmSession'> & { until: number }) | null = null
  let testing: (Got<'beginProveBackup'> & { until: number }) | null = null
  let add: Got<'completeAddProofAndPrepare'> | null = null
  let removal: Got<'prepareRemoval'> | null = null
  /** Which removal the next step belongs to. */
  let reason: Reason = { kind: 'continue' }

  const until = (from: number, hold: number) => {
    const end = from + hold
    return end > now() ? end : null
  }
  const held = (it: { until: number } | null) =>
    it && it.until > now() ? it.until : null
  const createUntil = () =>
    adding && !candidate ? until(adding.at, CREATE_HOLD_MS) : null
  const createdUntil = () =>
    adding && candidate ? until(adding.at, CREATED_HOLD_MS) : null

  /** Until when a prepared approval can be asked for, with a reading of the
   * ledger that is this page's own. Null: not any more. */
  async function approvable(
    request: Got<'completeAddProofAndPrepare'> | Got<'prepareRemoval'> | null
  ): Promise<number | null> {
    if (!request) return null
    const last =
      request.maxTime * 1000 - MIN_REQUEST_TIME_MS - APPROVAL_MARGIN_MS
    if (last <= now()) return null
    const reading = await clock!.refresh({ server: request.preparedLedger })
    if (
      request.signatureExpirationLedger <
      reading.sequence + 2 * MIN_SIGNATURE_LEDGERS
    )
      return null
    return Math.min(last, reading.readAt + LEDGER_HOLD_MS)
  }

  async function prepareRemoval() {
    const got = await convex.action(server.prepareRemoval, { reason })
    removal = got.ok ? got : null
    return got
  }

  async function ask(step: PromptStep): Promise<Ready> {
    switch (step) {
      case 'confirm': {
        const still = held(confirming)
        if (still) return { until: still }
        const got = await convex.action(server.beginConfirmSession, { origin })
        if (!got.ok) return { answer: got.answer }
        confirming = { ...got, until: now() + CHALLENGE_HOLD_MS }
        return { until: confirming.until }
      }
      case 'create': {
        const still = createUntil()
        if (still) return { until: still }
        candidate = add = null
        const got = await convex.action(server.startAddBackup, { origin })
        if (!got.ok) return { answer: got.answer }
        adding = { ...got, at: now(), sent: false }
        return { until: adding.at + CREATE_HOLD_MS }
      }
      case 'check': {
        const still = createdUntil()
        return still ? { until: still } : { answer: UNCHANGED }
      }
      case 'approve': {
        const still = await approvable(add)
        if (still) return { until: still }
        if (!adding || !createdUntil()) return { answer: UNCHANGED }
        const got = await convex.action(server.completeAddProofAndPrepare, {
          enrollmentId: adding.enrollmentId,
        })
        if (!got.ok) return { answer: got.answer }
        add = got
        const end = await approvable(add)
        return end ? { until: end } : { answer: NOT_NOW }
      }
      case 'test': {
        const still = held(testing)
        if (still) return { until: still }
        const got = await convex.action(server.beginProveBackup, { origin })
        if (!got.ok) return { answer: got.answer }
        testing = { ...got, until: now() + CHALLENGE_HOLD_MS }
        return { until: testing.until }
      }
      case 'remove': {
        const still = await approvable(removal)
        if (still) return { until: still }
        const got = await prepareRemoval()
        if (!got.ok) return { answer: got.answer }
        const end = await approvable(got)
        return end ? { until: end, step: got.step } : { answer: null }
      }
    }
  }

  // Two askings at once would make two requests, and the older one is void.
  const asking = new Map<PromptStep, Promise<Ready>>()
  function ready(step: PromptStep): Promise<Ready> {
    const running = asking.get(step)
    if (running) return running
    // Nothing is approved while a prompt is prepared, so with no answer the
    // account is as it was. Where a removal is open that is no comfort: the
    // person is offered to check again.
    const asked = ask(step)
      .catch((): Ready => ({ answer: step === 'remove' ? null : NOT_NOW }))
      .finally(() => asking.delete(step))
    asking.set(step, asked)
    return asked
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

  const requestOf = (
    p: Got<'completeAddProofAndPrepare'> | Got<'prepareRemoval'>
  ): PasskeyRequest => ({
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
  const approver = (
    p: Got<'completeAddProofAndPrepare'> | Got<'prepareRemoval'>,
    signal: AbortSignal
  ) => ({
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

  async function press(
    step: PromptStep,
    signal: AbortSignal
  ): Promise<PressEnd> {
    switch (step) {
      case 'confirm': {
        if (!confirming || !held(confirming)) return { end: 'stale' }
        const asked = confirming
        const p = await prompt(signal, () => passkey(asked, asked.credentialId))
        if ('end' in p) return p.end
        confirming = null
        const got = await before(
          convex.action(server.completeConfirmSession, {
            token: asked.token,
            responseJson: JSON.stringify(p.got),
          })
        )
        return got.ok ? { end: 'next' } : answered(got.answer)
      }
      case 'create': {
        if (!adding || !createUntil()) return { end: 'stale' }
        const { options, enrollmentId } = adding
        const p = await prompt(signal, () => create({ optionsJSON: options }))
        if ('end' in p) return p.end
        const got = await before(
          convex.action(server.submitAddCandidate, {
            enrollmentId,
            responseJson: JSON.stringify(p.got),
          })
        )
        if (!got.ok) {
          adding = null
          return answered(got.answer)
        }
        candidate = got
        return { end: 'next' }
      }
      case 'check': {
        if (!adding || !candidate || !createdUntil()) return { end: 'stale' }
        const { enrollmentId } = adding
        const { proofChallenge, rpId, timeout, credentialId } = candidate
        const p = await prompt(signal, () =>
          passkey({ challenge: proofChallenge, rpId, timeout }, credentialId)
        )
        if ('end' in p) return p.end
        const got = await before(
          convex.action(server.completeAddProofAndPrepare, {
            enrollmentId,
            responseJson: JSON.stringify(p.got),
          })
        )
        if (!got.ok) return answered(got.answer)
        add = got
        return { end: 'next' }
      }
      case 'approve': {
        if (!add || !adding || !chain) return { end: 'stale' }
        const request = add
        const p = await approval(
          approveBackupAdd(approver(request, signal), requestOf(request), {
            name: request.targetName,
            signerKey: request.targetSignerKeyHex,
          })
        )
        if ('end' in p) return p.end
        add = null
        adding.sent = true
        return after(
          convex.action(server.submitAdd, {
            opId: request.opId,
            signedEntryB64: p.entry,
          })
        )
      }
      case 'test': {
        if (!testing || !held(testing)) return { end: 'stale' }
        const asked = testing
        // Any passkey of the site may answer, as at a sign-in: that the
        // backup is offered there is what is tested.
        const p = await prompt(signal, () => passkey(asked))
        if ('end' in p) return p.end
        testing = null
        return after(
          convex.action(server.completeProveBackup, {
            token: asked.token,
            responseJson: JSON.stringify(p.got),
          })
        )
      }
      case 'remove': {
        if (!removal || !chain) return { end: 'stale' }
        const request = removal
        const { targetRuleId, targetValidUntil } = request
        const p = await approval(
          request.kind === 'backup_expire'
            ? approveBackupExpire(
                approver(request, signal),
                requestOf(request),
                { ruleId: targetRuleId, validUntil: targetValidUntil ?? 0 }
              )
            : approveBackupRemove(
                approver(request, signal),
                requestOf(request),
                targetRuleId
              )
        )
        if ('end' in p) return p.end
        removal = null
        reason = { kind: 'continue' }
        return after(
          convex.action(server.submitRemoval, {
            opId: request.opId,
            signedEntryB64: p.entry,
          })
        )
      }
    }
  }

  async function account(): Promise<BackupAnswer | 'none' | null> {
    const got = await convex.action(server.inspectAccount, {})
    // Read, and nothing is open.
    return got.ok && got.answer === null ? 'none' : got.answer
  }

  return {
    ready,
    press,
    async look(at) {
      try {
        if (at === 'account') return { answer: await account() }
        reason =
          at === 'open'
            ? { kind: 'continue' }
            : { kind: 'lost', passkeyId: at.lost }
        const got = await prepareRemoval()
        if (got.ok) {
          const end = await approvable(got).catch(() => null)
          return { answer: got.step, ...(end ? { until: end } : {}) }
        }
        // Nothing left to remove: how the account stands decides.
        return got.answer?.kind === 'retry_now' && got.answer.needsReconcile
          ? { answer: await account() }
          : { answer: got.answer }
      } catch {
        return { answer: null }
      }
    },
    leave() {
      const quietly = (call: Promise<unknown>) => void call.catch(() => {})
      for (const request of [add, removal])
        if (request)
          quietly(
            convex.mutation(server.cancelPrepared, { opId: request.opId })
          )
      if (adding && !adding.sent)
        quietly(
          convex.mutation(server.cancelAddEnrollment, {
            enrollmentId: adding.enrollmentId,
          })
        )
      adding = candidate = confirming = testing = add = removal = null
    },
  }
}
