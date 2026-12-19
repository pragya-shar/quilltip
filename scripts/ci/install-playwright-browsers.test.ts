import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// The browser install tries again once after a failed try and never turns a
// failure into a pass. Stand-ins on PATH:
// - `bunx` plays each try's exit code and, like apt, installs what is in
//   apt's archive folder and downloads one more package;
// - `sudo` records each command and runs it (`dpkg` exits SUDO_EXIT);
// - `apt-get`, `apt-cache`, `dpkg-deb` and `dpkg-query` read and write the
//   test's own index, archive folder and installed list.
// A stand-in .deb is a text file whose first lines are its control fields.

const script = path.join(import.meta.dirname, 'install-playwright-browsers.sh')
let dir: string

function tool(name: string, body: string) {
  writeFileSync(path.join(dir, name), `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(path.join(dir, name), 0o755)
}

function deb(pkg: string, version: string, arch = 'amd64', extra = '') {
  return `Package: ${pkg}\nVersion: ${version}\nArchitecture: ${arch}\n\n${extra}`
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** One index stanza for a stand-in .deb with this content. */
function stanza(content: string, filename: string) {
  const [pkg, version, arch] = content
    .split('\n')
    .slice(0, 3)
    .map((line) => line.split(': ')[1])
  return `Package: ${pkg}\nArchitecture: ${arch}\nVersion: ${version}\nFilename: pool/main/x/${filename}\nSHA256: ${sha256(content)}\n`
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pw-install-'))
  tool(
    'bunx',
    `echo "$*" >>"${dir}/calls"
ls "${dir}/apt" >>"${dir}/seen"
n=$(wc -l <"${dir}/calls" | tr -d ' ')
outcome=$(sed -n "\${n}p" "${dir}/plan")
if [ "$outcome" != 0 ]; then echo "E: Unable to locate package fonts-unifont (call $n)" >&2; exit "$outcome"; fi
for f in "${dir}"/apt/*.deb; do
  [ -f "$f" ] || continue
  echo "$(sed -n 's/^Package: //p' "$f") $(sed -n 's/^Version: //p' "$f")" >>"${dir}/installed"
done
printf 'Package: libfetched\\nVersion: 2\\nArchitecture: amd64\\n\\n' >"${dir}/apt/libfetched_2_amd64.deb"
echo "libfetched 2" >>"${dir}/installed"
if [ -n "\${STALE:-}" ]; then printf 'Package: libstale\\nVersion: 0\\nArchitecture: amd64\\n\\n' >"${dir}/apt/libstale_0_amd64.deb"; fi`
  )
  tool(
    'sudo',
    `echo "$*" >>"${dir}/sudo-calls"
if [ "$1" = dpkg ]; then exit "\${SUDO_EXIT:-0}"; fi
if [ "$1" = cp ] && [ -n "\${TAMPER:-}" ]; then "$@" && printf 'X' >>"\${@: -1}"; exit; fi
if [ "$1" = mv ] && [ -n "\${MV_EXIT:-}" ]; then exit "$MV_EXIT"; fi
if [ "$1" = rm ] && [ "$2" = -f ] && [ -n "\${RM_EXIT:-}" ]; then exit "$RM_EXIT"; fi
if [ "$1" = sha256sum ] && [ -n "\${HASH_SLEEP:-}" ]; then sleep "$HASH_SLEEP"; fi
exec "$@"`
  )
  tool(
    'apt-get',
    `case "$1" in
  update) exit "\${UPDATE_EXIT:-0}" ;;
  clean) rm -f "${dir}"/apt/*.deb ;;
  -qq) [ "$2" = update ] && exit "\${UPDATE_EXIT:-0}" ;;
esac`
  )
  // apt-cache show <pkg>=<version>: the index stanzas for that package and
  // version, whatever their architecture.
  tool(
    'apt-cache',
    `echo "$*" >>"${dir}/apt-cache-calls"
if [ -n "\${ALL_STANZAS:-}" ]; then cat "${dir}/index"; exit; fi
want_pkg="\${2%%=*}"; want_ver="\${2#*=}"
awk -v p="$want_pkg" -v v="$want_ver" '
  BEGIN { RS = ""; ORS = "\\n\\n" }
  { if ($0 ~ ("(^|\\n)Package: " p "\\n") && $0 ~ ("\\nVersion: " v "\\n")) print }
' "${dir}/index"`
  )
  tool('dpkg-deb', `sed -n "s/^$3: //p" "$2" | head -1`)
  // dpkg-query -W -f '\${Version}' <pkg>[:arch]
  tool(
    'dpkg-query',
    `p="\${4%%:*}"
v=$(awk -v p="$p" '$1 == p { v = $2 } END { print v }' "${dir}/installed")
[ -n "$v" ] || exit 1
printf '%s' "$v"`
  )
  if (spawnSync('which', ['sha256sum']).status !== 0)
    tool('sha256sum', `shasum -a 256 "\${@: -1}"`)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function lines(file: string) {
  const at = path.join(dir, file)
  return existsSync(at)
    ? readFileSync(at, 'utf8').split('\n').filter(Boolean)
    : []
}

function run(
  plan: string[],
  args: string[],
  {
    env = {},
    index = '',
    kept,
  }: { env?: Record<string, string>; index?: string; kept?: string } = {}
) {
  writeFileSync(path.join(dir, 'plan'), plan.join('\n') + '\n')
  for (const file of [
    'calls',
    'sudo-calls',
    'seen',
    'installed',
    'apt-cache-calls',
  ])
    writeFileSync(path.join(dir, file), '')
  writeFileSync(path.join(dir, 'index'), index)
  rmSync(path.join(dir, 'apt'), { recursive: true, force: true })
  mkdirSync(path.join(dir, 'apt'))
  const result = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      PLAYWRIGHT_INSTALL_PAUSE_SECONDS: '0',
      PLAYWRIGHT_APT_CACHE: path.join(dir, 'apt'),
      ...(kept ? { PLAYWRIGHT_APT_ARCHIVES: kept } : {}),
      ...env,
    },
  })
  return {
    code: result.status,
    out: result.stdout + result.stderr,
    calls: lines('calls'),
    sudo: lines('sudo-calls'),
    seen: lines('seen'),
    asked: lines('apt-cache-calls'),
    leftovers: readdirSync(dir).filter((name) => name.startsWith('apt.stage.')),
  }
}

/** A cache folder holding these stand-in .deb files. */
function cache(files: Record<string, string>) {
  const kept = path.join(dir, 'kept')
  mkdirSync(kept, { recursive: true })
  for (const [name, content] of Object.entries(files))
    writeFileSync(path.join(kept, name), content)
  return kept
}

// Each case starts many short processes, which a busy machine slows down.
describe('the Playwright browser install', { timeout: 60_000 }, () => {
  it('installs the browsers with their system packages once', () => {
    const { code, calls, sudo, out } = run(['0'], ['chromium', 'webkit'])
    expect(code).toBe(0)
    expect(calls).toEqual(['playwright install --with-deps chromium webkit'])
    expect(sudo).toEqual([])
    expect(out).toContain('succeeded on try 1 of 2')
  })

  it('finishes interrupted installs and empties apt’s archive folder before try 2', () => {
    const { code, calls, sudo, out } = run(['100', '0'], ['chromium'])
    expect(code).toBe(0)
    expect(calls).toHaveLength(2)
    expect(sudo).toEqual(['dpkg --configure -a', 'apt-get clean'])
    expect(out).toContain('try 1 of 2 failed (exit code 100)')
    expect(out).toContain('succeeded on try 2 of 2')
  })

  it('fails with the last exit code and keeps each error after two failed tries', () => {
    const { code, calls, out } = run(['100', '1', '0'], ['chromium'])
    expect(code).toBe(1)
    expect(calls).toHaveLength(2)
    expect(out).toContain('E: Unable to locate package fonts-unifont (call 1)')
    expect(out).toContain('E: Unable to locate package fonts-unifont (call 2)')
    expect(out).toContain('failed on all 2 tries (last: exit code 1)')
    expect(out).not.toContain('succeeded')
  })

  it('tries again when the dpkg repair fails, and the try decides', () => {
    const passed = run(['100', '0'], ['webkit'], { env: { SUDO_EXIT: '2' } })
    expect(passed.code).toBe(0)
    expect(passed.out).toContain('dpkg --configure -a failed')
    const failed = run(['100', '100'], ['webkit'], { env: { SUDO_EXIT: '2' } })
    expect(failed.code).toBe(100)
  })

  it('uses a cached package whose SHA256 matches the index, under apt’s own name for it', () => {
    // apt looks for <name>_<version with ":" as %3a>_<arch>.deb.
    const good = deb('libgood', '1:1.0-1')
    const kept = cache({ 'anything.deb': good })
    const { code, seen, sudo, out } = run(['0'], ['webkit'], {
      kept,
      index: stanza(good, 'libgood_1.0-1_amd64.deb'),
    })
    expect(code).toBe(0)
    expect(sudo[0]).toBe('apt-get update -qq')
    expect(seen).toEqual(['libgood_1%3a1.0-1_amd64.deb'])
    expect(out).toContain(
      'Using 1 cached system packages whose SHA256 matches the signed package index; dropped 0.'
    )
  })

  it('keeps apt’s arch variant name from the cached file, and ignores any other name', () => {
    const variant = deb('libvar', '2.0')
    const odd = deb('libodd', '3.0')
    const kept = cache({
      'libvar_2.0_amd64v3.deb': variant,
      'libodd_3.0_amd64x.deb': odd,
    })
    const { seen } = run(['0'], ['webkit'], {
      kept,
      index:
        stanza(variant, 'libvar_2.0_amd64.deb') +
        '\n' +
        stanza(odd, 'libodd_3.0_amd64.deb'),
    })
    expect(seen.sort()).toEqual([
      'libodd_3.0_amd64.deb',
      'libvar_2.0_amd64v3.deb',
    ])
  })

  it('takes one SHA256 from an index that lists a package twice', () => {
    // The lookup on its own, as the script defines it.
    const fns = readFileSync(script, 'utf8')
    const lookup = fns.slice(
      fns.indexOf('indexed() {'),
      fns.indexOf('\n}\n', fns.indexOf('indexed() {')) + 3
    )
    const entry =
      'Package: libtwice\nVersion: 1.0\nArchitecture: amd64\nSHA256: aaa\n'
    writeFileSync(path.join(dir, 'index'), entry + '\n' + entry)
    const result = spawnSync(
      'bash',
      ['-c', `${lookup}\nindexed libtwice 1.0 amd64`],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          ALL_STANZAS: '1',
        },
      }
    )
    expect(result.stdout).toBe('aaa\n')
  })

  it('refuses fields that are not well formed without asking apt-cache', () => {
    const slash = deb('/../../../../tmp/x|libc6', '2.39-0ubuntu8')
    const glob = deb('libc*', '2.39-0ubuntu8')
    const kept = cache({ 'a.deb': slash, 'b.deb': glob })
    const { seen, asked, out } = run(['0'], ['webkit'], {
      kept,
      index: stanza(
        deb('libc6', '2.39-0ubuntu8'),
        'libc6_2.39-0ubuntu8_amd64.deb'
      ),
      env: { ALL_STANZAS: '1' },
    })
    expect(asked).toEqual([])
    expect(seen).toEqual([])
    expect(out).toContain('dropped 2.')
  })

  it('drops a cached package when apt-cache answers with another package’s stanza', () => {
    const forged = deb('libnothere', '2.39-0ubuntu8')
    const real = deb('libc6', '2.39-0ubuntu8')
    const kept = cache({ 'libnothere_2.39-0ubuntu8_amd64.deb': forged })
    // apt-cache matched another package (as its glob or regex fallback can),
    // with that package's own SHA256 set to the forged file's.
    const index = stanza(real, 'libc6.deb').replace(
      sha256(real),
      sha256(forged)
    )
    const { seen, out } = run(['0'], ['webkit'], {
      kept,
      index,
      env: { ALL_STANZAS: '1' },
    })
    expect(seen).toEqual([])
    expect(out).toContain('dropped 1.')
  })

  it('drops a cached package whose index Version differs from its own only in form', () => {
    // dpkg treats 0:1.0 and 1.0 as one version; the lookup asks for the
    // file's own string and takes only a stanza with exactly that Version.
    const file = deb('libform', '0:1.0')
    const kept = cache({ 'libform_0%3a1.0_amd64.deb': file })
    const index = stanza(file, 'libform.deb').replace(
      'Version: 0:1.0',
      'Version: 1.0'
    )
    const { seen, out } = run(['0'], ['webkit'], {
      kept,
      index,
      env: { ALL_STANZAS: '1' },
    })
    expect(seen).toEqual([])
    expect(out).toContain('dropped 1.')
  })

  it('stops using the cache when a mismatched copy cannot be removed', () => {
    const real = deb('libbad', '2.0', 'amd64', 'AAAA')
    const forged = deb('libbad', '2.0', 'amd64', 'BBBB')
    const good = deb('libgood', '1.0')
    const kept = cache({
      'libbad_2.0_amd64.deb': forged,
      'libgood_1.0_amd64.deb': good,
    })
    const { code, seen, sudo, leftovers, out } = run(['0'], ['webkit'], {
      kept,
      index:
        stanza(real, 'libbad_2.0_amd64.deb') +
        '\n' +
        stanza(good, 'libgood_1.0_amd64.deb'),
      env: { RM_EXIT: '1' },
    })
    expect(code).toBe(0)
    expect(seen).toEqual([])
    expect(leftovers).toEqual([])
    expect(sudo).toContain('apt-get clean')
    expect(out).toContain('Could not place or remove a cached system package')
    expect(out).not.toContain('Using 1 cached')
  })

  it('removes the staging folder when the script is stopped by a signal', async () => {
    const good = deb('libgood', '1.0')
    const kept = cache({ 'libgood_1.0_amd64.deb': good })
    for (const file of [
      'calls',
      'sudo-calls',
      'seen',
      'installed',
      'apt-cache-calls',
    ])
      writeFileSync(path.join(dir, file), '')
    writeFileSync(path.join(dir, 'plan'), '0\n')
    writeFileSync(
      path.join(dir, 'index'),
      stanza(good, 'libgood_1.0_amd64.deb')
    )
    rmSync(path.join(dir, 'apt'), { recursive: true, force: true })
    mkdirSync(path.join(dir, 'apt'))
    // Its own process group, as a runner stops a step.
    const child = spawn('bash', [script, 'webkit'], {
      detached: true,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        PLAYWRIGHT_APT_CACHE: path.join(dir, 'apt'),
        PLAYWRIGHT_APT_ARCHIVES: kept,
        HASH_SLEEP: '30',
      },
    })
    const stages = () =>
      readdirSync(dir).filter((name) => name.startsWith('apt.stage.'))
    try {
      const started = Date.now()
      while (stages().length === 0 && Date.now() - started < 10_000)
        await new Promise((r) => setTimeout(r, 50))
      expect(stages()).toHaveLength(1)
      const ended = new Promise<number | null>((resolve) =>
        child.on('exit', (code) => resolve(code))
      )
      process.kill(-child.pid!, 'SIGTERM')
      expect(await ended).toBe(143)
      expect(stages()).toEqual([])
      expect(lines('calls')).toEqual([])
    } finally {
      // If an expectation fails first, the script and its sleep end here,
      // not 30 s later.
      try {
        process.kill(-child.pid!, 'SIGKILL')
      } catch {
        // The group has already ended.
      }
    }
  })

  it('hashes the root copy, not the cached file', () => {
    const good = deb('libgood', '1.0')
    const kept = cache({ 'libgood_1.0_amd64.deb': good })
    const { seen, leftovers, out } = run(['0'], ['webkit'], {
      kept,
      index: stanza(good, 'libgood_1.0_amd64.deb'),
      env: { TAMPER: '1' },
    })
    expect(seen).toEqual([])
    expect(leftovers).toEqual([])
    expect(out).toContain('dropped 1.')
  })

  it('stops using the cache when a checked copy cannot be moved', () => {
    const good = deb('libgood', '1.0')
    const kept = cache({ 'libgood_1.0_amd64.deb': good })
    const { code, seen, sudo, leftovers, out } = run(['0'], ['webkit'], {
      kept,
      index: stanza(good, 'libgood_1.0_amd64.deb'),
      env: { MV_EXIT: '1' },
    })
    expect(code).toBe(0)
    expect(seen).toEqual([])
    expect(leftovers).toEqual([])
    expect(sudo).toContain('apt-get clean')
    expect(out).toContain('Could not place or remove a cached system package')
  })

  it('drops a cached package with the right name and size but a wrong SHA256', () => {
    const real = deb('libbad', '2.0', 'amd64', 'AAAA')
    const forged = deb('libbad', '2.0', 'amd64', 'BBBB')
    expect(forged.length).toBe(real.length)
    const kept = cache({ 'libbad_2.0_amd64.deb': forged })
    const { code, seen, out } = run(['0'], ['webkit'], {
      kept,
      index: stanza(real, 'libbad_2.0_amd64.deb'),
    })
    expect(code).toBe(0)
    // apt never saw it, so apt downloads the real one.
    expect(seen).toEqual([])
    expect(out).toContain('Using 0 cached system packages')
    expect(out).toContain('dropped 1.')
  })

  it('drops a cached package the index does not list for its architecture', () => {
    const other = deb('libarm', '1.0', 'arm64')
    const kept = cache({ 'libarm_1.0_arm64.deb': other })
    const index = stanza(deb('libarm', '1.0', 'amd64'), 'libarm_1.0_amd64.deb')
    const { seen, out } = run(['0'], ['webkit'], { kept, index })
    expect(seen).toEqual([])
    expect(out).toContain('dropped 1.')
  })

  it('uses no cached package when the index cannot be refreshed', () => {
    const good = deb('libgood', '1.0')
    const kept = cache({ 'libgood_1.0_amd64.deb': good })
    const { code, seen, out } = run(['0'], ['webkit'], {
      kept,
      index: stanza(good, 'libgood_1.0_amd64.deb'),
      env: { UPDATE_EXIT: '100' },
    })
    expect(code).toBe(0)
    expect(seen).toEqual([])
    expect(out).toContain('apt-get update failed; no cached system package')
  })

  it('keeps only the installed package versions after a pass', () => {
    const good = deb('libgood', '1.0')
    const kept = cache({ 'libgood_1.0_amd64.deb': good })
    // apt's folder also holds a package version that is not installed.
    const { code, out } = run(['0'], ['webkit'], {
      kept,
      index: stanza(good, 'libgood_1.0_amd64.deb'),
      env: { STALE: '1' },
    })
    expect(code).toBe(0)
    expect(readdirSync(kept).sort()).toEqual([
      'libfetched_2_amd64.deb',
      'libgood_1.0_amd64.deb',
    ])
    expect(out).toContain('Kept 2 installed system packages')
  })

  it('leaves the cache folder alone when the install fails', () => {
    const kept = cache({ 'libold_1_amd64.deb': deb('libold', '1') })
    const { code } = run(['100', '100'], ['webkit'], { kept })
    expect(code).toBe(100)
    expect(readdirSync(kept)).toEqual(['libold_1_amd64.deb'])
  })

  it('copies nothing without a cache folder', () => {
    const { code, sudo } = run(['0'], ['chromium'])
    expect(code).toBe(0)
    expect(sudo).toEqual([])
  })

  it('installs once when one try is asked for', () => {
    const { code, calls, sudo } = run(['100', '0'], ['chromium'], {
      env: { PLAYWRIGHT_INSTALL_TRIES: '1' },
    })
    expect(code).toBe(100)
    expect(calls).toHaveLength(1)
    expect(sudo).toEqual([])
  })

  it('refuses no browsers and more than two tries, without installing', () => {
    expect(run(['0'], []).code).toBe(2)
    const many = run(['0'], ['chromium'], {
      env: { PLAYWRIGHT_INSTALL_TRIES: '3' },
    })
    expect(many.code).toBe(2)
    expect(many.calls).toEqual([])
  })
})

describe('the browser install action', () => {
  const action = readFileSync(
    path.join(
      import.meta.dirname,
      '../../.github/actions/playwright-browsers/action.yml'
    ),
    'utf8'
  )

  it('saves the cache only from the daily run when it missed the exact key', () => {
    const save = action.slice(
      action.indexOf('- name: Save the system packages')
    )
    expect(save).toContain(
      "if: github.event_name == 'schedule' && steps.restore.outputs.cache-hit != 'true'"
    )
    // Without always() or failure(), the save runs only after the install
    // step passed.
    expect(save).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)/)
  })

  it('ends the browsers part of the key so one browser set is not a prefix of another', () => {
    expect(action).toContain('${BROWSERS// /+}-img-')
  })
})
