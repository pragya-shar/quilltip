// Today (`/`) on a local production build with a fixture backend: no
// script, first response, redirects, CSP, widths, a skip list, a slow and a
// failing backend. No secrets: the fixture stand-in answers the queries.
//
// Registered in scripts/app-checks/today.ts, so scripts/app-checks/run.ts
// runs it against its own app and backend (APP_BASE_URL and
// NEXT_PUBLIC_CONVEX_URL are set). On its own it starts both:
//
//   NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3299 bun run build
//   bun scripts/today/app-check.ts
//
// The time-limit checks slow the backend and make it fail through the
// fixture backend's controls (`POST /__delay?ms=`, `POST /__fail?on=`,
// scripts/perf/fixture-backend.ts), and set both back when they end.
//
// The spec is e2e/today-app.spec.ts.
import { spawn } from 'child_process'
import { startFixtureBackend } from '../perf/fixture-backend'
import { startProductionApp } from '../perf/production-app'

const CONVEX_PORT = Number(process.env.PERF_CONVEX_PORT ?? 3299)

function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<number>((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit', env })
    child.on('exit', (code) => resolve(code ?? 1))
  })
}

/** Whether the backend has the delay and failure controls. */
async function hasControls(backend: string): Promise<boolean> {
  try {
    const delay = await fetch(`${backend}/__delay?ms=0`, { method: 'POST' })
    const fail = await fetch(`${backend}/__fail?on=0`, { method: 'POST' })
    return delay.status === 204 && fail.status === 204
  } catch {
    return false
  }
}

/** Resolves at the start of the next minute (the cache key of `/`). */
async function nextMinute() {
  const wait = 60_000 - (Date.now() % 60_000) + 50
  await new Promise((resolve) => setTimeout(resolve, wait))
}

/**
 * A failed read is never stored: at the start of a fresh minute (so no
 * cached answer exists for it), `/` meets a failing backend and shows the
 * unavailable state; once the backend answers again, the next request in
 * the same minute shows the opening.
 */
async function failureIsNotStored(app: string, backend: string) {
  const control = (on: 0 | 1) =>
    fetch(`${backend}/__fail?on=${on}`, { method: 'POST' })
  await nextMinute()
  await control(1)
  const failed = await (await fetch(`${app}/`)).text()
  await control(0)
  const good = await (await fetch(`${app}/`)).text()
  const unreachable = 'Today could not be loaded right now.'
  const opening = 'The lamp on Orchard Street came on every evening'
  if (!failed.includes(unreachable) || failed.includes(opening))
    throw new Error(
      'With the backend failing, / did not show the unavailable state'
    )
  if (!good.includes(opening) || good.includes(unreachable))
    throw new Error(
      'After a failed read, the next read did not show the opening: the failure was stored'
    )
  console.log('A failed read is not stored: unavailable, then the opening.')
}

async function main(): Promise<number> {
  // Under scripts/app-checks/run.ts the app and the backend are given.
  const given = process.env.APP_BASE_URL
  const backendUrl = given
    ? process.env.NEXT_PUBLIC_CONVEX_URL!
    : `http://127.0.0.1:${CONVEX_PORT}`
  const backend = given ? null : startFixtureBackend(CONVEX_PORT)
  // TODAY_APP_PORT names the app's port; unset, the app picks one.
  const app = given
    ? undefined
    : await startProductionApp({ portVar: 'TODAY_APP_PORT', backend: backend! })
  const appUrl = given ?? app?.baseUrl ?? process.env.PERF_BASE_URL ?? ''
  try {
    if (!(await hasControls(backendUrl)))
      throw new Error(
        `The backend at ${backendUrl} has no /__delay or /__fail control (scripts/perf/fixture-backend.ts)`
      )
    await failureIsNotStored(appUrl, backendUrl)
    return await run(
      'bunx',
      ['playwright', 'test', '--config', 'e2e/fixtures/today/app.config.ts'],
      {
        ...process.env,
        PLAYWRIGHT_BASE_URL: appUrl,
        TODAY_APP_CHECK: '1',
        TODAY_BACKEND_URL: backendUrl,
        QUILLTIP_E2E_FIXTURES: '1',
      }
    )
  } finally {
    // The runner's next check meets the backend as it was.
    await fetch(`${backendUrl}/__delay?ms=0`, { method: 'POST' }).catch(
      () => {}
    )
    await fetch(`${backendUrl}/__fail?on=0`, { method: 'POST' }).catch(() => {})
    app?.kill()
    backend?.closeAllConnections()
    backend?.close()
  }
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
)
