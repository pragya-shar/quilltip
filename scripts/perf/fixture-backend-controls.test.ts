import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { startFixtureBackend } from './fixture-backend'

let base = ''
let server: ReturnType<typeof startFixtureBackend>

beforeAll(async () => {
  server = startFixtureBackend(0)
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => {
  server.closeAllConnections()
  server.close()
})

const query = () =>
  fetch(`${base}/api/query`, {
    method: 'POST',
    body: JSON.stringify({ path: 'today:opening', args: { at: 1 } }),
  })

test('the failure control fails queries until it is turned off', async () => {
  expect((await fetch(`${base}/__fail?on=1`, { method: 'POST' })).status).toBe(
    204
  )
  expect((await query()).status).toBe(560)
  expect((await fetch(`${base}/__fail?on=0`, { method: 'POST' })).status).toBe(
    204
  )
  expect((await query()).status).toBe(200)
})

test('the delay control holds answers until it is set back to 0', async () => {
  expect(
    (await fetch(`${base}/__delay?ms=300`, { method: 'POST' })).status
  ).toBe(204)
  const started = Date.now()
  expect((await query()).status).toBe(200)
  expect(Date.now() - started).toBeGreaterThanOrEqual(280)
  // A hold far past this test's own limit: an answer means it was lifted.
  await fetch(`${base}/__delay?ms=600000`, { method: 'POST' })
  await fetch(`${base}/__delay?ms=0`, { method: 'POST' })
  expect((await query()).status).toBe(200)
})

test('the route control answers the route check for one handle only, until it is turned off', async () => {
  const route = (username: string) =>
    fetch(`${base}/api/query`, {
      method: 'POST',
      body: JSON.stringify({
        path: 'publicRoutes:resolvePublicRoute',
        args: { username },
      }),
    })
  const control = (username: string, answer: string) =>
    fetch(`${base}/__route?${new URLSearchParams({ username, answer })}`, {
      method: 'POST',
    })
  expect((await control('qzz-route-a', 'found')).status).toBe(204)
  expect(await (await route('qzz-route-a')).json()).toEqual({
    status: 'success',
    value: { kind: 'found' },
  })
  // Another handle, and another read for the same handle, answer as before.
  expect((await (await route('qzz-route-b')).json()).value).toEqual({
    kind: 'missing',
  })
  const page = await fetch(`${base}/api/query`, {
    method: 'POST',
    body: JSON.stringify({
      path: 'users:getUserByUsername',
      args: { username: 'qzz-route-a' },
    }),
  })
  expect((await page.json()).value).toBeNull()
  expect((await control('qzz-route-a', 'fail')).status).toBe(204)
  expect((await route('qzz-route-a')).status).toBe(560)
  expect((await control('qzz-route-a', 'off')).status).toBe(204)
  expect((await (await route('qzz-route-a')).json()).value).toEqual({
    kind: 'missing',
  })
  expect((await control('qzz-route-a', 'maybe')).status).toBe(400)
  // Every route check for the handle was counted, the other handle's apart.
  const reads = async (username: string) =>
    (await (await fetch(`${base}/__route?username=${username}`)).json()).reads
  expect(await reads('qzz-route-a')).toBe(3)
  expect(await reads('qzz-route-b')).toBe(1)
  expect(await reads('qzz-route-none')).toBe(0)
})
