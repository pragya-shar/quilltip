import type { Sender } from './devices'
import {
  StepError,
  type AddMoneyServices,
  type Operation,
  type PreparedRequest,
  type Reading,
  type SignedBalanceCall,
} from './services'

/**
 * A request belongs to one signed-in reader and one linked wallet: the pair
 * it was prepared for. When either changes before it is sent, the request is
 * dropped and the sheet starts again from its check, so nobody is asked to
 * approve a request that was reviewed for another account or another wallet.
 */
export type ReaderRequest = PreparedRequest & { reader: Sender }

/** The reader or the wallet is not the request's any more: the wallet was
 * not asked, or what it approved was not sent. */
export class ReaderChanged extends Error {
  constructor() {
    super('reader-changed')
    this.name = 'ReaderChanged'
  }
}

/** Nobody is signed in here, and the page knows it: a read with no answer
 * yet is not that. */
export const nobodyHere = (reading: Reading | undefined): boolean =>
  reading !== undefined && reading.userId === null

/** A request the open sheet sent, as that sheet follows it; null when it
 * follows none. A step has a `polled` once it follows a request by its hash:
 * until then the request may be held back, or refused, unsent. */
export type Followed = 'waiting' | 'confirmed' | null
export const followedAt = (step: {
  at: string
  polled?: 'SUCCESS' | null
}): Followed =>
  step.at === 'added' || step.at === 'done' || step.polled === 'SUCCESS'
    ? 'confirmed'
    : step.polled === null
      ? 'waiting'
      : null

export async function prepareFor(
  services: AddMoneyServices,
  op: Operation,
  reader: Sender
): Promise<ReaderRequest> {
  return { ...(await services.prepare(op, reader.address)), reader }
}

/** Whether the request (or what a sheet was opened for) is for whoever is
 * signed in now, asked at the call: a change that no render has shown yet
 * counts. */
export function isForReaderNow(
  services: AddMoneyServices,
  { reader }: Pick<ReaderRequest, 'reader'>
): boolean {
  const now = services.reader()
  return (
    now !== null &&
    now.userId === reader.userId &&
    now.address === reader.address
  )
}

/** Asks the wallet, only for the reader the request was prepared for. The
 * wallet is asked inside this call, as its window must open in the tap. */
export async function approveFor(
  services: AddMoneyServices,
  prepared: ReaderRequest,
  consent?: { cancelsWithdrawal: boolean }
): Promise<SignedBalanceCall> {
  const still = () => isForReaderNow(services, prepared)
  if (!still()) throw new ReaderChanged()
  return services.approve(prepared, prepared.reader.address, consent, still)
}

/** Sends what the wallet approved, only for that same reader. Otherwise it
 * is dropped, as after a Cancel. */
export async function submitFor(
  services: AddMoneyServices,
  signed: SignedBalanceCall,
  prepared: ReaderRequest
): Promise<string> {
  const still = () => isForReaderNow(services, prepared)
  if (!still()) {
    services.drop(signed)
    throw new ReaderChanged()
  }
  return services.submit(signed, prepared, still)
}

/**
 * The same, with the request's own hash also when the network does not take
 * it (`refused`). That is no answer yet: another tab can have sent the very
 * same request, so the network is asked before a sheet says that nothing
 * was done. Any other failure is thrown.
 */
export async function submitOrRefused(
  services: AddMoneyServices,
  signed: SignedBalanceCall,
  prepared: ReaderRequest
): Promise<{ hash: string; refused: 'FAILED' | 'TIMEOUT' | null }> {
  try {
    return { hash: await submitFor(services, signed, prepared), refused: null }
  } catch (error) {
    const { payload } = prepared
    const end = error instanceof StepError && error.failure.kind
    if (payload.kind !== 'tx' || (end !== 'failed' && end !== 'expired'))
      throw error
    return {
      hash: payload.hash,
      refused: end === 'failed' ? 'FAILED' : 'TIMEOUT',
    }
  }
}
