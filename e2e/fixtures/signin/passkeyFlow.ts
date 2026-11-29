// Stands in for lib/passkey/flow.ts in the sign-in fixture: the passkey
// button's code, loaded after the page by usePasskeyAuth. The page's query
// sets how that load goes:
//   ?passkey-load=gate       the load waits until the test calls
//                            window.passkeyFixture.release()
//   ?passkey-load=fail-once  the first load fails, the next succeeds
// Otherwise it loads at once. A run counts one ceremony
// (window.passkeyFixture.ceremonies) and ends as the person closing the
// system sheet, so the page says nothing and stays.
type Fixture = {
  loads: number
  ceremonies: number
  release: () => void
}

const mode = new URLSearchParams(location.search).get('passkey-load')
let release = () => {}
const gate = new Promise<void>((resolve) => {
  release = resolve
})
const fixture: Fixture = { loads: 0, ceremonies: 0, release: () => release() }
;(window as unknown as { passkeyFixture: Fixture }).passkeyFixture = fixture

const flow = {
  prepare: async () => ({}),
  run() {
    fixture.ceremonies += 1
    return Promise.resolve({ ok: false, failure: { kind: 'cancelled' } })
  },
  dispose() {},
}

// The loader resolves with what this returns, so a promise here is the
// load itself: held at the gate, or refused once.
export function createPasskeyFlow() {
  fixture.loads += 1
  if (mode === 'fail-once' && fixture.loads === 1) {
    return Promise.reject(new Error('the passkey code did not load'))
  }
  if (mode === 'gate') return gate.then(() => flow)
  return flow
}
