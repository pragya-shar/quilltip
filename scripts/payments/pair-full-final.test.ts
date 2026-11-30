// @vitest-environment happy-dom
/**
 * A key at its receipt limit for a writer (`STOPPED_pair_full`), with the
 * real signer, for both kinds of reader. The key still signs for other
 * writers, so the device reads ready after the stop, and every press for
 * this writer meets the same stop: the refusal is final for the page view,
 * with nothing signed (`final: 'mismatch'`), so no Try again loops on it.
 */
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  FakeTabServer,
  PASSPHRASE,
  READER,
  SCOPE,
  TAB,
  WRITER_G,
} from '../tab/helpers'
import {
  createSessionKeyStore,
  type PreparedTabTip,
  type SubmitTipArgs,
} from '@/lib/stellar/v2/tab'
import { createSigner } from '@/lib/payments/live/signer'
import { maxAmountFor } from '@/lib/payments/signBounds'
import type { OutboxEntry } from '@/lib/payments/outbox'
import { onJob } from '@/lib/payments/tip-machine'
import { tipAmount } from '@/lib/payments/money'
import { stopClassOf } from '@/system/money/tipOutcome'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'
import { installWebLocks } from '../browser/webLocks'
installWebLocks()

const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const PRICE = 0.127328
const BOUND = maxAmountFor(100, PRICE)
const ARTICLE = bytesToHex(articleId(WRITER_G, articleRef('article-1')))

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
  vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
  vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
  localStorage.clear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

let n = 0
const entryOf = (): OutboxEntry => ({
  requestId: `req-${++n}`,
  userId: 'reader-user',
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '0',
  priceUsd: PRICE,
  priceToken: TOKEN,
  payTo: WRITER_G,
  createdAt: Date.now(),
  meta: { articleTitle: 'A', writerName: 'W', href: null },
})

for (const keyId of [0, 1]) {
  it(`a full key for this writer is final, and the device still reads ready (key ${keyId})`, async () => {
    const keys = createSessionKeyStore()
    const key = await keys.generate(SCOPE)
    await keys.bindKeyIds(SCOPE, [{ keyId, publicKey: key.info.publicKey }])
    const server = new FakeTabServer(new Map([[keyId, key.info.publicKey]]))
    const signer = createSigner(READER)
    // The server's prepare for a pair that holds 256 receipts already.
    const full = (): PreparedTabTip => ({
      ...server.prepare({
        keyId,
        writer: WRITER_G,
        amount: BOUND,
        articleId: ARTICLE,
      }),
      seq: 257,
      leafHashes: Array.from({ length: 256 }, (_, i) =>
        i.toString(16).padStart(64, '0')
      ),
    })
    const stops: string[] = []
    let signed = 0
    for (let pressed = 0; pressed < 3; pressed++) {
      const out = await signer.send(entryOf(), keyId, {
        prepareTip: async () => full(),
        submitTip: (async (args: SubmitTipArgs) =>
          server.submit(args)) as never,
        saveSubmit: () => {
          signed++
          return true
        },
        noteSignBase: () => true,
        newRequestId: () => `next-${++n}`,
        renameRequest: () => {},
        sleep: async () => {},
      })
      stops.push(out.kind === 'stopped' ? out.reason : out.kind)
    }
    expect(stops).toEqual(['pair_full', 'pair_full', 'pair_full'])
    expect(signed).toBe(0)
    const reading = await signer.deviceState(
      [
        {
          keyId,
          publicKey: key.info.publicKey,
          validUntilLedger: 10_000_000,
          revoked: false,
        },
      ],
      { sequence: 100, closedAt: Date.now() },
      Date.now()
    )
    expect(reading.state).toBe('ready')
    // Not a device stop: the engine does not read the device again for it.
    expect(stopClassOf('STOPPED_pair_full')).toBe('limit')
    expect(
      onJob(
        { phase: 'sending', requestId: 'r-1', amount: tipAmount(100) },
        { status: 'failed', code: 'STOPPED_pair_full' }
      )
    ).toMatchObject({ phase: 'failed', final: 'mismatch' })
  })
}
