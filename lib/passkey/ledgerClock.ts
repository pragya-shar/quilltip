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
 * elapsed time allows (one per `MIN_LEDGER_MS`, plus `LEDGER_MARGIN`). A
 * large backward jump (a reset network, another node) starts the clock over
 * instead of pinning it; a small one keeps the previous, higher sequence.
 */

export type LedgerReading = {
  /** The latest ledger sequence the network answered. */
  sequence: number
  /** When it answered, ms since the epoch, by this page's clock. */
  readAt: number
}

export type LedgerClock = {
  refresh(): Promise<LedgerReading>
  current(): LedgerReading | null
}

/** Ledgers close about every 5 s; a faster pace than this is refused. */
export const MIN_LEDGER_MS = 4_000
/** Ledgers a reading may run ahead of the elapsed time, for jitter. */
export const LEDGER_MARGIN = 10
/** A drop larger than this starts the clock over. */
export const LEDGER_RESET_DROP = 1_000
/** A request with no answer by then fails; the next refresh asks again. */
export const LEDGER_TIMEOUT_MS = 5_000

export function createLedgerClock(deps: {
  /** The build's Stellar RPC URL, never a server answer. */
  rpcUrl: string
  fetch?: typeof fetch
  now?: () => number
}): LedgerClock {
  const now = deps.now ?? Date.now
  const doFetch = deps.fetch ?? fetch
  let reading: LedgerReading | null = null
  let pending: Promise<LedgerReading> | null = null

  function accept(sequence: number, at: number): LedgerReading {
    if (reading) {
      const allowed =
        reading.sequence +
        Math.ceil(Math.max(0, at - reading.readAt) / MIN_LEDGER_MS) +
        LEDGER_MARGIN
      if (sequence > allowed) {
        throw new Error('The network answered a ledger too far ahead.')
      }
      if (sequence < reading.sequence - LEDGER_RESET_DROP) {
        reading = { sequence, readAt: at }
        return reading
      }
      // A small step back (a lagging node): keep the higher sequence, which
      // the network has only moved past since, and count it as read now.
      if (sequence < reading.sequence) {
        reading = { sequence: reading.sequence, readAt: at }
        return reading
      }
    }
    reading = { sequence, readAt: at }
    return reading
  }

  async function read(): Promise<LedgerReading> {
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
    return accept(sequence, now())
  }

  return {
    refresh() {
      pending ??= read().finally(() => {
        pending = null
      })
      return pending
    },
    current: () => reading,
  }
}
