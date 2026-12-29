// Stands in for lib/passkey/flow.ts in the sign-in fixture: the passkey
// button's code, loaded after the page by usePasskeyAuth. The page's query
// sets how that load goes:
//   ?passkey-load=gate       the load waits until the test calls
//                            window.passkeyFixture.release()
//   ?passkey-load=fail-once  the first load fails, the next succeeds
//   ?passkey-challenge=gate  the challenge (prepare) waits until the test
//                            calls window.passkeyFixture.releaseChallenge()
//   ?passkey-run=wait        a run waits, as with a system sheet nobody
//                            answers, until the page cancels it
//   ?passkey-run=ok          a run signs in as the fixture's one account
//                            (reader@example.com), as a passkey made
//                            earlier would
// Otherwise it loads at once. A run counts one ceremony
// (window.passkeyFixture.ceremonies) and, unless `passkey-run=ok`, ends as
// the person closing the system sheet, so the page says nothing and stays.
import { fixtureSignIn } from './fakeAuth'
type Fixture = {
  loads: number
  challenges: number
  ceremonies: number
  release: () => void
  releaseChallenge: () => void
}

const query = new URLSearchParams(location.search)
const mode = query.get('passkey-load')
const challengeGated = query.get('passkey-challenge') === 'gate'
const runWaits = query.get('passkey-run') === 'wait'
const runSignsIn = query.get('passkey-run') === 'ok'
let release = () => {}
const gate = new Promise<void>((resolve) => {
  release = resolve
})
let releaseChallenge = () => {}
const challengeGate = new Promise<void>((resolve) => {
  releaseChallenge = resolve
})
const fixture: Fixture = {
  loads: 0,
  challenges: 0,
  ceremonies: 0,
  release: () => release(),
  releaseChallenge: () => releaseChallenge(),
}
;(window as unknown as { passkeyFixture: Fixture }).passkeyFixture = fixture

let held = false
let close: (() => void) | null = null
const flow = {
  prepare() {
    fixture.challenges += 1
    const answered = challengeGated
      ? challengeGate.then(() => ({}))
      : Promise.resolve({})
    return answered.then((p) => {
      held = true
      return p
    })
  },
  hasFresh: () => held,
  lostCredential: () => null,
  run() {
    // A challenge is used once.
    held = false
    fixture.ceremonies += 1
    if (runSignsIn)
      return fixtureSignIn('password', {
        email: 'reader@example.com',
        password: 'Correct1horse',
        flow: 'signIn',
      }).then((res) => ({
        ok: true,
        signedInAccount: res.signedInAccount,
      }))
    const cancelled = { ok: false, failure: { kind: 'cancelled' } }
    if (!runWaits) return Promise.resolve(cancelled)
    return new Promise((resolve) => {
      close = () => resolve(cancelled)
    })
  },
  cancel() {
    if (!close) return false
    close()
    close = null
    return true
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
