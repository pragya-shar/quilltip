/**
 * Daily check of the public production site and the testnet contracts.
 *
 *   bun --no-env-file scripts/production-check/run.ts
 *
 * Reads public data only: `GET /api/health`, the head of `main` from the
 * checkout's `origin/main`, `GET /api/practice/first`, the practice offer, and ledger
 * entries from the public Stellar testnet RPC. It needs no key and changes
 * nothing. Exits 1 on a problem.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { rpc, xdr } from '@stellar/stellar-sdk'

import {
  codeEntry,
  instanceEntry,
  instanceWasmHash,
} from '../contracts/ops-v2/ledger'
import {
  LOOK_AGAIN_MS,
  confirmLook,
  gateAgrees,
  healthProblems,
  parseMainHead,
  readHealth,
} from './health'
import { OFFER_QUERY_URL, OFFER_REQUEST, offerResult } from './offer'
import { parsePasskeyRecord, passkeyTtls } from './passkey'
import {
  CONTRACT_NAMES,
  CONTRACT_RECORD,
  daysLeft,
  parseContractIds,
  ttlProblem,
  type EntryTtl,
} from './ttl'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HEALTH_URL = 'https://www.quilltip.me/api/health'
const RPC_URL = 'https://soroban-testnet.stellar.org'
const TIMEOUT_MS = 20_000
const ATTEMPTS = 3

const pause = (attempt: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, attempt * 5_000))

/** Public endpoints fail now and then; a daily alarm must not. */
async function retry<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read()
    } catch (error) {
      if (attempt === ATTEMPTS) throw error
      await pause(attempt)
    }
  }
}

async function checkHealth(): Promise<string[]> {
  const head = parseMainHead(
    execFileSync('git', ['log', '-1', '--format=%H %cI', 'origin/main'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
  )
  const ask = async () => {
    const response = await fetch(HEALTH_URL, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body: unknown = await response.json().catch(() => null)
    return { status: response.status, body }
  }
  const answer = await confirmLook(
    () => readHealth(ask, pause, ATTEMPTS),
    () => new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS))
  )
  const problems = healthProblems(answer.status, answer.body, head, new Date())
  if (problems.length === 0)
    console.log(`ok   health: production on testnet, main is ${head.commit}`)
  // The previous build can still serve during promotion. Only check the
  // new route once this build is live. Never log a response body.
  if ((answer.body as { commit?: unknown } | null)?.commit === head.commit) {
    const agrees = await retry(async () => {
      const response = await fetch(new URL('/api/practice/first', HEALTH_URL), {
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!gateAgrees(response.status, await response.json().catch(() => null)))
        throw new Error('practice gate agrees: no')
      return true
    }).catch(() => false)
    if (agrees) console.log('ok   practice gate agrees: yes')
    else problems.push('practice gate agrees: no')
  }
  return problems
}

async function checkOffer(): Promise<string[]> {
  const body = await retry(async () => {
    const response = await fetch(OFFER_QUERY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(OFFER_REQUEST),
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return (await response.json()) as unknown
  })
  const result = offerResult(body)
  if ('ok' in result) {
    console.log(`ok   ${result.ok}`)
    return []
  }
  return [result.problem]
}

const server = new rpc.Server(RPC_URL, { timeout: TIMEOUT_MS })
const readRecord = () => readFileSync(path.join(ROOT, CONTRACT_RECORD), 'utf8')

/** The problem with an entry, or none and a line in the log. */
function report(ttl: EntryTtl): string[] {
  const problem = ttlProblem(ttl)
  if (problem) return [problem]
  console.log(
    `ok   ${ttl.label}: ${daysLeft(ttl.liveUntilLedger!, ttl.latestLedger).toFixed(1)} days left`
  )
  return []
}

async function checkTtls(): Promise<string[]> {
  const ids = parseContractIds(readRecord())
  const problems: string[] = []

  const read = async (label: string, ledgerKey: string) => {
    const answer = await retry(() =>
      server.getLedgerEntries(xdr.LedgerKey.fromXDR(ledgerKey, 'base64'))
    )
    const found = answer.entries[0]
    problems.push(
      ...report({
        label,
        liveUntilLedger: found?.liveUntilLedgerSeq,
        latestLedger: answer.latestLedger,
      })
    )
    return found
  }

  for (const name of CONTRACT_NAMES) {
    const instance = await read(
      `${name} instance ${ids[name]}`,
      instanceEntry(name, ids[name]).ledgerKey
    )
    if (!instance) continue
    // The instance names the code it runs now; the record can be older.
    const hash = instanceWasmHash(instance.val.toXDR('base64'))
    await read(`${name} code ${hash}`, codeEntry(name, hash).ledgerKey)
  }
  return problems
}

/** The code that every passkey account needs: one request. */
async function checkPasskeyTtls(): Promise<string[]> {
  const record = parsePasskeyRecord(readRecord())
  const ttls = await passkeyTtls(record, async (ledgerKeys) => {
    const keys = ledgerKeys.map((k) => xdr.LedgerKey.fromXDR(k, 'base64'))
    const answer = await retry(() => server.getLedgerEntries(...keys))
    return {
      latestLedger: answer.latestLedger,
      entries: answer.entries.map((e) => ({
        key: e.key.toXDR('base64'),
        xdr: e.val.toXDR('base64'),
        liveUntilLedger: e.liveUntilLedgerSeq,
      })),
    }
  })
  return ttls.flatMap(report)
}

/** A check that cannot finish is a problem, and must not hide the other. */
async function settle(name: string, check: () => Promise<string[]>) {
  try {
    return await check()
  } catch (error) {
    return [
      `${name} check did not finish: ${error instanceof Error ? error.message : String(error)}`,
    ]
  }
}

const problems = [
  ...(await settle('health', checkHealth)),
  ...(await settle('practice offer', checkOffer)),
  ...(await settle('contract', checkTtls)),
  ...(await settle('passkey code', checkPasskeyTtls)),
]
for (const problem of problems) console.error(`FAIL ${problem}`)
if (problems.length > 0) process.exitCode = 1
