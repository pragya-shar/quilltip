/**
 * The page's own reading of the network's latest ledger, for a passkey
 * signature's expiry (`lib/balance/passkeySigner.ts`). It asks the build's
 * Stellar RPC (`getLatestLedger`), never Quilltip's backend: a backend that
 * set the clock could keep one approval valid for months.
 *
 * `refresh()` runs before the tap (when the sheet opens, and again while it
 * stays open); `current()` is synchronous, so the system sheet still opens
 * from the tap. A reading is used only while fresh (the signer's limit).
 *
 * One answer cannot move the clock far ahead: after the first reading, a new
 * one is accepted only up to the previous reading plus the ledgers the
 * elapsed time allows (one per `MIN_LEDGER_MS`, plus `LEDGER_MARGIN`). An
 * answer further ahead is refused, and the clock starts over from it only
 * when it agrees with the server's clock that the caller passes, or when the
 * next answer agrees with it: so a wrong first reading, faster ledgers or a
 * long gap never lock the page. A step back within `LEDGER_MARGIN` (a
 * lagging node) keeps the higher sequence; a larger one starts the clock
 * over, since a lower reading only shortens a signature's life.
 */

export type LedgerReading = {
  /** The latest ledger sequence the network answered. */
  sequence: number
  /** When it answered, ms since the epoch, by this page's clock. */
  readAt: number
}

export type LedgerClock = {
  /**
   * `server`: the server's clock for a prepared request, if the page has one.
   * It is used only to accept an answer ahead of the time passed that agrees
   * with it.
   */
  refresh(hint?: { server?: number }): Promise<LedgerReading>
  current(): LedgerReading | null
}

/** Ledgers close about every 5 s; a faster pace than this is refused. */
export const MIN_LEDGER_MS = 4_000
/**
 * Ledgers a reading may run ahead of the elapsed time, for jitter; also the
 * step back that keeps the higher sequence.
 */
export const LEDGER_MARGIN = 10
/** Ledgers an answer and the server's clock may differ by to agree. */
export const SERVER_AGREEMENT = 12
/** A request with no answer by then fails; the next refresh asks again. */
export const LEDGER_TIMEOUT_MS = 5_000

/** The highest sequence a reading allows at `at`. */
function within(from: LedgerReading, at: number): number {
  return (
    from.sequence +
    Math.ceil(Math.max(0, at - from.readAt) / MIN_LEDGER_MS) +
    LEDGER_MARGIN
  )
}

export function createLedgerClock(deps: {
  /** The build's Stellar RPC URL, never a server answer. */
  rpcUrl: string
  fetch?: typeof fetch
  now?: () => number
}): LedgerClock {
  const now = deps.now ?? Date.now
  const doFetch = deps.fetch ?? fetch
  let reading: LedgerReading | null = null
  /** The last answer refused as too far ahead, kept for the next answer. */
  let ahead: LedgerReading | null = null
  let pending: Promise<LedgerReading> | null = null

  function start(sequence: number, at: number): LedgerReading {
    reading = { sequence, readAt: at }
    ahead = null
    return reading
  }

  function accept(sequence: number, at: number, server?: number) {
    if (!reading) return start(sequence, at)
    if (sequence > within(reading, at)) {
      const agrees =
        (Number.isInteger(server) &&
          Math.abs(sequence - server!) <= SERVER_AGREEMENT) ||
        (ahead !== null &&
          sequence >= ahead.sequence - LEDGER_MARGIN &&
          sequence <= within(ahead, at))
      if (agrees) return start(sequence, at)
      ahead = { sequence, readAt: at }
      throw new Error('The network answered a ledger too far ahead.')
    }
    if (sequence < reading.sequence - LEDGER_MARGIN) return start(sequence, at)
    // A small step back (a lagging node): keep the higher sequence, which
    // the network has only moved past since, and count it as read now.
    return start(Math.max(sequence, reading.sequence), at)
  }

  async function read(server?: number): Promise<LedgerReading> {
    const res = await doFetch(deps.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getLatestLedger',
      }),
      signal: AbortSignal.timeout(LEDGER_TIMEOUT_MS),
    })
    const body = (await res.json()) as {
      result?: { sequence?: unknown }
    }
    const sequence = body.result?.sequence
    if (
      typeof sequence !== 'number' ||
      !Number.isInteger(sequence) ||
      sequence <= 0 ||
      sequence > 0xffffffff
    ) {
      throw new Error('The network did not answer with a ledger.')
    }
    return accept(sequence, now(), server)
  }

  return {
    refresh(hint) {
      pending ??= read(hint?.server).finally(() => {
        pending = null
      })
      return pending
    },
    current: () => reading,
  }
}
