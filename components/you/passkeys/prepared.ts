import type { FunctionReturnType } from 'convex/server'
import type { api } from '@/lib/convex/api'
import type { MyPasskeys } from '@/lib/passkey/backupAnswers'

/**
 * What a prompt answers or signs, as one value that is never changed. The
 * sheet's own state holds it (`Flow.held`), beside the screen that names it, so
 * a button opens a prompt for exactly what its screen says. Nothing else keeps
 * a prepared change.
 */

type Server = (typeof api)['passkeyBackupPublic']
export type Got<Name extends keyof Server> = Extract<
  FunctionReturnType<Server[Name]>,
  { ok: true }
>
export type AddChange = Got<'completeAddProofAndPrepare'>
export type RemoveChange = Got<'prepareRemoval'>

/** One press, one prompt. */
export type PromptStep = 'create' | 'check' | 'approve' | 'test' | 'remove'

/** What a person removes: a passkey added outside Quilltip, or a lost one. */
export type Plan = 'added' | { lost: string }
/** `open`: the removal that has begun, whoever asked for it. */
export type Removing = Plan | 'open'

/** A backup passkey was begun, `at` that moment by this page's clock. */
export type Begun = Got<'startAddBackup'> & { at: number }
/** It exists on a device: going back and in again goes on with it, and makes
 * no second one. `step` is the one that comes next. */
export type Made = {
  step: 'check' | 'approve'
  begun: Begun
  passkey: Got<'submitAddCandidate'>
}

/** What the button of a screen needs before it can be pressed. */
export type Ask =
  | { step: 'create' | 'test' }
  | { step: 'check' | 'approve'; made: Made }
  | { step: 'remove'; of: Removing }

/** The answer to one ask. `until`: how long its prompt can be opened, by this
 * page's clock; 0: not before it was looked at once more. */
export type Prepared = { until: number } & (
  | { step: 'create'; begun: Begun }
  | { step: 'test'; asked: Got<'beginProveBackup'> }
  | { step: 'check'; made: Made }
  | { step: 'approve'; made: Made; change: AddChange }
  | { step: 'remove'; of: Removing; change: RemoveChange }
)

/** Two asks with one key are the same one. */
export const askKey = (ask: Ask | Prepared): string =>
  JSON.stringify([
    ask.step,
    'of' in ask ? ask.of : 'made' in ask ? ask.made.begun.enrollmentId : null,
  ])
export const answers = (held: Prepared | null, ask: Ask): held is Prepared =>
  held !== null && askKey(held) === askKey(ask)

/** The last check before a prompt: the server's own word of what it prepared
 * is what the screen names. */
export function isNamed(held: Prepared, { passkeys }: MyPasskeys): boolean {
  if (held.step === 'approve')
    return held.change.credentialId === held.made.passkey.credentialId
  if (held.step !== 'remove') return true
  const { reason, passkeyId } = held.change.names
  switch (held.of) {
    case 'added':
      return reason === 'stray' && passkeyId === null
    case 'open':
      // The passkey of a removal that has begun left the list with its first
      // approval.
      return passkeys.every((k) => k.id !== passkeyId)
    default:
      return reason === 'lost' && passkeyId === held.of.lost
  }
}

/** What stands at the server until it is approved or let go. */
export type Standing =
  | { opId: (AddChange | RemoveChange)['opId'] }
  | { enrollmentId: Begun['enrollmentId'] }
export const standingId = (it: Standing): string =>
  'opId' in it ? it.opId : it.enrollmentId

export function standing({
  held,
  made,
}: {
  held?: Prepared | null
  made?: Made | null
}): Standing[] {
  const begun = [
    made?.begun,
    held && 'begun' in held ? held.begun : null,
    held && 'made' in held ? held.made.begun : null,
  ]
  return [
    ...(held && 'change' in held ? [{ opId: held.change.opId }] : []),
    ...begun.flatMap((it) => (it ? [{ enrollmentId: it.enrollmentId }] : [])),
  ]
}
