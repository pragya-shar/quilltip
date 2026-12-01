import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

// The browser install tries again once after a failed try and never turns a
// failure into a pass. A stand-in `bunx` on PATH plays each try's exit code,
// and a stand-in `sudo` records the dpkg repair before the second try.

const script = path.join(import.meta.dirname, 'install-playwright-browsers.sh')
let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pw-install-'))
  writeFileSync(
    path.join(dir, 'bunx'),
    `#!/usr/bin/env bash
echo "$*" >>"${dir}/calls"
n=$(wc -l <"${dir}/calls" | tr -d ' ')
outcome=$(sed -n "\${n}p" "${dir}/plan")
if [ "$outcome" != 0 ]; then echo "E: Unable to locate package fonts-unifont (call $n)" >&2; fi
exit "$outcome"
`
  )
  chmodSync(path.join(dir, 'bunx'), 0o755)
  // Exits SUDO_EXIT (default 0).
  writeFileSync(
    path.join(dir, 'sudo'),
    `#!/usr/bin/env bash
echo "$*" >>"${dir}/sudo-calls"
exit "\${SUDO_EXIT:-0}"
`
  )
  chmodSync(path.join(dir, 'sudo'), 0o755)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function lines(file: string) {
  return readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean)
}

function run(plan: string[], args: string[], env: Record<string, string> = {}) {
  writeFileSync(path.join(dir, 'plan'), plan.join('\n') + '\n')
  writeFileSync(path.join(dir, 'calls'), '')
  writeFileSync(path.join(dir, 'sudo-calls'), '')
  const result = spawnSync('bash', [script, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      PLAYWRIGHT_INSTALL_PAUSE_SECONDS: '0',
      ...env,
    },
  })
  return {
    code: result.status,
    out: result.stdout + result.stderr,
    calls: lines('calls'),
    sudo: lines('sudo-calls'),
  }
}

describe('the Playwright browser install', { timeout: 20_000 }, () => {
  it('installs the browsers with their system packages once', () => {
    const { code, calls, sudo, out } = run(['0'], ['chromium', 'webkit'])
    expect(code).toBe(0)
    expect(calls).toEqual(['playwright install --with-deps chromium webkit'])
    expect(sudo).toEqual([])
    expect(out).toContain('succeeded on try 1 of 2')
  })

  it('finishes interrupted package installs, then tries again after a failure', () => {
    const { code, calls, sudo, out } = run(['100', '0'], ['chromium'])
    expect(code).toBe(0)
    expect(calls).toHaveLength(2)
    expect(sudo).toEqual(['dpkg --configure -a'])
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
    const passed = run(['100', '0'], ['webkit'], { SUDO_EXIT: '2' })
    expect(passed.code).toBe(0)
    expect(passed.out).toContain('dpkg --configure -a failed')
    const failed = run(['100', '100'], ['webkit'], { SUDO_EXIT: '2' })
    expect(failed.code).toBe(100)
  })

  it('installs once when one try is asked for', () => {
    const { code, calls, sudo } = run(['100', '0'], ['chromium'], {
      PLAYWRIGHT_INSTALL_TRIES: '1',
    })
    expect(code).toBe(100)
    expect(calls).toHaveLength(1)
    expect(sudo).toEqual([])
  })

  it('refuses no browsers and more than two tries, without installing', () => {
    expect(run(['0'], []).code).toBe(2)
    const many = run(['0'], ['chromium'], { PLAYWRIGHT_INSTALL_TRIES: '3' })
    expect(many.code).toBe(2)
    expect(many.calls).toEqual([])
  })
})
