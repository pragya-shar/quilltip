// @vitest-environment happy-dom
/**
 * The server's own Tab configuration refusals are final for the page view,
 * whether they answer the prepare (nothing was signed) or a signed submit
 * (a voucher left): with the real signer, send queue, outbox and tip
 * machine, for both kinds of reader. The control's one sentence for a
 * final refusal makes no claim about sending, so `final` is 'mismatch'
 * either way, and the entry leaves the outbox.
 */
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FakeTabServer,
  PASSPHRASE,
  READER,
  SCOPE,
  TAB,
  WRITER_G,
} from '../tab/helpers'
import { createSessionKeyStore, type SubmitTipArgs } from '@/lib/stellar/v2/tab'
import { createSigner } from '@/lib/payments/live/signer'
import { maxAmountFor } from '@/lib/payments/signBounds'
import { createOutbox, type OutboxEntry } from '@/lib/payments/outbox'
import { createSendQueue } from '@/lib/payments/send-queue'
import { onJob, type JobStatus } from '@/lib/payments/tip-machine'
import { tipAmount } from '@/lib/payments/money'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'
import { installWebLocks } from '../browser/webLocks'
installWebLocks()

const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const PRICE = 0.127328
const BOUND = maxAmountFor(100, PRICE)
const ARTICLE = bytesToHex(articleId(WRITER_G, articleRef('article-1')))
const refusal = (code: string) =>
  Object.assign(new Error(code), { data: { code, message: null } })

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

/** One press through the real queue; the server refuses with `code` at
 * the prepare or at the submit. */
async function press(keyId: number, code: string, at: 'prepare' | 'submit') {
  const keys = createSessionKeyStore()
  const key = await keys.generate(SCOPE)
  await keys.bindKeyIds(SCOPE, [{ keyId, publicKey: key.info.publicKey }])
  const server = new FakeTabServer(new Map([[keyId, key.info.publicKey]]))
  const signer = createSigner(READER)
  const outbox = createOutbox()
  const reports: JobStatus[] = []
  const left: SubmitTipArgs[] = []
  const binding = { userId: 'reader-user', readerAddress: READER }
  const queue = createSendQueue(binding, {
    context: () => ({ binding, signer, keyId }),
    outbox,
    convex: {
      prepareTip: (async () => {
        if (at === 'prepare') throw refusal(code)
        return server.prepare({
          keyId,
          writer: WRITER_G,
          amount: BOUND,
          articleId: ARTICLE,
        })
      }) as never,
      submitTip: (async (args: SubmitTipArgs) => {
        left.push(args)
        throw refusal(code)
      }) as never,
    },
    newRequestId: () => `fresh-${++n}`,
    report: (_id, job) => reports.push(job),
    lock: async (_name, fn) => ({ ran: true, value: await fn() }),
    locksSupported: () => true,
  })
  const entry = entryOf()
  outbox.put(entry)
  queue.enqueue(entry)
  await queue.idle()
  const phase = onJob(
    { phase: 'sending', requestId: entry.requestId, amount: tipAmount(100) },
    reports.at(-1)
  )
  return { left, phase, outbox: outbox.list('reader-user') }
}

for (const keyId of [0, 1]) {
  describe(`a final refusal, key ${keyId}`, () => {
    for (const code of ['TAB_ACCEPTOR_MISMATCH', 'TAB_CONTRACT_MISMATCH'])
      it(`${code} answering a signed submit is final, and ends the tip`, async () => {
        const { left, phase, outbox } = await press(keyId, code, 'submit')
        expect(left).toHaveLength(1)
        expect(phase).toMatchObject({
          phase: 'failed',
          code,
          final: 'mismatch',
        })
        expect(outbox).toHaveLength(0)
      })

    it('TAB_CONTRACT_MISMATCH answering the prepare is final, with nothing signed', async () => {
      const { left, phase } = await press(
        keyId,
        'TAB_CONTRACT_MISMATCH',
        'prepare'
      )
      expect(left).toHaveLength(0)
      expect(phase).toMatchObject({
        phase: 'failed',
        code: 'TAB_CONTRACT_MISMATCH',
        final: 'mismatch',
      })
    })
  })
}
