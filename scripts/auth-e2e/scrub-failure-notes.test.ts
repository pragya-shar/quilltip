import { afterEach, expect, test, vi } from 'vitest'
import { spawn, spawnSync } from 'child_process'
import { randomBytes } from 'crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join, relative } from 'path'
import {
  copyCleanNotes,
  copyCleanTraces,
  type SuiteSecrets,
} from './scrub-failure-notes'

// Each test runs the CI step in its own Bun process: at most 0.15 s at load
// 19 (2026-11-28). The ceiling is for a busy machine; a hung step stops at
// the step's own 10 s limit.
vi.setConfig({ testTimeout: 15_000 })

/**
 * CI uploads the sign-in suite's failure notes only from the folder this
 * step fills (scrub-failure-notes.ts), and only when the step succeeds. These
 * tests read "the upload" as CI does: the error-context.md files in the clean
 * folder after an exit code 0, and nothing otherwise.
 */

const SCRIPT = join(__dirname, 'scrub-failure-notes.ts')

/** Secrets shaped as run.ts makes them. */
function suiteSecrets(): SuiteSecrets {
  const body = randomBytes(96).toString('base64')
  return {
    password: `Aa1${randomBytes(12).toString('hex')}`,
    privateKey: `-----BEGIN PRIVATE KEY----- ${body} -----END PRIVATE KEY-----`,
  }
}

/** The key as pem() in e2e/auth-return.spec.ts rebuilds it: 64-character lines. */
function multiLinePem(key: string) {
  const body = key
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '')
  return `-----BEGIN PRIVATE KEY-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`
}

const JWT =
  'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZWFkZXIiLCJleHAiOjF9.c2lnbmF0dXJlLWJ5dGVz'

const cleanups: (() => void)[] = []
afterEach(() => {
  // The last first: a note's own rights come back before its folder goes.
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

/** A Playwright output folder with one note, the clean folder, the secrets file. */
function setup(note: string, secrets = suiteSecrets()) {
  const root = mkdtempSync(join(tmpdir(), 'auth-e2e-notes-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const output = join(root, 'output')
  const testDir = join(output, 'auth-return-signs-in-iphone-webkit')
  mkdirSync(testDir, { recursive: true })
  writeFileSync(join(testDir, 'error-context.md'), note)
  writeFileSync(join(testDir, 'trace.zip'), secrets.password)
  const secretsFile = join(root, 'secrets.json')
  writeFileSync(secretsFile, JSON.stringify(secrets))
  return {
    root,
    output,
    testDir,
    clean: join(root, 'clean'),
    secretsFile,
    secrets,
  }
}

/** Every file under `dir`, as relative paths. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return []
  return (readdirSync(dir, { recursive: true, encoding: 'utf8' }) as string[])
    .filter((file) => !file.endsWith('/') && readFileSyncSafe(join(dir, file)))
    .sort()
}
function readFileSyncSafe(path: string) {
  try {
    readFileSync(path)
    return true
  } catch {
    return false
  }
}

/** Runs the CI step and returns what CI would upload, with its output. */
function step(output: string, clean: string, secretsFile: string) {
  const run = spawnSync('bun', [SCRIPT, output, clean, secretsFile], {
    encoding: 'utf8',
    // spawnSync blocks the test's own timeout, so a hung step ends here.
    timeout: 10_000,
  })
  if (run.error) throw run.error
  const uploaded =
    run.status === 0
      ? filesUnder(clean)
          .filter((file) => file.endsWith('error-context.md'))
          .map((file) => readFileSync(join(clean, file), 'utf8'))
      : []
  return { status: run.status, log: run.stdout + run.stderr, uploaded }
}

function expectNoSecret(text: string, secrets: SuiteSecrets) {
  expect(text).not.toContain(secrets.password)
  expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./)
  expect(text).not.toContain('PRIVATE KEY')
  const body = secrets.privateKey.split(' ')[3]!
  for (const line of body.match(/.{1,64}/g)!) expect(text).not.toContain(line)
}

test('no copy of the password survives, alone or with a character around it', () => {
  const secrets = suiteSecrets()
  const { password } = secrets
  const { output, clean } = setup('', secrets)
  writeFileSync(
    join(output, 'auth-return-signs-in-iphone-webkit', 'error-context.md'),
    [
      '- textbox "Email": reader-1@example.test',
      `- textbox "Password": ${password}`,
      `- textbox "Password": ${password}x`,
      `- textbox "Password": x${password}`,
      `Error: expected "${password}1" to equal ""`,
    ].join('\n')
  )
  expect(copyCleanNotes(output, clean, secrets)).toEqual({
    copied: 1,
    withheld: 0,
  })
  const copy = readFileSync(
    join(clean, 'auth-return-signs-in-iphone-webkit', 'error-context.md'),
    'utf8'
  )
  expectNoSecret(copy, secrets)
  expect(copy).toContain('reader-1@example.test')
})

test('no token or signing key survives, one-line or as the spec rebuilds it', () => {
  const secrets = suiteSecrets()
  const { output, clean } = setup(
    [
      `Error: expect(received).not.toBe(expected)\nExpected: not "${JWT}"`,
      `Received: "${JWT.replace('c2ln', 'ZGlm')}"`,
      secrets.privateKey,
      multiLinePem(secrets.privateKey),
      `key body ${secrets.privateKey.split(' ')[3]}`,
    ].join('\n'),
    secrets
  )
  copyCleanNotes(output, clean, secrets)
  const copy = readFileSync(
    join(clean, 'auth-return-signs-in-iphone-webkit', 'error-context.md'),
    'utf8'
  )
  expectNoSecret(copy, secrets)
})

test('only notes are copied; the raw notes and other files stay where they are', () => {
  const { output, clean, secrets } = setup('- textbox "Email": x@example.test')
  copyCleanNotes(output, clean, secrets)
  expect(filesUnder(clean)).toEqual([
    'auth-return-signs-in-iphone-webkit/error-context.md',
  ])
  expect(filesUnder(output)).toEqual([
    'auth-return-signs-in-iphone-webkit/error-context.md',
    'auth-return-signs-in-iphone-webkit/trace.zip',
  ])
})

test('without the secrets, no note is copied', () => {
  const { output, clean, root, secrets } = setup(
    `- textbox "Password": ${suiteSecrets().password}`
  )
  const run = step(output, clean, join(root, 'missing.json'))
  expect(run.status).toBe(0)
  expect(run.log).toContain('0 copied clean, 1 withheld')
  expect(run.uploaded).toEqual([])
  expectNoSecret(run.log, secrets)
})

test('the CI step prints no secret and removes the secrets file', () => {
  const secrets = suiteSecrets()
  const { output, clean, secretsFile } = setup(
    `- textbox "Password": ${secrets.password}x`,
    secrets
  )
  const run = step(output, clean, secretsFile)
  expect(run.status).toBe(0)
  expect(run.log).toContain('1 copied clean, 0 withheld')
  expectNoSecret(run.log, secrets)
  expect(existsSync(secretsFile)).toBe(false)
  expect(run.uploaded).toHaveLength(1)
  expectNoSecret(run.uploaded[0]!, secrets)
})

test('a symbolic link loop or a linked note is not followed', () => {
  const secrets = suiteSecrets()
  const { output, clean, secretsFile, testDir, root } = setup(
    `- textbox "Password": ${secrets.password}`,
    secrets
  )
  symlinkSync(output, join(testDir, 'loop'))
  const outside = join(root, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'error-context.md'), secrets.password)
  symlinkSync(
    join(outside, 'error-context.md'),
    join(output, 'error-context.md')
  )
  const run = step(output, clean, secretsFile)
  expect(run.status).toBe(0)
  expect(run.uploaded).toHaveLength(1)
  for (const note of run.uploaded) expectNoSecret(note, secrets)
})

test('a folder named error-context.md is a folder, not a note', () => {
  const secrets = suiteSecrets()
  const { output, clean, secretsFile } = setup(
    `- textbox "Password": ${secrets.password}`,
    secrets
  )
  const odd = join(output, 'error-context.md')
  mkdirSync(odd)
  writeFileSync(join(odd, 'error-context.md'), `${secrets.password}x`)
  const run = step(output, clean, secretsFile)
  expect(run.status).toBe(0)
  expect(run.uploaded).toHaveLength(2)
  for (const note of run.uploaded) expectNoSecret(note, secrets)
})

test('a note it cannot read stops the step, and nothing is uploaded', () => {
  const secrets = suiteSecrets()
  const { output, clean, secretsFile, testDir } = setup(
    `- textbox "Password": ${secrets.password}`,
    secrets
  )
  const note = join(testDir, 'error-context.md')
  chmodSync(note, 0o000)
  cleanups.push(() => chmodSync(note, 0o644))
  const run = step(output, clean, secretsFile)
  expect(run.status).not.toBe(0)
  expect(run.log).toContain('EACCES')
  expect(run.uploaded).toEqual([])
  expectNoSecret(run.log, secrets)
})

test('a note written after the step is not uploaded', () => {
  const secrets = suiteSecrets()
  const { output, clean, secretsFile } = setup('- heading "Sign in"', secrets)
  const run = step(output, clean, secretsFile)
  expect(run.status).toBe(0)
  // The suite outlived the runner and writes one more note.
  const late = join(output, 'auth-return-late-pixel-chromium')
  mkdirSync(late)
  writeFileSync(join(late, 'error-context.md'), secrets.password)
  const uploaded = filesUnder(clean).map((file) =>
    readFileSync(join(clean, file), 'utf8')
  )
  expect(uploaded).toHaveLength(1)
  for (const note of uploaded) expectNoSecret(note, secrets)
})

test('a wrong output path uploads nothing', () => {
  const secrets = suiteSecrets()
  const { output, clean, secretsFile, root } = setup(
    `- textbox "Password": ${secrets.password}`,
    secrets
  )
  const run = step(join(root, 'test-results'), clean, secretsFile)
  expect(run.status).toBe(0)
  expect(run.uploaded).toEqual([])
  // The real notes are not in the clean folder either.
  expect(filesUnder(clean)).toEqual([])
  expect(relative(root, output)).toBe('output')
})

test('a clean folder that is not empty stops the step', () => {
  const { output, clean, secretsFile, secrets } = setup('- heading "Sign in"')
  mkdirSync(clean)
  writeFileSync(join(clean, 'error-context.md'), secrets.password)
  const run = step(output, clean, secretsFile)
  expect(run.status).not.toBe(0)
  expect(run.uploaded).toEqual([])
})

test('a killed step uploads nothing', async () => {
  const secrets = suiteSecrets()
  const { output, clean, secretsFile } = setup(
    `- textbox "Password": ${secrets.password}`,
    secrets
  )
  const child = spawn('bun', [SCRIPT, output, clean, secretsFile])
  child.kill('SIGKILL')
  const status = await new Promise((resolve) =>
    child.once('exit', (code) => resolve(code))
  )
  // CI uploads only after the step succeeded.
  expect(status).not.toBe(0)
  for (const file of filesUnder(clean))
    expectNoSecret(readFileSync(join(clean, file), 'utf8'), secrets)
})

test('a sheet failure written beside a note is kept in its copy, scrubbed', () => {
  const { output, clean, testDir, secrets } = setup('- dialog "Publish"')
  writeFileSync(
    join(testDir, 'sheet-failures.md'),
    `# Sheet failures\n\n- On screen: data-error="threw:Error"\n- Console: A sheet did not load (threw:Error, write-publish). ${JWT} ${secrets.password}\n`
  )
  expect(copyCleanNotes(output, clean, secrets)).toEqual({
    copied: 1,
    withheld: 0,
  })
  expect(filesUnder(clean)).toEqual([
    'auth-return-signs-in-iphone-webkit/error-context.md',
  ])
  const copy = readFileSync(
    join(clean, 'auth-return-signs-in-iphone-webkit/error-context.md'),
    'utf8'
  )
  expect(copy).toContain('- dialog "Publish"')
  expect(copy).toContain('data-error="threw:Error"')
  expect(copy).toContain('A sheet did not load (threw:Error, write-publish).')
  expectNoSecret(copy, secrets)
})

test('a linked sheet-failures.md is not followed', () => {
  const { root, output, clean, testDir, secrets } = setup('- dialog "Publish"')
  const elsewhere = join(root, 'elsewhere.md')
  writeFileSync(elsewhere, 'outside the output folder')
  symlinkSync(elsewhere, join(testDir, 'sheet-failures.md'))
  copyCleanNotes(output, clean, secrets)
  const copy = readFileSync(
    join(clean, 'auth-return-signs-in-iphone-webkit/error-context.md'),
    'utf8'
  )
  expect(copy).not.toContain('outside the output folder')
})

/** A zip of `entries` at `path`, made with the same zip the step uses;
 * `links` are stored as symbolic links. */
function zipOf(
  path: string,
  entries: Record<string, string | Buffer>,
  links: Record<string, string> = {}
) {
  const dir = mkdtempSync(join(tmpdir(), 'auth-e2e-zip-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(entries)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), content)
  }
  for (const [name, to] of Object.entries(links)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    symlinkSync(to, join(dir, name))
  }
  rmSync(path, { force: true })
  const made = spawnSync('zip', ['-q', '-r', '-y', path, '.'], { cwd: dir })
  if (made.status !== 0) throw new Error('zip failed')
}

/** The entries of a zip, by name. */
function entriesOf(path: string): Record<string, Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'auth-e2e-unzip-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  spawnSync('unzip', ['-qq', path, '-d', dir])
  const entries: Record<string, Buffer> = {}
  for (const file of filesUnder(dir))
    entries[file] = readFileSync(join(dir, file))
  return entries
}

/** Bytes that are not text, as a screenshot's are. */
const PICTURE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xc3, 0x28])

test("a failed test's trace is copied beside its note's copy, scrubbed", () => {
  const { output, clean, testDir, secretsFile, secrets } =
    setup('- dialog "Publish"')
  zipOf(join(testDir, 'trace.zip'), {
    'trace.trace': `{"type":"action","params":{"value":"${secrets.password}"}}\n{"token":"${JWT}"}\n`,
    'trace.network': `{"request":{"postData":"${secrets.privateKey}"}}\n`,
    'resources/page.jpeg': PICTURE,
  })
  const run = step(output, clean, secretsFile)
  expect(run.status).toBe(0)
  expect(run.log).toContain('Traces: 1 copied clean, 0 withheld.')
  expect(filesUnder(clean)).toEqual([
    'auth-return-signs-in-iphone-webkit/error-context.md',
    'auth-return-signs-in-iphone-webkit/trace.zip',
  ])
  const entries = entriesOf(
    join(clean, 'auth-return-signs-in-iphone-webkit/trace.zip')
  )
  expect(Object.keys(entries).sort()).toEqual([
    'resources/page.jpeg',
    'trace.network',
    'trace.trace',
  ])
  expect(entries['trace.trace']!.toString()).toContain('"type":"action"')
  expect(entries['resources/page.jpeg']!.equals(PICTURE)).toBe(true)
  for (const bytes of Object.values(entries))
    expectNoSecret(bytes.toString('latin1'), secrets)
})

test('a trace with a secret it cannot remove is withheld; its note is still uploaded', () => {
  const { output, clean, testDir, secretsFile, secrets } =
    setup('- dialog "Publish"')
  zipOf(join(testDir, 'trace.zip'), {
    'trace.trace': '{"type":"action"}\n',
    'resources/body.bin': Buffer.concat([
      PICTURE,
      Buffer.from(secrets.password),
    ]),
  })
  const run = step(output, clean, secretsFile)
  expect(run.status).toBe(0)
  expect(run.log).toContain('Traces: 0 copied clean, 1 withheld.')
  expect(run.uploaded).toHaveLength(1)
  expect(filesUnder(clean)).toEqual([
    'auth-return-signs-in-iphone-webkit/error-context.md',
  ])
})

test('a trace holding a link, or one that is not a zip, is withheld', () => {
  const { root, output, clean, testDir, secrets } = setup('- dialog "Publish"')
  zipOf(
    join(testDir, 'trace.zip'),
    { 'trace.trace': '{"type":"action"}\n' },
    { 'resources/outside': join(root, 'secrets.json') }
  )
  const other = join(output, 'other-test-iphone-webkit')
  mkdirSync(other)
  writeFileSync(join(other, 'error-context.md'), '- dialog "Publish"')
  writeFileSync(join(other, 'trace.zip'), 'not a zip')
  copyCleanNotes(output, clean, secrets)
  expect(copyCleanTraces(output, clean, secrets)).toEqual({
    copied: 0,
    withheld: 2,
  })
  expect(filesUnder(clean).filter((file) => file.endsWith('.zip'))).toEqual([])
})

test("a withheld note's trace is not copied", () => {
  const { output, clean, testDir, secrets } = setup('- dialog "Publish"')
  zipOf(join(testDir, 'trace.zip'), { 'trace.trace': '{"type":"action"}\n' })
  expect(copyCleanNotes(output, clean, null).copied).toBe(0)
  expect(copyCleanTraces(output, clean, secrets)).toEqual({
    copied: 0,
    withheld: 0,
  })
})

/** The CI step with the backend's log as its fourth argument. */
function stepWithLog(
  output: string,
  clean: string,
  secretsFile: string,
  log: string
) {
  const run = spawnSync('bun', [SCRIPT, output, clean, secretsFile, log], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (run.error) throw run.error
  const copy = join(clean, 'backend.log')
  return {
    status: run.status,
    log: run.stdout + run.stderr,
    uploaded:
      run.status === 0 && existsSync(copy) ? readFileSync(copy, 'utf8') : null,
  }
}

test("the backend's log is copied as backend.log, scrubbed", () => {
  const secrets = suiteSecrets()
  const { root, output, clean, secretsFile } = setup('- note', secrets)
  const log = join(root, 'backend.log')
  writeFileSync(
    log,
    [
      '[CONVEX A(auth:signIn)] Uncaught Error: Function execution timed out (maximum duration: 1s)',
      `[CONVEX M(auth:store)] password ${secrets.password}, token ${JWT}`,
      multiLinePem(secrets.privateKey),
    ].join('\n')
  )
  const run = stepWithLog(output, clean, secretsFile, log)
  expect(run.status).toBe(0)
  expect(run.log).toContain('Backend log: copied.')
  expect(run.uploaded).toContain('Function execution timed out')
  expectNoSecret(run.uploaded!, secrets)
  expectNoSecret(run.log, secrets)
  // The raw log stays where it was.
  expect(readFileSync(log, 'utf8')).toContain(secrets.password)
})

test('a missing or linked backend log copies nothing and does not stop the step', () => {
  const secrets = suiteSecrets()
  const { root, output, clean, secretsFile } = setup('- note', secrets)
  const missing = stepWithLog(
    output,
    clean,
    secretsFile,
    join(root, 'none.log')
  )
  expect(missing.status).toBe(0)
  expect(missing.log).toContain('Backend log: none.')
  expect(missing.uploaded).toBeNull()

  const again = setup('- note', secrets)
  const real = join(again.root, 'real.log')
  writeFileSync(real, 'a line')
  const linked = join(again.root, 'linked.log')
  symlinkSync(real, linked)
  const run = stepWithLog(again.output, again.clean, again.secretsFile, linked)
  expect(run.status).toBe(0)
  expect(run.log).toContain('Backend log: none.')
  expect(run.uploaded).toBeNull()
})

test('without the secrets, the backend log is withheld', () => {
  const { root, output, clean } = setup('- note')
  const log = join(root, 'backend.log')
  writeFileSync(log, 'a line')
  const run = stepWithLog(output, clean, join(root, 'no-secrets.json'), log)
  expect(run.status).toBe(0)
  expect(run.log).toContain('Backend log: withheld.')
  expect(run.uploaded).toBeNull()
})
