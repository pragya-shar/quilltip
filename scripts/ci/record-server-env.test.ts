import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { FIXTURES } from '../fixture-suites'
import { recordServerBuild } from './plan'

// The planner records what a fixture server's build reads with the suite's
// own server environment, so a file that only a switched build reaches
// still runs the suite when it changes.
const scratch = mkdtempSync(path.join(tmpdir(), 'record-server-env-'))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

describe('recordServerBuild', () => {
  it('records the build the suite’s server environment chooses', async () => {
    const dir = mkdtempSync(path.join(scratch, 'server-'))
    writeFileSync(path.join(dir, 'plain.ts'), 'export const plain = 1\n')
    writeFileSync(path.join(dir, 'switched.ts'), 'export const switched = 1\n')
    const server = path.join(dir, 'server.mjs')
    writeFileSync(
      server,
      [
        "const entry = process.env.SWITCHED === '1' ? 'switched.ts' : 'plain.ts'",
        'await Bun.build({ entrypoints: [new URL(entry, import.meta.url).pathname] })',
        "Bun.serve({ port: 0, fetch: () => new Response('') })",
        '',
      ].join('\n')
    )
    const plain = await recordServerBuild(
      { server },
      path.join(dir, 'plain.json'),
      'bun'
    )
    const switched = await recordServerBuild(
      { server, serverEnv: { SWITCHED: '1' } },
      path.join(dir, 'switched.json'),
      'bun'
    )
    const names = (inputs: string[]) =>
      inputs.map((file) => path.basename(file))
    expect(names(plain.inputs)).toEqual(['plain.ts'])
    expect(names(switched.inputs)).toEqual(['switched.ts'])
  })

  it('reaches the first-tip code for the article built with the first-tip path', async () => {
    const suite = FIXTURES.find(
      (fixture) => fixture.name === 'newcomer-article'
    )
    expect(suite?.serverEnv).toBeDefined()
    const recorded = await recordServerBuild(
      suite!,
      path.join(scratch, 'newcomer-article.json'),
      'bun'
    )
    const files = recorded.inputs.map((file) =>
      path.relative(process.cwd(), file)
    )
    expect(files).toContain('components/newcomer/live/services.ts')
  }, 120_000)
})
