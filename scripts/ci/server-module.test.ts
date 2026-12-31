import { spawn } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FIXTURES } from '../fixture-suites'

// A fixture server renders with a bundle that it builds at each start. One
// that wrote it into a temporary folder left the folder behind: thousands of
// starts filled the disk.
const root = path.join(__dirname, '../..')
const helper = path.join(root, 'e2e/fixtures/serverModule.mjs')
let scratch = ''
let temporary = ''
beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'server-module-'))
  temporary = path.join(scratch, 'temporary')
  mkdirSync(temporary)
  writeFileSync(path.join(scratch, 'later.ts'), 'export const later = "later"')
  for (const name of ['one', 'two'])
    writeFileSync(
      path.join(scratch, `${name}.ts`),
      `import './page.css'\nexport const render = async () =>\n  ['${name}', (await import('./later')).later].join(' ')\n`
    )
  writeFileSync(path.join(scratch, 'page.css'), 'p { color: red }')
  writeFileSync(path.join(scratch, 'broken.ts'), "import './not-there'\n")
  writeFileSync(
    path.join(scratch, 'start.mjs'),
    [
      `import { serverModule } from ${JSON.stringify(helper)}`,
      'const { render } = await serverModule({ entrypoints: [process.argv[2]] })',
      'console.log(await render())',
      // Until it is told to end, as a server is.
      'setInterval(() => {}, 1000)',
      '',
    ].join('\n')
  )
})
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

/** Starts one entry with an empty temporary folder of its own to write to. */
function start(entry: string) {
  const child = spawn(
    'bun',
    [path.join(scratch, 'start.mjs'), path.join(scratch, entry)],
    { cwd: scratch, env: { ...process.env, TMPDIR: temporary } }
  )
  const ended = new Promise<number | null>((resolve) =>
    child.on('exit', (code) => resolve(code))
  )
  const said = new Promise<string>((resolve, reject) => {
    let text = ''
    child.on('error', reject)
    child.stdout.on('data', (part) => {
      text += String(part)
      if (text.includes('\n')) resolve(text.trim())
    })
    child.on('exit', () => resolve(text.trim()))
  })
  return { child, said, ended }
}

describe('serverModule', () => {
  it('gives each of two starts at once its own code, also what is loaded later, and writes nothing', async () => {
    const starts = [start('one.ts'), start('two.ts')]
    expect(await Promise.all(starts.map((s) => s.said))).toEqual([
      'one later',
      'two later',
    ])
    expect(readdirSync(temporary)).toEqual([])
    // As a test run ends a server: with no time to clean up.
    for (const s of starts) s.child.kill('SIGKILL')
    await Promise.all(starts.map((s) => s.ended))
    expect(readdirSync(temporary)).toEqual([])
  }, 30_000)

  it('ends a start whose build fails, and writes nothing', async () => {
    const failed = start('broken.ts')
    expect(await failed.ended).toBeGreaterThan(0)
    expect(await failed.said).toBe('')
    expect(readdirSync(temporary)).toEqual([])
  }, 30_000)

  it('is how every fixture server loads what it renders with', () => {
    const servers = new Set(FIXTURES.map((suite) => suite.server))
    expect(servers).toContain('e2e/fixtures/pocket/server.mjs')
    for (const server of servers) {
      const source = readFileSync(path.join(root, server), 'utf8')
      expect(source, server).not.toMatch(/outdir|mkdtemp|tmpdir/)
    }
  })
})
