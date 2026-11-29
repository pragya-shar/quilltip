import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { liveServices } from '@/components/newcomer/live/services'
import type { NewcomerServices } from '@/components/newcomer/services'

/**
 * The first-tip sheet reaches readers only when the build sets
 * NEXT_PUBLIC_FIRST_TIP=passkey (shell/firstTip.ts). Until the live services
 * are joined, that switch must stay off everywhere this repository sets
 * build values.
 */

const root = path.resolve(__dirname, '../..')
const SWITCH_ON = /NEXT_PUBLIC_FIRST_TIP['"]?\s*[:=]\s*['"]?passkey/

/** The live calls that still answer "not joined". */
async function notJoined(services: NewcomerServices): Promise<string[]> {
  const calls: (keyof NewcomerServices)[] = [
    'prepare',
    'createPasskey',
    'openAccount',
    'deviceKey',
    'grantGift',
    'registerGiftKey',
    'giftKey',
  ]
  const missing: string[] = []
  for (const name of calls) {
    try {
      await (services[name] as (...args: never[]) => Promise<unknown>)()
    } catch (error) {
      const cause = (error as { cause?: unknown }).cause
      if (/not joined/.test(String((cause as Error | undefined)?.message)))
        missing.push(name)
    }
  }
  return missing
}

/** Tracked files that set build values, with the switch turned on. */
function filesThatSwitchOn(): string[] {
  const workflows = readdirSync(path.join(root, '.github/workflows')).map(
    (name) => `.github/workflows/${name}`
  )
  return ['.env.example', 'vercel.json', 'next.config.ts', ...workflows].filter(
    (file) => {
      try {
        return SWITCH_ON.test(readFileSync(path.join(root, file), 'utf8'))
      } catch {
        return false
      }
    }
  )
}

/** Why the switch may not be on yet; empty when it may. */
function switchProblems(input: {
  missing: string[]
  env: string | undefined
  files: string[]
}): string[] {
  if (input.missing.length === 0) return []
  const problems: string[] = []
  if (input.env === 'passkey')
    problems.push('NEXT_PUBLIC_FIRST_TIP=passkey in this environment')
  for (const file of input.files) problems.push(`switched on in ${file}`)
  return problems.map(
    (problem) =>
      `${problem}, but the live services do not join: ${input.missing.join(', ')}`
  )
}

describe('the first-tip switch for readers', () => {
  it('stays off while the live services are not joined', async () => {
    const problems = switchProblems({
      missing: await notJoined(liveServices()),
      env: process.env.NEXT_PUBLIC_FIRST_TIP,
      files: filesThatSwitchOn(),
    })
    expect(problems).toEqual([])
  })

  it('fails when the switch is on and a live call is not joined', () => {
    expect(
      switchProblems({ missing: ['prepare'], env: 'passkey', files: [] })
    ).toHaveLength(1)
    expect(
      switchProblems({
        missing: ['grantGift'],
        env: undefined,
        files: ['vercel.json'],
      })
    ).toHaveLength(1)
  })

  it('allows the switch once every live call is joined', () => {
    expect(
      switchProblems({ missing: [], env: 'passkey', files: ['vercel.json'] })
    ).toEqual([])
  })

  it('reads the switch in the forms a config file uses', () => {
    for (const line of [
      'NEXT_PUBLIC_FIRST_TIP=passkey',
      "NEXT_PUBLIC_FIRST_TIP: 'passkey'",
      '"NEXT_PUBLIC_FIRST_TIP": "passkey"',
    ])
      expect(SWITCH_ON.test(line)).toBe(true)
  })
})
