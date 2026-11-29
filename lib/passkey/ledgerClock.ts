/**
 * The page's own reading of the network's latest ledger, for a passkey
 * signature's expiry (`lib/balance/passkeySigner.ts`). It asks the build's
 * Stellar RPC (`getLatestLedger`), never Quilltip's backend: a backend that
 * set the clock could keep one approval valid for months.
 *
 * `refresh()` runs before the tap (when the sheet opens, and again while it
 * stays open); `current()` is synchronous, so the system sheet still opens
 * from the tap. A reading is used only while fresh (the signer's limit).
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

  async function read(): Promise<LedgerReading> {
    const res = await doFetch(deps.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getLatestLedger',
      }),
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
    // Never move backwards: an older answer arriving late is ignored.
    if (!reading || sequence >= reading.sequence) {
      reading = { sequence, readAt: now() }
    }
    return reading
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
