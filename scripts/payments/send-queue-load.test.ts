// @vitest-environment happy-dom
/**
 * Only the page load a tip was pressed on sends it (rule 6 of
 * `lib/payments/send-queue.ts`), with the real signer: the page is put away
 * and comes back, or another page takes the tip over, at each step of a send.
 * From that moment nothing new is asked for, signed, saved or sent, and this
 * page says nothing of an end.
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
import { createSessionKeyStore } from '@/lib/stellar/v2/tab'
import type { SubmitTipArgs } from '@/lib/stellar/v2/tab'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'
import { createSigner } from '@/lib/payments/live/signer'
import { maxAmountFor } from '@/lib/payments/signBounds'
import {
  createOutbox,
  pressedOn,
  type OutboxEntry,
} from '@/lib/payments/outbox'
import { createPageLoad } from '@/lib/payments/pageLoad'
import { createSendQueue } from '@/lib/payments/send-queue'
import type { JobStatus } from '@/lib/payments/tip-machine'

const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const PRICE = 0.127328
const AMOUNT = maxAmountFor(100, PRICE)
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

type Step =
  | 'before its turn'
  | 'the prepare is on its way'
  | 'about to note what it signs on'
  | 'noted what it signs on'
  | 'about to save the voucher'
  | 'saved the voucher'
  | 'the voucher is on its way'
type Way = 'put away' | 'put away and back' | 'taken over' | 'ended elsewhere'

async function send(at: Step | null, way: Way) {
  const keys = createSessionKeyStore()
  const key = await keys.generate(SCOPE)
  await keys.bindKeyIds(SCOPE, [{ keyId: 0, publicKey: key.info.publicKey }])
  const server = new FakeTabServer(new Map([[0, key.info.publicKey]]))
  const load = createPageLoad(() => null)
  const stored = createOutbox()
  const press: OutboxEntry = {
    requestId: 'press',
    userId: 'reader-user',
    articleId: 'article-1',
    passage: null,
    amountCents: 100,
    estimate: '0',
    priceUsd: PRICE,
    priceToken: TOKEN,
    payTo: WRITER_G,
    createdAt: Date.now(),
    load: load.mark(),
    meta: { articleTitle: 'A', writerName: 'W', href: null },
  }
  stored.put(press, true)
  let interrupted = false
  const now = (step: Step) => {
    if (step !== at || interrupted) return
    interrupted = true
    if (way === 'taken over') createOutbox().takeOver('press')
    else if (way === 'ended elsewhere') createOutbox().remove('press')
    else load.renew(true)
    if (way === 'put away and back') load.renew()
  }
  const calls = { prepare: 0, submit: 0 }
  const reports: JobStatus[] = []
  const binding = { userId: 'reader-user', readerAddress: READER }
  const queue = createSendQueue(binding, {
    context: () => ({ binding, signer: createSigner(READER), keyId: 0 }),
    // The page's own storage, seen at each write.
    outbox: {
      ...stored,
      update(id, patch) {
        if (patch.signBase) now('about to note what it signs on')
        if (patch.submit) now('about to save the voucher')
        const kept = stored.update(id, patch)
        if (patch.signBase) now('noted what it signs on')
        if (patch.submit) now('saved the voucher')
        return kept
      },
    },
    convex: {
      prepareTip: (async () => {
        calls.prepare += 1
        const made = server.prepare({
          keyId: 0,
          writer: WRITER_G,
          amount: AMOUNT,
          articleId: ARTICLE,
        })
        now('the prepare is on its way')
        return made
      }) as never,
      submitTip: (async (args: SubmitTipArgs) => {
        calls.submit += 1
        now('the voucher is on its way')
        return server.submit(args)
      }) as never,
    },
    mine: (entry) => pressedOn(entry, load.mark()),
    newRequestId: () => 'another id',
    report: (_id, job) => reports.push(job),
    lock: async (_name, fn) => {
      now('before its turn')
      return { ran: true, value: await fn() }
    },
    locksSupported: () => true,
  })
  queue.enqueue(press)
  await queue.idle()
  const after = createOutbox().list('reader-user')[0]
  // The page runs on, and looks again for tips to send.
  const again = at && after ? queue.enqueue(after) : false
  await queue.idle()
  return {
    prepared: calls.prepare,
    submitted: calls.submit,
    accepted: server.accepted.size,
    signed: !!after?.submit,
    noted: !!after?.signBase,
    said: reports.at(-1)?.status ?? null,
    refused: reports.some(({ status }) => status === 'failed'),
    interrupted,
    again,
  }
}

it('is sent when nothing comes between', async () => {
  expect(await send(null, 'put away')).toMatchObject({
    prepared: 1,
    submitted: 1,
    accepted: 1,
    said: 'sent',
  })
})

const ALL: Way[] = ['put away', 'put away and back', 'taken over']
for (const way of ALL)
  describe(`the page is ${way}`, () => {
    it.each<[Step, { prepared: number; signed: boolean; noted: boolean }]>([
      ['before its turn', { prepared: 0, signed: false, noted: false }],
      [
        'the prepare is on its way',
        { prepared: 1, signed: false, noted: false },
      ],
      [
        'about to note what it signs on',
        { prepared: 1, signed: false, noted: true },
      ],
      ['noted what it signs on', { prepared: 1, signed: false, noted: true }],
      ['about to save the voucher', { prepared: 1, signed: true, noted: true }],
      ['saved the voucher', { prepared: 1, signed: true, noted: true }],
    ])('%s: nothing leaves it, and it calls no end', async (step, expected) => {
      const got = await send(step, way)
      expect(got).toMatchObject({
        interrupted: true,
        submitted: 0,
        accepted: 0,
        refused: false,
        // Looking again, the page does not take it up.
        again: false,
        ...expected,
      })
      expect([null, 'sending', 'checking']).toContain(got.said)
      // The page that has it now knows how it ends: this one says so.
      if (way === 'taken over' && expected.prepared)
        expect(got.said).toBe('checking')
    })

    it('the voucher is on its way: accepted once, and said', async () => {
      expect(await send('the voucher is on its way', way)).toMatchObject({
        submitted: 1,
        accepted: 1,
        refused: false,
        said: 'sent',
      })
    })
  })

describe('another page ended the tip', () => {
  it.each<Step>([
    'before its turn',
    'the prepare is on its way',
    'noted what it signs on',
    'saved the voucher',
  ])('%s: nothing leaves this one', async (step) => {
    expect(await send(step, 'ended elsewhere')).toMatchObject({
      interrupted: true,
      submitted: 0,
      accepted: 0,
    })
  })
})
