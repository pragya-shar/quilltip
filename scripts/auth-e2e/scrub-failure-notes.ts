/**
 * Copies the sign-in suite's failure notes (each failed test's
 * error-context.md) and their traces to a separate folder for upload, once
 * it finds in them none of the run's password, its signing key and
 * JWT-shaped values:
 *
 *   bun scripts/auth-e2e/scrub-failure-notes.ts <output dir> <clean dir> <secrets file> [<backend log>]
 *
 * A note holds the page snapshot, which lists the value of every input, a
 * password input too, and the error messages, which can quote a stored token.
 * The secrets are this run's own: run.ts writes the password and the signing
 * key to AUTH_E2E_SECRETS_FILE before the suite starts. Both are random per
 * run and exist only on the run's local anonymous backend.
 *
 * What it does not look for: other credentials of this run, such as a
 * refresh token (`<id>|<session>`), a passkey's key, an encoded or
 * compressed form of a secret, or pixels. Those are harmless only because
 * the two jobs that upload read no repository secret and use a backend that
 * exists only inside the job; scripts/ci/auth-jobs.test.ts fails if that
 * changes (docs/workflow-security.md).
 *
 * Nothing is cleaned in place. CI uploads only <clean dir>, and only when this
 * step succeeds, so a note this step did not prove clean never reaches the
 * upload: a note written after it, a note in another folder, or a note left
 * when this step fails.
 * - The output folder is walked without following links; only regular files
 *   named error-context.md are notes.
 * - A note's sheet-failures.md (e2e/auth/test.ts), when one is beside it,
 *   is added to its copy, under the same removals and checks.
 * - Removed from each note: the password (also inside a longer string, as
 *   the wrong-password test types it), the signing key, any private key
 *   block and any string shaped like a JWT. The copy is written only when
 *   its own bytes hold none of them, and read back and checked again.
 * - Without a readable secrets file, no note is copied.
 * - Any error stops the step with a non-zero exit. The clean folder must be
 *   new or empty. The secrets file is deleted after it is read. Only counts
 *   are printed.
 *
 * Then each copied note's trace (Playwright's trace.zip beside it: the
 * actions, the network, the page snapshots, screenshots) gets the same
 * removals, entry by entry, inside a private temporary folder:
 * - Every text entry gets the notes' removals. Every entry, text or not,
 *   must then hold none of the password, the signing key and JWT-shaped
 *   values, or the trace is not copied.
 * - The copy is zipped again, opened again and checked again before it is
 *   written beside the note's copy.
 * - A trace that is not a regular file, does not open, or holds anything
 *   but folders and regular files is not copied. A trace that is not copied
 *   leaves its note's copy as it is: it never stops the step.
 *
 * Then the backend's log (run.ts writes it to AUTH_E2E_BACKEND_LOG), when
 * one is named: its function logs and errors, the suite's time included.
 * It gets the notes' removals and checks and is written as backend.log in
 * the clean folder, or withheld. Only a regular file is read.
 */
import { spawnSync } from 'child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join, relative } from 'path'

export interface SuiteSecrets {
  password: string
  privateKey: string
}

const JWT = /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g
const KEY_BLOCK =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g
const KEY_FRAME = /-----(BEGIN|END) [A-Z ]*PRIVATE KEY-----/g

/** The secret strings to look for: each value, and the key's base64 lines. */
function secretStrings(secrets: SuiteSecrets): string[] {
  const keyBody = secrets.privateKey.replace(KEY_FRAME, '').replace(/\s+/g, '')
  // The spec breaks the key into 64-character lines; each line is a secret.
  const keyLines = keyBody.match(/.{1,64}/g) ?? []
  return [secrets.password, secrets.privateKey, keyBody, ...keyLines].filter(
    (value) => value.length >= 8
  )
}

export function scrubText(text: string, secrets: SuiteSecrets): string {
  let out = text.replace(KEY_BLOCK, '[private key]').replace(JWT, '[token]')
  for (const secret of secretStrings(secrets))
    out = out.replaceAll(secret, '[this run’s secret]')
  return out
}

export function isClean(text: string, secrets: SuiteSecrets): boolean {
  if (new RegExp(JWT.source).test(text)) return false
  if (new RegExp(KEY_FRAME.source).test(text)) return false
  return secretStrings(secrets).every((secret) => !text.includes(secret))
}

/** The secrets run.ts wrote, or null when they cannot be read. */
export function readSecrets(file: string): SuiteSecrets | null {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as SuiteSecrets
    if (typeof parsed.password !== 'string' || parsed.password.length < 8)
      return null
    if (typeof parsed.privateKey !== 'string') return null
    return parsed
  } catch {
    return null
  }
}

/** Regular files named error-context.md under `dir`; links are not followed. */
function findNotes(dir: string): string[] {
  const notes: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = lstatSync(path)
    if (stat.isDirectory()) notes.push(...findNotes(path))
    else if (stat.isFile() && name === 'error-context.md') notes.push(path)
  }
  return notes
}

/** The sheet failures e2e/auth/test.ts wrote beside a note (a regular
 * file, not a link), added to the note's copy so the upload keeps them;
 * empty when there are none. They are scrubbed and checked with it. */
function sheetFailures(note: string): string {
  const beside = join(dirname(note), 'sheet-failures.md')
  if (!existsSync(beside) || !lstatSync(beside).isFile()) return ''
  return `\n\n${readFileSync(beside, 'utf8')}`
}

export function copyCleanNotes(
  outputDir: string,
  cleanDir: string,
  secrets: SuiteSecrets | null
): { copied: number; withheld: number } {
  if (existsSync(cleanDir) && readdirSync(cleanDir).length > 0)
    throw new Error(`The clean folder ${cleanDir} is not empty`)
  mkdirSync(cleanDir, { recursive: true })
  if (!existsSync(outputDir)) return { copied: 0, withheld: 0 }
  const notes = findNotes(outputDir)
  if (!secrets) return { copied: 0, withheld: notes.length }
  const counts = { copied: 0, withheld: 0 }
  for (const note of notes) {
    const copy = Buffer.from(
      scrubText(readFileSync(note, 'utf8') + sheetFailures(note), secrets)
    )
    if (!isClean(copy.toString('utf8'), secrets)) {
      counts.withheld += 1
      continue
    }
    const target = join(cleanDir, relative(outputDir, note))
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, copy, { flag: 'wx' })
    if (!isClean(readFileSync(target, 'utf8'), secrets)) {
      rmSync(target, { force: true })
      throw new Error('A copied note changed after it was checked')
    }
    counts.copied += 1
  }
  return counts
}

/** Every regular file under `dir`, or null when it holds anything else (a
 * link, a device): such a trace is not copied. */
function plainFiles(dir: string): string[] | null {
  const files: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      const inner = plainFiles(path)
      if (!inner) return null
      files.push(...inner)
    } else if (stat.isFile()) files.push(path)
    else return null
  }
  return files
}

function run(command: string, args: string[], cwd?: string) {
  const result = spawnSync(command, args, { cwd, stdio: 'ignore' })
  if (result.status !== 0) throw new Error(`${command} failed`)
}

/** Whether bytes are text: they decode as UTF-8 and encode back the same. */
function asText(bytes: Buffer): string | null {
  const text = bytes.toString('utf8')
  return Buffer.from(text, 'utf8').equals(bytes) ? text : null
}

/**
 * A clean copy of a trace (Playwright's trace.zip: JSON lines of the
 * actions, the network and the page snapshots, plus screenshots), or false
 * when one cannot be proven clean. Each text entry gets the notes'
 * removals; every entry, text or not, must then hold none of the secrets.
 * The copy is zipped again and its entries read back and checked. Any
 * error leaves it out.
 */
function copyCleanTrace(
  trace: string,
  target: string,
  secrets: SuiteSecrets
): boolean {
  const work = mkdtempSync(join(tmpdir(), 'auth-e2e-trace-'))
  try {
    if (!lstatSync(trace).isFile()) return false
    const open = join(work, 'open')
    mkdirSync(open)
    run('unzip', ['-qq', trace, '-d', open])
    const files = plainFiles(open)
    if (!files) return false
    for (const file of files) {
      const bytes = readFileSync(file)
      const text = asText(bytes)
      const clean =
        text === null ? bytes : Buffer.from(scrubText(text, secrets))
      if (!isClean(clean.toString('latin1'), secrets)) return false
      writeFileSync(file, clean)
    }
    const zipped = join(work, 'trace.zip')
    run('zip', ['-q', '-r', '-X', zipped, '.'], open)
    const check = join(work, 'check')
    mkdirSync(check)
    run('unzip', ['-qq', zipped, '-d', check])
    const again = plainFiles(check)
    if (!again || again.length !== files.length) return false
    for (const file of again)
      if (!isClean(readFileSync(file).toString('latin1'), secrets)) return false
    writeFileSync(target, readFileSync(zipped), { flag: 'wx' })
    return true
  } catch {
    // Not opened, not zipped again, or already there: not copied.
    return false
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** Copies the trace beside each copied note, clean, beside the note's
 * copy. Run after copyCleanNotes: only a note it copied gets its trace. */
export function copyCleanTraces(
  outputDir: string,
  cleanDir: string,
  secrets: SuiteSecrets | null
): { copied: number; withheld: number } {
  const counts = { copied: 0, withheld: 0 }
  if (!secrets || !existsSync(cleanDir)) return counts
  for (const note of findNotes(cleanDir)) {
    const folder = relative(cleanDir, dirname(note))
    const trace = join(outputDir, folder, 'trace.zip')
    if (!existsSync(trace)) continue
    if (copyCleanTrace(trace, join(dirname(note), 'trace.zip'), secrets))
      counts.copied += 1
    else counts.withheld += 1
  }
  return counts
}

/** Copies the backend's log, clean, to backend.log in the clean folder.
 * Run after copyCleanNotes, which needs the clean folder new or empty. */
export function copyCleanLog(
  log: string,
  cleanDir: string,
  secrets: SuiteSecrets | null
): 'copied' | 'withheld' | 'none' {
  if (!existsSync(log) || !lstatSync(log).isFile()) return 'none'
  if (!secrets) return 'withheld'
  const copy = scrubText(readFileSync(log, 'utf8'), secrets)
  if (!isClean(copy, secrets)) return 'withheld'
  mkdirSync(cleanDir, { recursive: true })
  const target = join(cleanDir, 'backend.log')
  writeFileSync(target, copy, { flag: 'wx' })
  if (!isClean(readFileSync(target, 'utf8'), secrets)) {
    rmSync(target, { force: true })
    throw new Error('The copied backend log changed after it was checked')
  }
  return 'copied'
}

if (import.meta.main) {
  const [outputDir, cleanDir, secretsFile, backendLog] = process.argv.slice(2)
  if (!outputDir || !cleanDir || !secretsFile) {
    console.error(
      'usage: bun scripts/auth-e2e/scrub-failure-notes.ts <output dir> <clean dir> <secrets file> [<backend log>]'
    )
    process.exit(2)
  }
  const secrets = readSecrets(secretsFile)
  rmSync(secretsFile, { force: true })
  try {
    const { copied, withheld } = copyCleanNotes(outputDir, cleanDir, secrets)
    console.log(
      `Failure notes: ${copied} copied clean, ${withheld} withheld${secrets ? '' : ' (no readable secrets file)'}.`
    )
    const traces = copyCleanTraces(outputDir, cleanDir, secrets)
    console.log(
      `Traces: ${traces.copied} copied clean, ${traces.withheld} withheld.`
    )
    if (backendLog)
      console.log(
        `Backend log: ${copyCleanLog(backendLog, cleanDir, secrets)}.`
      )
  } catch (error) {
    // The code alone: a message could quote a path or a value.
    const code = (error as NodeJS.ErrnoException).code ?? 'error'
    console.error(`Failure notes not copied (${code}); nothing is uploaded.`)
    process.exit(1)
  }
}
