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
      // A joined call waits for the page's React parts here (no backend in
      // a unit test): still waiting is not "not joined".
      await Promise.race([
        (services[name] as (...args: never[]) => Promise<unknown>)(),
        new Promise((resolve) => setTimeout(resolve, 50)),
      ])
    } catch (error) {
      const cause = (error as { cause?: unknown }).cause
      if (/not joined/.test(String((cause as Error | undefined)?.message)))
        missing.push(name)
    }
  }
  return missing
}

/**
 * The one step that may build with the switch on: CI measures the first
 * load as the live site builds, and ships nothing from it.
 */
export const MEASURE_STEP = 'First-load JavaScript, as the live site builds'

/** A workflow's text without its measuring step. */
export function withoutMeasureStep(text: string): string {
  const start = text.indexOf(`- name: ${MEASURE_STEP}\n`)
  if (start < 0) return text
  const indent = text.lastIndexOf('\n', start) + 1
  const pad = text.slice(indent, start)
  const rest = text.slice(start + 1)
  const next = rest.search(new RegExp(`\\n(${pad}- |\\S|  \\S)`))
  return text.slice(0, start) + (next < 0 ? '' : rest.slice(next + 1))
}

/** Tracked files that set build values, with the switch turned on. */
function filesThatSwitchOn(): string[] {
  const workflows = readdirSync(path.join(root, '.github/workflows')).map(
    (name) => `.github/workflows/${name}`
  )
  return ['.env.example', 'vercel.json', 'next.config.ts', ...workflows].filter(
    (file) => {
      try {
        const text = readFileSync(path.join(root, file), 'utf8')
        return SWITCH_ON.test(
          file.startsWith('.github/') ? withoutMeasureStep(text) : text
        )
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

  it('stays off in every tracked config: only a testnet window turns it on, by hand', () => {
    expect(filesThatSwitchOn()).toEqual([])
  })

  it('every live call is joined (none answers "not joined")', async () => {
    expect(await notJoined(liveServices())).toEqual([])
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

  it('measures the first load with both switches the live site builds with', () => {
    const workflow = readFileSync(
      path.join(root, '.github/workflows/ci.yml'),
      'utf8'
    )
    const without = withoutMeasureStep(workflow).split('\n')
    const step = workflow.split('\n').filter((line) => !without.includes(line))
    expect(step.map((line) => line.trim())).toEqual(
      expect.arrayContaining([
        "NEXT_PUBLIC_FIRST_TIP: 'passkey'",
        "NEXT_PUBLIC_WALLET_TIP: 'on'",
      ])
    )
  })

  it('lets only the first-load measuring step build with the switch on', () => {
    const workflow = [
      'jobs:',
      '  budget:',
      '    steps:',
      `      - name: ${MEASURE_STEP}`,
      '        run: bun run build',
      '        env:',
      "          NEXT_PUBLIC_FIRST_TIP: 'passkey'",
      '      - name: Next',
      '        run: true',
      '  deploy:',
      '    steps:',
      '      - name: Build',
      '        env:',
      "          NEXT_PUBLIC_FIRST_TIP: 'passkey'",
      '',
    ].join('\n')
    const kept = withoutMeasureStep(workflow)
    expect(kept).toContain('- name: Next')
    expect(kept).toContain('  deploy:')
    expect(kept).not.toContain(MEASURE_STEP)
    expect(SWITCH_ON.test(kept)).toBe(true)
    expect(
      SWITCH_ON.test(withoutMeasureStep(workflow.split('  deploy:')[0]!))
    ).toBe(false)
  })
})
