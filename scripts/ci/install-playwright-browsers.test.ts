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

// The browser install retries a failed or stalled try and never turns a
// failure into a pass. A stand-in `bunx` on PATH plays each try's outcome,
// and a stand-in `sudo` records the dpkg repair between tries.

const script = path.join(import.meta.dirname, 'install-playwright-browsers.sh')
let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'pw-install-'))
  // Each call takes the next outcome: a number is an exit code, `hang`
  // sleeps past the limit, `stubborn` also ignores the stop signal.
  writeFileSync(
    path.join(dir, 'bunx'),
    `#!/usr/bin/env bash
echo "$*" >>"${dir}/calls"
n=$(wc -l <"${dir}/calls" | tr -d ' ')
outcome=$(sed -n "\${n}p" "${dir}/plan")
if [ "$outcome" = hang ]; then sleep 30; exit 0; fi
if [ "$outcome" = stubborn ]; then trap '' TERM; sleep 30; exit 0; fi
if [ "$outcome" != 0 ]; then echo "E: Unable to locate package fonts-unifont (call $n)" >&2; fi
exit "$outcome"
`
  )
  chmodSync(path.join(dir, 'bunx'), 0o755)
  // Fails its first SUDO_FAILS calls (dpkg locked), then passes.
  writeFileSync(
    path.join(dir, 'sudo'),
    `#!/usr/bin/env bash
echo "$*" >>"${dir}/sudo-calls"
n=$(wc -l <"${dir}/sudo-calls" | tr -d ' ')
[ "$n" -gt "\${SUDO_FAILS:-0}" ]
`
  )
  chmodSync(path.join(dir, 'sudo'), 0o755)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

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
  const calls = readFileSync(path.join(dir, 'calls'), 'utf8')
    .split('\n')
    .filter(Boolean)
  const sudo = readFileSync(path.join(dir, 'sudo-calls'), 'utf8')
    .split('\n')
    .filter(Boolean)
  return {
    code: result.status,
    out: result.stdout + result.stderr,
    calls,
    sudo,
  }
}

// Each case starts bash and real processes: slow when every unit file runs
// at once.
describe('the Playwright browser install', { timeout: 30_000 }, () => {
  it('installs the system packages, then the browsers, once each', () => {
    const { code, calls, out } = run(['0', '0'], ['chromium', 'webkit'])
    expect(code).toBe(0)
    expect(calls).toEqual([
      'playwright install-deps chromium webkit',
      'playwright install chromium webkit',
    ])
    expect(out).toContain('system packages succeeded on try 1 of 3')
    expect(out).toContain('browsers succeeded on try 1 of 3')
  })

  it('tries a failed phase again and goes on when a later try passes', () => {
    const { code, calls, out, sudo } = run(
      ['100', '100', '0', '1', '0'],
      ['chromium']
    )
    expect(code).toBe(0)
    // Before each later system-packages try only, not before a browser try.
    expect(sudo).toEqual(['dpkg --configure -a', 'dpkg --configure -a'])
    expect(calls).toEqual([
      'playwright install-deps chromium',
      'playwright install-deps chromium',
      'playwright install-deps chromium',
      'playwright install chromium',
      'playwright install chromium',
    ])
    expect(out).toContain('system packages try 2 of 3 failed (exit code 100)')
    expect(out).toContain('browsers try 1 of 3 failed (exit code 1)')
    expect(out).toContain('browsers succeeded on try 2 of 3')
  })

  it('fails with the last exit code, keeps each error and skips the browsers after three failed tries', () => {
    const { code, calls, out } = run(['100', '100', '100', '0'], ['chromium'])
    expect(code).toBe(100)
    expect(calls).toHaveLength(3)
    expect(
      calls.every((call) => call.startsWith('playwright install-deps'))
    ).toBe(true)
    expect(out).toContain('E: Unable to locate package fonts-unifont (call 3)')
    expect(out).toContain(
      'system packages failed on all 3 tries (last: exit code 100)'
    )
    expect(out).not.toContain('succeeded')
  })

  it('fails when the browser download fails on every try', () => {
    const { code, calls, out } = run(['0', '1', '1', '1'], ['webkit'])
    expect(code).toBe(1)
    expect(calls).toHaveLength(4)
    expect(out).toContain('browsers failed on all 3 tries (last: exit code 1)')
  })

  it('stops a try that runs past its limit and fails when every try does', () => {
    const { code, calls, out } = run(['hang', 'hang'], ['webkit'], {
      PLAYWRIGHT_INSTALL_TRIES: '2',
      PLAYWRIGHT_DEPS_TRY_SECONDS: '1',
    })
    expect(code).toBe(124)
    expect(calls).toHaveLength(2)
    expect(out).toContain(
      'system packages try 1 of 2 failed (stopped after 1 s)'
    )
    expect(out).toContain('failed on all 2 tries (last: stopped after 1 s)')
  })

  it('waits while dpkg is locked before the next system-packages try', () => {
    const { code, calls, sudo, out } = run(['100', '0', '0'], ['chromium'], {
      SUDO_FAILS: '2',
      PLAYWRIGHT_REPAIR_SECONDS: '20',
    })
    expect(code).toBe(0)
    expect(sudo).toHaveLength(3)
    expect(calls).toHaveLength(3)
    expect(out).not.toContain('did not pass')
  })

  it('goes on to the next try when dpkg stays locked, and that try decides', () => {
    const { code, calls, out } = run(['100', '100'], ['chromium'], {
      PLAYWRIGHT_INSTALL_TRIES: '2',
      SUDO_FAILS: '99',
      PLAYWRIGHT_REPAIR_SECONDS: '1',
    })
    expect(code).toBe(100)
    expect(calls).toHaveLength(2)
    expect(out).toContain('dpkg --configure -a did not pass within 1 s')
  })

  it('kills a try that ignores the stop signal and fails with 137', () => {
    const { code, calls, out } = run(['stubborn'], ['webkit'], {
      PLAYWRIGHT_INSTALL_TRIES: '1',
      PLAYWRIGHT_DEPS_TRY_SECONDS: '1',
      PLAYWRIGHT_INSTALL_KILL_SECONDS: '1',
    })
    expect(code).toBe(137)
    expect(calls).toHaveLength(1)
    expect(out).toContain(
      'failed on all 1 tries (last: killed 1 s after the 1 s limit)'
    )
  })

  it('refuses no browsers and more than three tries, without installing', () => {
    expect(run(['0'], []).code).toBe(2)
    const many = run(['0'], ['chromium'], { PLAYWRIGHT_INSTALL_TRIES: '4' })
    expect(many.code).toBe(2)
    expect(many.calls).toEqual([])
  })
})
