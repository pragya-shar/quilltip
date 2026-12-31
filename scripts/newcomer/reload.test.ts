// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deploymentKey, writeToken } from '../payments/sessionToken'

/**
 * A first tip opening when the page is reloaded: the new page knows it (a
 * record made at the press, cleared at its end), says the tip was not sent
 * and the reader was not charged, sends nothing, and offers no "Add money"
 * while practice money from a grant that was sent may still land. Never
 * while another tab still works on it, and only to the reader it was for.
 */

const opening = (id = 'run-1', articleId = 'a1') =>
  ({
    phase: 'opening',
    id,
    articleId,
    passage: null,
    amount: { cents: 100, display: '$1.00', short: '$1' },
    detail: 'Opening your account',
  }) as const

/** The grant's reader, and the request its ask names the tip by. */
const ASKED: Parameters<
  (typeof import('@/shell/firstTip'))['firstTipWriter']['grantAsked']
> extends [string, ...infer Rest]
  ? Rest
  : never = [
  'reader-1',
  {
    requestId: 'request-1',
    articleId: 'a1' as never,
    amountCents: 100,
    highlight: null,
    madeAt: { steady: 0, wall: 0 },
  },
]

const NOT_SENT = {
  phase: 'refused',
  id: 'run-1',
  articleId: 'a1',
  notSent: true,
  unconfirmed: true,
}

/** Time passes with the page closed. Its 45-second timer cannot read
 * the hold before the new page opens. */
function closePage(elapsed = 0) {
  const clock = Date.now()
  vi.clearAllTimers()
  vi.setSystemTime(clock + elapsed)
}

/** A page load: every module fresh, the browser's storage kept. The store
 * reads the record when it loads, and the lock before it says anything. */
async function page(user: string | null = null) {
  closePage()
  vi.resetModules()
  // Signed in as Convex Auth keeps it: the new page reads it.
  writeToken(user ? `${user}|s1` : null)
  const store = await import('@/shell/firstTip')
  await settle()
  return store
}
const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

/** Signed in on this page (the account opened), as the store reads it. */
async function signIn(store: typeof import('@/shell/firstTip'), user: string) {
  writeToken(`${user}|s1`)
  const { paymentsStore } = await import('@/lib/payments/store')
  paymentsStore.readSession()
  void store
}

/** The press, the account and the grant's send, on one page. */
async function pressedAndAsked(user = 'reader-1') {
  const before = await page()
  before.firstTipWriter.set(opening())
  await signIn(before, user)
  before.firstTipWriter.accountOpened('run-1', user)
  before.firstTipWriter.grantAsked('run-1', ...ASKED)
  return before
}

const onWay = () => document.documentElement.hasAttribute('data-gift-on-way')
const record = () => window.localStorage.getItem('qt:first-tip:started')

/** No tab holds the first tip's Web Lock. */
function lockFree() {
  Object.defineProperty(window.navigator, 'locks', {
    configurable: true,
    value: { query: async () => ({ held: [] }) },
  })
}

/** Another tab holds the first tip's Web Lock. */
function lockHeldElsewhere() {
  Object.defineProperty(window.navigator, 'locks', {
    configurable: true,
    value: {
      query: async () => ({ held: [{ name: 'quilltip:first-tip' }] }),
    },
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  // No server unless a case brings its own: a page that reads a hold gets no
  // answer at once and waits on this case's clock. A real request ends later,
  // and its page then read on inside another case.
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline')
  })
  window.localStorage.clear()
  document.documentElement.removeAttribute('data-gift-on-way')
  document.documentElement.removeAttribute('data-first-tip-end')
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  window.localStorage.clear()
  delete (window.navigator as { locks?: unknown }).locks
})

describe('a reload while the first tip opens', { timeout: 30_000 }, () => {
  it('after the grant was sent: not sent, not charged, nothing sent, and no "Add money" until the grant can no longer land', async () => {
    await pressedAndAsked()
    vi.advanceTimersByTime(10_000)
    const after = await page('reader-1')
    const restored = after.firstTip.get()
    const heldAtFirst = onWay()
    vi.advanceTimersByTime(after.GIFT_WAIT_MS - 10_000 - 1)
    const heldNearEnd = onWay()
    vi.advanceTimersByTime(2)
    expect({
      restored,
      heldAtFirst,
      heldNearEnd,
      heldAfter: onWay(),
      record: record(),
    }).toEqual({
      restored: NOT_SENT,
      heldAtFirst: true,
      heldNearEnd: true,
      heldAfter: false,
      record: null,
    })
  })

  it('the hold lasts as long as the server may still send the grant: about nine minutes while the account deploys', async () => {
    await pressedAndAsked()
    await page('reader-1')
    // The server checks for the deploy every 2 s six times, then every
    // 15 s: 41 checks, 537 s.
    vi.advanceTimersByTime(6 * 2_000 + 35 * 15_000 + 10_000)
    expect(onWay()).toBe(true)
  })

  it('before the grant was sent: not sent, not charged, no "on its way" (nothing can land), and the press starts the grant until the server stops taking it', async () => {
    const before = await page()
    before.firstTipWriter.set(opening())
    await signIn(before, 'reader-1')
    before.firstTipWriter.accountOpened('run-1', 'reader-1')
    // The opening's words change once signed in: the record learns its
    // reader, and no grant has left.
    before.firstTipWriter.set({ ...opening(), detail: 'Still opening' })
    const after = await page('reader-1')
    const unasked = () =>
      document.documentElement.hasAttribute(after.GIFT_UNASKED_ATTR)
    const first = { restored: after.firstTip.get(), held: onWay() }
    const pressStarts = unasked()
    // Ten minutes from the press the server takes no first grant: the bar
    // offers what it offers any reader.
    vi.advanceTimersByTime(after.GIFT_WAIT_MS)
    expect({
      first,
      pressStarts,
      afterWindow: unasked(),
      record: record(),
    }).toEqual({
      first: { restored: NOT_SENT, held: false },
      pressStarts: true,
      afterWindow: false,
      record: null,
    })
  })

  it('while another tab still works on it (it holds the first tip\'s lock): this tab says nothing of it, offers no "Add money", and once that tab lets go reads what is left', async () => {
    await pressedAndAsked()
    lockHeldElsewhere()
    const after = await page('reader-1')
    const during = {
      state: after.firstTip.get().phase,
      held: onWay(),
      kept: record() !== null,
    }
    // That tab's run ends: it clears its record, then lets go.
    window.localStorage.removeItem('qt:first-tip:started')
    lockFree()
    await vi.advanceTimersByTimeAsync(after.ELSEWHERE_LOOK_MS + 1)
    await settle()
    expect({
      during,
      after: { state: after.firstTip.get().phase, held: onWay() },
    }).toEqual({
      during: { state: 'idle', held: true, kept: true },
      after: { state: 'idle', held: false },
    })
  })

  it('another tab that went away mid-tip without ending it: once its lock goes, this tab says the tip was not sent', async () => {
    await pressedAndAsked()
    lockHeldElsewhere()
    const after = await page('reader-1')
    lockFree()
    await vi.advanceTimersByTimeAsync(after.ELSEWHERE_LOOK_MS + 1)
    await settle()
    expect({ state: after.firstTip.get(), held: onWay() }).toEqual({
      state: NOT_SENT,
      held: true,
    })
  })

  it('without Web Locks, another tab\'s fresh stamp keeps this tab quiet too, with no "Add money"', async () => {
    await pressedAndAsked()
    window.localStorage.setItem(
      'quilltip:first-tip',
      JSON.stringify({ tab: 'other', at: Date.now() })
    )
    const after = await page('reader-1')
    expect({ state: after.firstTip.get().phase, held: onWay() }).toEqual({
      state: 'idle',
      held: true,
    })
  })

  it('the account was made, signed in here, and no grant was asked (a reload as the account opened): not sent, not charged, no "on its way", and the press starts the first tip signed in', async () => {
    // Pressed signed out; this tab then sees the session its passkey step
    // made, while the tip opens; the page goes away before the grant.
    const before = await page()
    before.firstTipWriter.set(opening())
    await signIn(before, 'reader-1')
    before.firstTipWriter.accountOpened('run-1', 'reader-1')
    const after = await page('reader-1')
    expect({
      restored: after.firstTip.get(),
      onWay: onWay(),
      unasked: document.documentElement.hasAttribute(after.GIFT_UNASKED_ATTR),
    }).toEqual({ restored: NOT_SENT, onWay: false, unasked: true })
  })

  it('a shared device: a record pressed signed out whose tab never saw its session tells the next reader nothing', async () => {
    // A presses signed out and closes the tab before any session.
    const before = await page()
    before.firstTipWriter.set(opening())
    // B signs in on this browser within the ten minutes.
    const asB = await page('reader-2')
    expect({
      state: asB.firstTip.get().phase,
      onWay: onWay(),
      unasked: document.documentElement.hasAttribute(asB.GIFT_UNASKED_ATTR),
      record: record(),
    }).toEqual({ state: 'idle', onWay: false, unasked: false, record: null })
  })

  it("a signed-in start from that reloaded page keeps the first press's time: a second reload does not extend the window", async () => {
    const before = await page()
    before.firstTipWriter.set(opening())
    await signIn(before, 'reader-1')
    before.firstTipWriter.accountOpened('run-1', 'reader-1')
    vi.advanceTimersByTime(4 * 60_000)
    const after = await page('reader-1')
    // The bar's press starts the first tip signed in: a new tip opens.
    after.firstTipWriter.set(opening('run-2'))
    const kept = JSON.parse(record() ?? 'null') as { at?: number } | null
    vi.advanceTimersByTime(7 * 60_000)
    // Reloaded again before its grant: the window ended with the first
    // press's ten minutes.
    const again = await page('reader-1')
    expect({
      at: kept?.at,
      state: again.firstTip.get().phase,
      unasked: document.documentElement.hasAttribute(again.GIFT_UNASKED_ATTR),
    }).toEqual({ at: Date.now() - 11 * 60_000, state: 'idle', unasked: false })
  })

  it('a sign-out deletes a record from before sign-in: the next reader is told nothing', async () => {
    const before = await page()
    before.firstTipWriter.set(opening())
    // The sign-out's clean-up (shell/signOut/newcomerClear.ts).
    before.endGiftWait()
    const next = await page('reader-2')
    expect({ state: next.firstTip.get().phase, record: record() }).toEqual({
      state: 'idle',
      record: null,
    })
  })

  it('a record from before sign-in, reloaded signed out: not sent, not charged, said once', async () => {
    const before = await page()
    before.firstTipWriter.set(opening())
    const signedOut = await page(null)
    expect({
      restored: signedOut.firstTip.get(),
      unasked: document.documentElement.hasAttribute('data-gift-unasked'),
      record: record(),
    }).toEqual({ restored: NOT_SENT, unasked: false, record: null })
  })

  it('a tip still opening when its reader changes in another tab: its record is dropped, never relabeled to the new reader', async () => {
    // Reader 1's first tip opens in this tab, its account signed in here.
    const tab = await pressedAndAsked('reader-1')
    // In another tab, reader 1 signs out and reader 2 signs in; this tab's
    // next writes for the same tip must not make it reader 2's.
    writeToken('reader-2|s2')
    tab.firstTipWriter.set({ ...opening(), detail: 'Still opening' })
    tab.firstTipWriter.grantAsked('run-1', ...ASKED)
    const dropped = record()
    const asReader2 = await page('reader-2')
    expect({
      dropped,
      state: asReader2.firstTip.get().phase,
      held: onWay(),
    }).toEqual({ dropped: null, state: 'idle', held: false })
  })

  it("another reader's page while the first tip still opens in another tab: the record is left alone", async () => {
    await pressedAndAsked('reader-1')
    lockHeldElsewhere()
    const asReader2 = await page('reader-2')
    expect({
      state: asReader2.firstTip.get().phase,
      kept: record() !== null,
    }).toEqual({ state: 'idle', kept: true })
  })

  it("the sign-out's clean-up ends the hold and deletes the record", async () => {
    await pressedAndAsked('reader-1')
    const after = await page('reader-1')
    const held = onWay()
    after.firstTip.setEnabled(true)
    const services = await import('@/components/newcomer/services')
    services.installNewcomerServices({
      forgetGiftKey: async () => {},
    } as never)
    const { clearNewcomer } = await import('@/shell/signOut/newcomerClear')
    // Still signed in when the clean-up runs: only the clean-up ends it.
    await clearNewcomer()
    services.installNewcomerServices(null)
    expect({ held, after: onWay(), record: record() }).toEqual({
      held: true,
      after: false,
      record: null,
    })
  })

  it("another tab signs a different reader in while this tab's tip opens: the record is never bound to that reader", async () => {
    // Pressed signed out; the tip opens with no reader yet.
    const before = await page()
    before.firstTipWriter.set(opening())
    // Reader 2 signs in on another tab: this tab sees that session.
    await signIn(before, 'reader-2')
    const unbound = (JSON.parse(record() ?? 'null') as { user: unknown })?.user
    // This tab goes away; reader 2 opens an article.
    const asReader2 = await page('reader-2')
    expect({
      unbound,
      state: asReader2.firstTip.get().phase,
      onWay: onWay(),
      unasked: document.documentElement.hasAttribute(
        asReader2.GIFT_UNASKED_ATTR
      ),
      record: record(),
    }).toEqual({
      unbound: null,
      state: 'idle',
      onWay: false,
      unasked: false,
      record: null,
    })
  })

  it('a second tab says "on its way" only once the other tab\'s grant was sent, and stops when that tab\'s record goes', async () => {
    // Tab 1: the account opened, no grant asked yet.
    const tab1 = await page()
    tab1.firstTipWriter.set(opening())
    await signIn(tab1, 'reader-1')
    tab1.firstTipWriter.accountOpened('run-1', 'reader-1')
    lockHeldElsewhere()
    const tab2 = await page('reader-1')
    const beforeAsk = onWay()
    // Tab 1 sends its grant.
    const started = JSON.parse(record()!) as Record<string, unknown>
    window.localStorage.setItem(
      'qt:first-tip:started',
      JSON.stringify({ ...started, askedAt: Date.now() })
    )
    await vi.advanceTimersByTimeAsync(tab2.ELSEWHERE_LOOK_MS + 1)
    await settle()
    const afterAsk = onWay()
    // Tab 1's run ends (its record goes) while it still holds the lock.
    window.localStorage.removeItem('qt:first-tip:started')
    await vi.advanceTimersByTimeAsync(tab2.ELSEWHERE_LOOK_MS + 1)
    await settle()
    expect({ beforeAsk, afterAsk, afterEnd: onWay() }).toEqual({
      beforeAsk: false,
      afterAsk: true,
      afterEnd: false,
    })
  })

  it("a second tab's hold ends when the other tab starts a new tip whose grant is not sent", async () => {
    await pressedAndAsked('reader-1')
    lockHeldElsewhere()
    const tab2 = await page('reader-1')
    const held = onWay()
    // The other tab, still holding the lock, starts a new tip.
    const started = JSON.parse(record()!) as Record<string, unknown>
    window.localStorage.setItem(
      'qt:first-tip:started',
      JSON.stringify({ ...started, id: 'run-2', askedAt: undefined })
    )
    await vi.advanceTimersByTimeAsync(tab2.ELSEWHERE_LOOK_MS + 1)
    await settle()
    expect({ held, after: onWay() }).toEqual({ held: true, after: false })
  })

  it("a reader change in the second tab ends its hold and leaves the other tab's live record alone", async () => {
    await pressedAndAsked('reader-1')
    lockHeldElsewhere()
    await page('reader-1')
    const held = onWay()
    const { paymentsStore } = await import('@/lib/payments/store')
    writeToken('reader-2|s2')
    paymentsStore.readSession()
    expect({ held, after: onWay(), kept: record() !== null }).toEqual({
      held: true,
      after: false,
      kept: true,
    })
  })

  it("a record is never bound to a session this run did not make: written with no reader, and its run's reader binds it only while signed in here", async () => {
    // Another tab has reader 2 signed in when this tab's tip opens.
    const tab = await page('reader-2')
    tab.firstTipWriter.set(opening())
    const atCreation = (JSON.parse(record()!) as { user: unknown }).user
    // This run's own sign-in is reader 1's, but reader 2 is the session
    // here: no binding.
    tab.firstTipWriter.accountOpened('run-1', 'reader-1', 'cred-1')
    const mismatched = JSON.parse(record()!) as {
      user: unknown
      credentialId?: unknown
    }
    const asReader2 = await page('reader-2')
    expect({
      atCreation,
      mismatched: {
        user: mismatched.user,
        credentialId: mismatched.credentialId,
      },
      reader2: asReader2.firstTip.get().phase,
    }).toEqual({
      atCreation: null,
      mismatched: { user: null, credentialId: undefined },
      reader2: 'idle',
    })
  })

  it('a tab closed while its account opened, before its grant left: the next tab says not sent, nothing "on its way", and offers "Tip $1" (the grant, then the tip)', async () => {
    // Tab 1: pressed signed out; its account opened and signed in; closed
    // before its grant's request left. Closing does not stop the account.
    const tab1 = await page()
    tab1.firstTipWriter.set(opening())
    await signIn(tab1, 'reader-1')
    tab1.firstTipWriter.accountOpened('run-1', 'reader-1', 'cred-1')
    // The next tab, signed in as that reader.
    const next = await page('reader-1')
    expect({
      said: next.firstTip.get(),
      onWay: onWay(),
      tipOffered: document.documentElement.hasAttribute(next.GIFT_UNASKED_ATTR),
      passkeyKept: next.firstTipWriter.unaskedCredential(),
    }).toEqual({
      said: NOT_SENT,
      onWay: false,
      tipOffered: true,
      passkeyKept: { credentialId: 'cred-1', user: 'reader-1' },
    })
  })

  it('a tab closed after its grant left: the next tab says not sent and "on its way"; once the gift lands the ordinary press tips and the hold ends', async () => {
    const tab1 = await page()
    tab1.firstTipWriter.set(opening())
    await signIn(tab1, 'reader-1')
    tab1.firstTipWriter.accountOpened('run-1', 'reader-1', 'cred-1')
    // Its request left (the services' send), then the tab closed.
    tab1.firstTipWriter.grantAsked('run-1', ...ASKED)
    const next = await page('reader-1')
    const said = next.firstTip.get()
    const onWayAtLoad = onWay()
    const tipOffered = document.documentElement.hasAttribute(
      next.GIFT_UNASKED_ATTR
    )
    // The gift landed: the bar's ordinary press sends a tip.
    next.firstTip.tipSent()
    expect({
      said,
      onWayAtLoad,
      tipOffered,
      afterTip: onWay(),
      record: record(),
    }).toEqual({
      said: NOT_SENT,
      onWayAtLoad: true,
      tipOffered: false,
      afterTip: false,
      record: null,
    })
  })

  describe('the page stopped waiting and said that the tip was not sent', () => {
    const unasked = () =>
      document.documentElement.hasAttribute('data-gift-unasked')
    /** Pressed, the account's passkey signed in, the gift asked for (or
     * not), and the page's limit reached. */
    async function stoppedWaiting(asked = true) {
      const before = await page()
      before.firstTipWriter.set(opening())
      await signIn(before, 'reader-1')
      before.firstTipWriter.accountOpened('run-1', 'reader-1', 'cred-1')
      if (asked) before.firstTipWriter.grantAsked('run-1', ...ASKED)
      vi.advanceTimersByTime(3 * 60_000)
      before.firstTipWriter.set({
        phase: 'refused',
        id: 'run-1',
        articleId: 'a1',
        again: true,
      })
      return before
    }

    it.each([
      ['its gift asked for', true],
      ['its gift not asked for yet', false],
    ])(
      'the bar offers the tip again on this page, %s, until the window of the press ends',
      async (_, asked) => {
        const store = await stoppedWaiting(asked)
        const offered = { tip: unasked(), onWay: onWay() }
        const passkey = store.firstTipWriter.unaskedCredential()
        vi.advanceTimersByTime(store.GIFT_WAIT_MS - 3 * 60_000 - 1)
        const nearEnd = unasked()
        vi.advanceTimersByTime(2)
        expect({
          offered,
          passkey,
          nearEnd,
          after: unasked(),
          record: record(),
        }).toEqual({
          offered: { tip: true, onWay: false },
          passkey: { credentialId: 'cred-1', user: 'reader-1' },
          nearEnd: true,
          after: false,
          record: null,
        })
      }
    )

    describe('its account not open yet: the next start asks for the account first', () => {
      const asksFirst = (store: Awaited<ReturnType<typeof page>>) =>
        store.firstTipWriter.unaskedCredential()?.afterSaved === true

      it('known when the page stopped waiting: here, and after a reload', async () => {
        const before = await page()
        before.firstTipWriter.set(opening())
        await signIn(before, 'reader-1')
        before.firstTipWriter.accountOpened('run-1', 'reader-1', 'cred-1')
        before.firstTipWriter.grantAsked('run-1', ...ASKED)
        vi.advanceTimersByTime(3 * 60_000)
        before.firstTipWriter.accountOpened(
          'run-1',
          'reader-1',
          undefined,
          true
        )
        before.firstTipWriter.set({
          phase: 'refused',
          id: 'run-1',
          articleId: 'a1',
          again: true,
        })
        const here = asksFirst(before)
        const after = await page('reader-1')
        expect({
          here,
          reloaded: asksFirst(after),
          passkey: after.firstTipWriter.unaskedCredential()?.credentialId,
        }).toEqual({ here: true, reloaded: true, passkey: 'cred-1' })
      })

      it.each([
        ['on the page that stopped waiting', false],
        ['after a reload', true],
      ])(
        'told by the server %s, for as long as it says so',
        async (_, load) => {
          let store = await stoppedWaiting()
          if (load) store = await page('reader-1')
          const before = asksFirst(store)
          const word = { user: 'reader-1', credentialId: 'cred-1' }
          store.firstTipWriter.startAgain({ ...word, unopened: true }, 'gift')
          const told = asksFirst(store)
          // It opened since, and its gift never came.
          store.firstTipWriter.startAgain(word, 'gift')
          expect({ before, told, open: asksFirst(store) }).toEqual({
            before: false,
            told: true,
            open: false,
          })
        }
      )
    })

    it('a reload offers it too, and does not say a second time that it was not sent', async () => {
      await stoppedWaiting()
      vi.advanceTimersByTime(60_000)
      const after = await page('reader-1')
      const first = { state: after.firstTip.get().phase, tip: unasked() }
      vi.advanceTimersByTime(after.GIFT_WAIT_MS - 4 * 60_000 + 1)
      expect({ first, after: unasked(), record: record() }).toEqual({
        first: { state: 'idle', tip: true },
        after: false,
        record: null,
      })
    })

    it('once a tip was sent, nothing of it is left, and a reload says nothing', async () => {
      const store = await stoppedWaiting()
      store.firstTip.tipSent()
      const here = { tip: unasked(), record: record() }
      const after = await page('reader-1')
      expect({
        here,
        reloaded: { state: after.firstTip.get().phase, tip: unasked() },
      }).toEqual({
        here: { tip: false, record: null },
        reloaded: { state: 'idle', tip: false },
      })
    })

    it('the same tip tried again keeps the time of the first press', async () => {
      const store = await stoppedWaiting()
      const first = JSON.parse(record()!) as { at: number }
      vi.advanceTimersByTime(60_000)
      store.firstTipWriter.set(opening('run-2'))
      const second = JSON.parse(record()!) as { at: number; again?: true }
      expect({ at: second.at, again: second.again }).toEqual({
        at: first.at,
        again: undefined,
      })
    })

    it('tried again, and stopped past the window of the first press: nothing is offered', async () => {
      const store = await stoppedWaiting()
      vi.advanceTimersByTime(6 * 60_000)
      store.firstTipWriter.set(opening('run-2'))
      store.firstTipWriter.accountOpened('run-2', 'reader-1', 'cred-1')
      vi.advanceTimersByTime(2 * 60_000)
      store.firstTipWriter.set({
        phase: 'refused',
        id: 'run-2',
        articleId: 'a1',
        again: true,
      })
      expect({ tip: unasked(), record: record() }).toEqual({
        tip: false,
        record: null,
      })
    })

    it('another reader is offered nothing, on this page and after a reload', async () => {
      await stoppedWaiting()
      const { paymentsStore } = await import('@/lib/payments/store')
      writeToken('reader-2|s2')
      paymentsStore.readSession()
      const here = unasked()
      const after = await page('reader-2')
      expect({
        here,
        reloaded: { state: after.firstTip.get().phase, tip: unasked() },
        record: record(),
      }).toEqual({
        here: false,
        reloaded: { state: 'idle', tip: false },
        record: null,
      })
    })

    it('an end that the server decided offers nothing again', async () => {
      const store = await stoppedWaiting()
      store.firstTipWriter.set(opening('run-2'))
      store.firstTipWriter.set({
        phase: 'refused',
        id: 'run-2',
        articleId: 'a1',
      })
      expect({ tip: unasked(), record: record() }).toEqual({
        tip: false,
        record: null,
      })
    })
  })

  describe('the request its grant named the tip by', () => {
    /** What this page's next press of the same tip goes under. */
    const nextPress = async (session: string, over: object = {}) => {
      const { leftTips } = await import('@/lib/payments/leftTips')
      return leftTips.find(session, {
        articleId: 'a1',
        amountCents: 100,
        highlight: null,
        ...over,
      })
    }

    it('is what the next press of the same tip goes under after a reload, as old as it is', async () => {
      const made = Date.now()
      ASKED[1].madeAt.wall = made
      await pressedAndAsked()
      await page('reader-1')
      expect(await nextPress('reader-1|s1')).toEqual({
        requestId: 'request-1',
        articleId: 'a1',
        amountCents: 100,
        highlight: null,
        madeAt: { steady: null, wall: made },
        // One that names no press: its id stands for the first one.
        names: [],
        first: 'request-1',
      })
      expect(await nextPress('reader-1|s1', { amountCents: 200 })).toBeNull()
      expect(await nextPress('reader-1|s2')).toBeNull()
    })

    it('its press, the ones before it and the other id come with it', async () => {
      const [user, request] = ASKED
      const press = { id: 'press-2', names: ['press-1'], first: 'press-1' }
      const before = await page()
      before.firstTipWriter.set(opening())
      await signIn(before, 'reader-1')
      before.firstTipWriter.accountOpened('run-1', 'reader-1')
      before.firstTipWriter.grantAsked('run-1', user, {
        ...request,
        madeAt: { steady: 0, wall: Date.now() },
        press,
        replaces: 'request-0',
      })
      await page('reader-1')
      expect(await nextPress('reader-1|s1')).toMatchObject({
        requestId: 'request-1',
        replaces: 'request-0',
        names: ['press-2', 'press-1'],
        first: 'press-1',
      })
    })

    it('a line keeps its place', async () => {
      const passage = { text: 'A line.', startOffset: 10, endOffset: 17 }
      ASKED[1].madeAt.wall = Date.now()
      const before = await page()
      before.firstTipWriter.set({ ...opening(), passage })
      await signIn(before, 'reader-1')
      before.firstTipWriter.accountOpened('run-1', 'reader-1')
      before.firstTipWriter.grantAsked('run-1', ...ASKED)
      await page('reader-1')
      expect(await nextPress('reader-1|s1')).toBeNull()
      expect(
        (await nextPress('reader-1|s1', { highlight: passage }))?.requestId
      ).toBe('request-1')
    })

    it('the page stopped waiting, then a reload: still that request, and none once its tip was sent', async () => {
      ASKED[1].madeAt.wall = Date.now()
      const before = await page()
      before.firstTipWriter.set(opening())
      await signIn(before, 'reader-1')
      before.firstTipWriter.accountOpened('run-1', 'reader-1', 'cred-1')
      const leave = before.firstTipWriter.grantAsked('run-1', ...ASKED)
      vi.advanceTimersByTime(2 * 60_000)
      leave()
      before.firstTipWriter.set({
        phase: 'refused',
        id: 'run-1',
        articleId: 'a1',
        again: true,
      })
      await page('reader-1')
      expect((await nextPress('reader-1|s1'))?.requestId).toBe('request-1')
      const { leftTips } = await import('@/lib/payments/leftTips')
      leftTips.take('request-1')
      // Another load brings nothing of it back.
      await page('reader-1')
      expect(await nextPress('reader-1|s1')).toBeNull()
    })

    it('another tab still works on it: this tab leaves it alone', async () => {
      ASKED[1].madeAt.wall = Date.now()
      await pressedAndAsked()
      lockHeldElsewhere()
      await page('reader-1')
      expect(await nextPress('reader-1|s1')).toBeNull()
    })

    it.each([
      ['a sign-out', null],
      ['another reader', 'reader-2|s2'],
    ])('%s here keeps nothing of it', async (_name, pair) => {
      ASKED[1].madeAt.wall = Date.now()
      await pressedAndAsked()
      const after = await page('reader-1')
      expect(await nextPress('reader-1|s1')).not.toBeNull()
      const { paymentsStore } = await import('@/lib/payments/store')
      const leave = after.firstTipWriter.grantAsked('run-1', ...ASKED)
      writeToken(pair)
      paymentsStore.readSession()
      // A run that ends after that leaves nothing for them either.
      leave()
      expect(window.localStorage.getItem('qt:first-tip:left')).toBeNull()
    })

    it("held by Quilltip: the hold sends it, and no control's press goes under it, here or after a reload", async () => {
      ASKED[1].madeAt.wall = Date.now()
      const before = await pressedAndAsked()
      const held = { requestId: 'request-1', endsAt: Date.now() + 60_000 }
      const leftBefore = async () =>
        (await import('@/lib/payments/leftTips')).leftTips.leave(
          'reader-1|s1',
          ASKED[1]
        )
      await leftBefore()
      before.firstTipWriter.heldTip('run-1', held)
      expect(await nextPress('reader-1|s1')).toBeNull()
      await page('reader-1')
      expect(await nextPress('reader-1|s1')).toBeNull()
      // The page lost the hold's answer, and learns of it from the grant.
      await leftBefore()
      before.firstTipWriter.followHeld('run-1', 'reader-1', held, true)
      expect(await nextPress('reader-1|s1')).toBeNull()
    })
  })

  it('another reader signed in here is told nothing of it', async () => {
    await pressedAndAsked('reader-1')
    const after = await page('reader-2')
    expect({
      state: after.firstTip.get().phase,
      held: onWay(),
      record: record(),
    }).toEqual({ state: 'idle', held: false, record: null })
  })

  it('a sign-out on the reloaded page ends "on its way": the next reader is told nothing', async () => {
    await pressedAndAsked('reader-1')
    const after = await page('reader-1')
    const held = onWay()
    const { paymentsStore } = await import('@/lib/payments/store')
    writeToken(null)
    paymentsStore.readSession()
    expect({ held, afterSignOut: onWay(), record: record() }).toEqual({
      held: true,
      afterSignOut: false,
      record: null,
    })
    void after
  })

  it('a first tip that ended on its page leaves nothing for the next one', async () => {
    const before = await pressedAndAsked()
    before.firstTipWriter.set({
      phase: 'refused',
      id: 'run-1',
      articleId: 'a1',
    })
    const after = await page('reader-1')
    expect({ state: after.firstTip.get().phase, held: onWay() }).toEqual({
      state: 'idle',
      held: false,
    })
  })

  it('a tip sent after the reload ends the wait', async () => {
    await pressedAndAsked()
    const after = await page('reader-1')
    const held = onWay()
    after.firstTip.tipSent()
    expect({ held, after: onWay() }).toEqual({ held: true, after: false })
  })
})

describe(
  'a reload while Quilltip holds the first tip',
  { timeout: 30_000 },
  () => {
    const ABOUT = { amount: '$1', writer: 'Deniz Kaya', title: null }
    const LIFE = 600_000
    const NO_ANSWER = Symbol('no answer')
    type Reply = unknown | typeof NO_ANSWER

    /** The server as the reloaded page reads it: answers per function, in
     * order (the last one repeats), every call kept. */
    function server(answers: Record<string, Reply[]>) {
      const calls: string[] = []
      const queues = new Map(
        Object.entries(answers).map(([k, v]) => [k, [...v]])
      )
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init: { body: string }) => {
          const { path } = JSON.parse(init.body) as { path: string }
          calls.push(path)
          const queue = queues.get(path) ?? [NO_ANSWER]
          const value = queue.length > 1 ? queue.shift() : queue[0]
          if (value === NO_ANSWER) throw new Error('offline')
          return {
            ok: true,
            status: 200,
            json: async () => ({ status: 'success', value }),
            text: async () => '',
          }
        })
      )
      return calls
    }
    const flushAll = async () => {
      for (let i = 0; i < 30; i++) await Promise.resolve()
    }

    /** The press, its account, its grant's send and its signed hold; then
     * the page goes away. */
    async function pressedAndHeld(user = 'reader-1', lifeMs = LIFE) {
      const before = await page()
      before.firstTipWriter.set({ ...opening(), about: ABOUT })
      await signIn(before, user)
      before.firstTipWriter.accountOpened('run-1', user)
      before.firstTipWriter.grantAsked('run-1', ...ASKED)
      before.firstTipWriter.heldTip('run-1', {
        requestId: 'req-1',
        endsAt: Date.now() + lifeMs,
      })
      return before
    }

    /** The reloaded page, every state it says kept, and its notices. */
    async function reloaded(user = 'reader-1') {
      const after = await page(user)
      const said: string[] = []
      const words = () => {
        const s = after.firstTip.get()
        said.push(
          s.phase === 'opening'
            ? `${s.words ?? 'Sending'}: ${s.detail}`
            : s.phase === 'refused'
              ? 'not sent'
              : s.phase
        )
      }
      words()
      after.firstTip.subscribe(words)
      const { toastStore } = await import('@/system/toast')
      await flushAll()
      return {
        after,
        said,
        toasts: () => toastStore.get().map((t) => t.title),
        step: async (ms: number) => {
          await vi.advanceTimersByTimeAsync(ms)
          await flushAll()
        },
      }
    }

    afterEach(() => vi.unstubAllGlobals())

    it('the 45-second opening timeout follows a recorded hold instead of declaring it unsent', async () => {
      const tab = await pressedAndHeld()
      const calls = server({
        'firstTips:state': [
          { holdId: 'h1', status: 'held' },
          { holdId: 'h1', status: 'accepted' },
        ],
      })
      const phases: string[] = []
      tab.firstTip.subscribe(() => phases.push(tab.firstTip.get().phase))
      await vi.advanceTimersByTimeAsync(45_001)
      await flushAll()
      expect(calls).toContain('firstTips:state')
      expect(tab.firstTip.get().phase).toBe('opening')
      await vi.advanceTimersByTimeAsync(10_000)
      await flushAll()
      expect(phases).not.toContain('refused')
      expect(tab.firstTip.get().phase).toBe('idle')
      expect(record()).toBeNull()
    })

    it('held, then accepted with no page: "still on its way" with no press, then sent; never "not sent"', async () => {
      await pressedAndHeld()
      const calls = server({
        'firstTips:state': [
          { holdId: 'h1', status: 'held' },
          { holdId: 'h1', status: 'held' },
          { holdId: 'h1', status: 'accepted' },
        ],
      })
      const r = await reloaded()
      const atLoad = r.after.firstTip.get()
      await r.step(10_000)
      expect({
        atLoad: atLoad.phase === 'opening' ? atLoad.detail : atLoad.phase,
        said: [...new Set(r.said)],
        end: r.after.firstTip.get().phase,
        record: record(),
        toasts: r.toasts(),
        calls: [...new Set(calls)],
      }).toEqual({
        atLoad: 'Your first tip is still on its way.',
        said: ['Sending: Your first tip is still on its way.', 'idle'],
        end: 'idle',
        record: null,
        toasts: ['Sent $1 to Deniz Kaya.'],
        calls: ['firstTips:state'],
      })
    })

    it.each(['state', 'release'] as const)(
      'a closed receipt at %s never promises no charge on reload',
      async (method) => {
        await pressedAndHeld()
        const closed = { status: 'failed', failure: 'TAB_NOT_ACCEPTED' }
        const calls = server({
          'firstTips:state': [
            method === 'state' ? closed : { holdId: 'h1', status: 'unsigned' },
          ],
          'firstTips:release': [closed],
        })
        const r = await reloaded()
        expect(r.said).toEqual(['idle'])
        expect(r.toasts()).toEqual(['Your first tip did not complete.'])
        expect(record()).toBeNull()
        expect(calls).toEqual(
          method === 'state'
            ? ['firstTips:state']
            : ['firstTips:state', 'firstTips:release']
        )
      }
    )

    it('accepted before the reload: sent at once, nothing else said', async () => {
      await pressedAndHeld()
      server({ 'firstTips:state': [{ holdId: 'h1', status: 'accepted' }] })
      const r = await reloaded()
      expect({
        said: r.said,
        record: record(),
        toasts: r.toasts(),
        onWay: onWay(),
      }).toEqual({
        said: ['idle'],
        record: null,
        toasts: ['Sent $1 to Deniz Kaya.'],
        onWay: false,
      })
    })

    it('failed: today\'s "not sent", which is then true, with "on its way" for the practice money', async () => {
      await pressedAndHeld()
      server({
        'firstTips:state': [
          { holdId: 'h1', status: 'failed', failure: 'SPONSOR_EXPIRED' },
        ],
      })
      const r = await reloaded()
      expect({
        said: r.said,
        state: r.after.firstTip.get(),
        onWay: onWay(),
        toasts: r.toasts(),
      }).toEqual({
        said: ['not sent'],
        state: { ...NOT_SENT, about: ABOUT },
        onWay: true,
        toasts: [],
      })
    })

    it('no answer: "Checking" with no press and no claim either way; an answer later is followed', async () => {
      await pressedAndHeld()
      server({
        'firstTips:state': [
          NO_ANSWER,
          NO_ANSWER,
          { holdId: 'h1', status: 'held' },
          { holdId: 'h1', status: 'accepted' },
        ],
      })
      const r = await reloaded()
      const atLoad = [...r.said]
      await r.step(3_000)
      const stillChecking = r.after.firstTip.get()
      await r.step(6_000)
      expect({
        atLoad,
        stillChecking:
          stillChecking.phase === 'opening' ? stillChecking.words : null,
        said: [...new Set(r.said)],
        toasts: r.toasts(),
      }).toEqual({
        atLoad: ['Checking: Your first tip'],
        stillChecking: 'Checking',
        said: [
          'Checking: Your first tip',
          'Sending: Your first tip is still on its way.',
          'idle',
        ],
        toasts: ['Sent $1 to Deniz Kaya.'],
      })
    })

    // A server that cannot tell the end of a tip yet says so with a word of
    // its own (`not-yet`). A page that does not know the word goes on checking,
    // as with no row.
    describe.each(['state', 'release'] as const)(
      'a word this page does not know, from %s',
      (method) => {
        /** All that one reloaded page says and asks for 15 minutes, then once
         * the tip was accepted. */
        async function watched(answer: Reply) {
          await pressedAndHeld()
          const answers = (last: Reply) => ({
            'firstTips:state': [
              method === 'state' ? last : { holdId: 'h1', status: 'unsigned' },
            ],
            'firstTips:release': [last],
          })
          const calls = server(answers(answer))
          const r = await reloaded()
          await r.step(15 * 60_000)
          const checking = {
            said: [...r.said],
            calls: [...calls],
            state: r.after.firstTip.get(),
            kept: record() !== null,
            toasts: r.toasts(),
          }
          server(answers({ status: 'accepted' }))
          await r.step(30_000)
          return { checking, toasts: r.toasts(), record: record() }
        }

        it.each(['not-yet', 'a-later-word'])(
          '"%s": checking, with no press and no "not sent", then sent',
          async (status) => {
            const seen = await watched({ status })
            expect(seen.checking.state).toMatchObject({
              phase: 'opening',
              words: 'Checking',
            })
            expect(seen.checking.said).not.toContain('not sent')
            expect(
              seen.checking.said.every((s) => s.startsWith('Checking'))
            ).toBe(true)
            expect(seen.checking.kept).toBe(true)
            expect(seen.checking.toasts).toEqual([])
            expect(seen.toasts).toEqual(['Sent $1 to Deniz Kaya.'])
            expect(seen.record).toBeNull()
            window.localStorage.clear()
            expect(seen).toEqual(await watched(null))
          }
        )
      }
    )

    // The server's data was put back to a copy: it can never tell.
    describe('a server that lost sight of the tip ("not-here")', () => {
      const lost = { phase: 'refused', id: 'run-1', lost: true }
      const noEnd = { 'firstTips:state': [{ status: 'not-here' }] }

      it.each(['state', 'release'] as const)(
        'from %s: the page says once that nobody can tell, and asks no more',
        async (method) => {
          await pressedAndHeld()
          const calls = server(
            method === 'state'
              ? noEnd
              : {
                  'firstTips:state': [{ holdId: 'h1', status: 'unsigned' }],
                  'firstTips:release': [{ status: 'not-here' }],
                }
          )
          const r = await reloaded()
          await r.step(15 * 60_000)
          expect(r.after.firstTip.get()).toMatchObject(lost)
          expect(r.toasts()).toEqual([])
          const asked = ['firstTips:state', 'firstTips:release']
          expect(calls).toEqual(method === 'state' ? asked.slice(0, 1) : asked)
        }
      )

      it('six hours after the press, too: the page says it, and forgets the tip', async () => {
        await pressedAndHeld()
        vi.setSystemTime(Date.now() + 6 * 3_600_000)
        server(noEnd)
        const r = await reloaded()
        expect(r.after.firstTip.get()).toMatchObject(lost)
        expect(record()).toBeNull()
        expect(r.toasts()).toEqual([])
      })

      it('after "not-yet", the word of a server that is not back: checking first', async () => {
        await pressedAndHeld()
        server({ 'firstTips:state': [{ status: 'not-yet' }] })
        const r = await reloaded()
        await r.step(60_000)
        expect(r.after.firstTip.get()).toMatchObject({ words: 'Checking' })
        server(noEnd)
        await r.step(3_001)
        expect(r.after.firstTip.get()).toMatchObject(lost)
      })
    })

    it('an outage longer than the hold keeps checking until a receipt arrives', async () => {
      await pressedAndHeld()
      server({ 'firstTips:state': [NO_ANSWER] })
      const r = await reloaded()
      await r.step(605_000)
      expect(r.after.firstTip.get()).toMatchObject({
        phase: 'opening',
        words: 'Checking',
        // Its own tip, by its request: never counted as an earlier one.
        requestId: 'req-1',
      })
      expect(record()).not.toBeNull()
      expect(r.toasts()).toEqual([])
      server({ 'firstTips:state': [{ status: 'accepted' }] })
      await r.step(30_000)
      expect(r.toasts()).toEqual(['Sent $1 to Deniz Kaya.'])
      expect(record()).toBeNull()
    })

    it("still held past its life on the page's count: read on, never \"not sent\" by the page's count; the server's end decides", async () => {
      await pressedAndHeld()
      server({ 'firstTips:state': [{ holdId: 'h1', status: 'held' }] })
      const r = await reloaded()
      await r.step(LIFE + r.after.HELD_END_MARGIN_MS + 5_000)
      const pastCount = [...new Set(r.said)]
      // The server's own end of the hold.
      server({
        'firstTips:state': [
          { holdId: 'h1', status: 'failed', failure: 'HOLD_EXPIRED' },
        ],
      })
      await r.step(3_000)
      expect({ pastCount, end: r.said.at(-1) }).toEqual({
        pastCount: ['Sending: Your first tip is still on its way.'],
        end: 'not sent',
      })
    })

    it('keeps three seconds between reads in the extra minute after the hold expires', async () => {
      await pressedAndHeld()
      const calls = server({
        'firstTips:state': [{ holdId: 'h1', status: 'held' }],
      })
      const r = await reloaded()
      // The first regular read after the five-second margin is at 606 s.
      await r.step(LIFE + 6_000)
      const reads = calls.length
      await r.step(2_999)
      expect(calls).toHaveLength(reads)
      await r.step(1)
      expect(calls).toHaveLength(reads + 1)
    })

    it('still held after the extra minute keeps the press blocked and checks less often', async () => {
      await pressedAndHeld()
      const calls = server({
        'firstTips:state': [{ holdId: 'h1', status: 'held' }],
      })
      const r = await reloaded()
      await r.step(
        LIFE + r.after.HELD_END_MARGIN_MS + r.after.HELD_PAST_READ_MS
      )
      expect(r.after.firstTip.get()).toMatchObject({
        phase: 'opening',
        words: 'Checking',
      })
      expect(record()).not.toBeNull()
      const reads = calls.length
      await r.step(29_999)
      expect(calls).toHaveLength(reads)
      await r.step(1)
      expect(calls).toHaveLength(reads + 1)
    })

    it.each([11, -1])(
      'the device clock moves %i minutes before reload: read the hold and follow its acceptance',
      async (minutes) => {
        await pressedAndHeld()
        vi.setSystemTime(Date.now() + minutes * 60_000)
        const calls = server({
          'firstTips:state': [
            { holdId: 'h1', status: 'held' },
            { holdId: 'h1', status: 'accepted' },
          ],
        })
        const r = await reloaded()
        expect(calls).toEqual(['firstTips:state'])
        expect(r.said).toEqual(['Sending: Your first tip is still on its way.'])
        await r.step(3_000)
        expect(r.said).toEqual([
          'Sending: Your first tip is still on its way.',
          'idle',
        ])
        expect(r.toasts()).toEqual(['Sent $1 to Deniz Kaya.'])
        expect(record()).toBeNull()
      }
    )

    it.each([-1, 10, 30])(
      'a %i minute clock change invalidating the saved times allows one full hold without server timing',
      async (minutes) => {
        await pressedAndHeld('reader-1', minutes < 0 ? 30_000 : LIFE)
        vi.setSystemTime(Date.now() + minutes * 60_000)
        server({ 'firstTips:state': [{ status: 'held' }] })
        const r = await reloaded()
        await r.step(LIFE + 64_999)
        expect(r.after.firstTip.get().phase).toBe('opening')
        await r.step(1)
        expect(r.after.firstTip.get()).toMatchObject({
          phase: 'opening',
          words: 'Checking',
        })
        expect(record()).not.toBeNull()
        expect(r.toasts()).toEqual([])
      }
    )

    it('a seven-minute jump leaves one apparent minute but the hold survives a 90-second outage', async () => {
      await pressedAndHeld()
      const offline = server({ 'firstTips:state': [NO_ANSWER] })
      closePage(120_000)
      vi.setSystemTime(Date.now() + 7 * 60_000)
      expect(offline).toEqual([])
      const r = await reloaded()
      await r.step(65_001)
      expect(r.said.at(-1)).toBe('Checking: Your first tip')
      expect(record()).not.toBeNull()
      await r.step(24_998)
      expect(offline).toHaveLength(30)
      expect(r.said.at(-1)).toBe('Checking: Your first tip')

      // At 90 seconds the server has 390 of its original 480 seconds left.
      server({ 'firstTips:state': [{ status: 'held', lifeMs: 390_000 }] })
      await r.step(1)
      expect(r.said.at(-1)).toBe('Sending: Your first tip is still on its way.')
      await r.step(29_999)
      expect(r.toasts()).toEqual([])
      expect(record()).not.toBeNull()
      server({ 'firstTips:state': [{ status: 'accepted' }] })
      await r.step(1)
      expect(r.said.at(-1)).toBe('idle')
      expect(r.toasts()).toEqual(['Sent $1 to Deniz Kaya.'])
      expect(record()).toBeNull()
    })

    it.each([11, 15, 30])(
      'a %i minute jump before reload still gets the receipt two minutes later',
      async (minutes) => {
        await pressedAndHeld()
        vi.setSystemTime(Date.now() + minutes * 60_000)
        const calls = server({
          'firstTips:state': [{ status: 'held', lifeMs: 480_000 }],
        })
        const r = await reloaded()
        await r.step(119_999)
        expect(calls).toHaveLength(40)
        expect(r.after.firstTip.get().phase).toBe('opening')
        expect(record()).not.toBeNull()
        expect(r.toasts()).toEqual([])
        server({ 'firstTips:state': [{ status: 'accepted' }] })
        await r.step(1)
        expect(r.said.at(-1)).toBe('idle')
        expect(r.toasts()).toEqual(['Sent $1 to Deniz Kaya.'])
        expect(record()).toBeNull()
      }
    )

    it.each([
      { lifeMs: -1_000, deadline: 65_000 },
      { lifeMs: 2 * LIFE, deadline: LIFE + 65_000 },
    ])('bounds a reported life of $lifeMs ms', async ({ lifeMs, deadline }) => {
      await pressedAndHeld()
      server({ 'firstTips:state': [{ status: 'held', lifeMs }] })
      const r = await reloaded()
      await r.step(deadline - 1)
      expect(r.after.firstTip.get().phase).toBe('opening')
      await r.step(1)
      expect(r.after.firstTip.get()).toMatchObject({
        phase: 'opening',
        words: 'Checking',
      })
      expect(record()).not.toBeNull()
      expect(r.toasts()).toEqual([])
    })

    it('uses the first remaining life once and keeps polling every three seconds across its end', async () => {
      await pressedAndHeld()
      vi.setSystemTime(Date.now() + 30 * 60_000)
      const calls = server({
        'firstTips:state': [{ status: 'held', lifeMs: 480_000 }],
      })
      const r = await reloaded()
      await r.step(485_999)
      expect(calls).toHaveLength(162)
      await r.step(1)
      expect(calls).toHaveLength(163)
      await r.step(59_000)
      expect(r.after.firstTip.get()).toMatchObject({
        phase: 'opening',
        words: 'Checking',
      })
      expect(record()).not.toBeNull()
      expect(r.toasts()).toEqual([])
    })

    it('waits for a fresh session token after a forward jump without sending the expired one', async () => {
      await pressedAndHeld()
      const sub = 'reader-1|s1'
      const exp = Date.now() / 1000 + 18 * 60
      const payload = btoa(JSON.stringify({ sub, exp }))
      localStorage.setItem(deploymentKey(), `x.${payload}.y`)
      vi.setSystemTime(Date.now() + 30 * 60_000)
      const calls = server({ 'firstTips:state': [{ status: 'accepted' }] })
      vi.resetModules()
      const { firstTip } = await import('@/shell/firstTip')
      await vi.advanceTimersByTimeAsync(90_000)
      expect(calls).toEqual([])
      expect(firstTip.get()).toMatchObject({
        phase: 'opening',
        words: 'Checking',
      })
      expect(record()).not.toBeNull()
      // Simulate the provider storing a replacement for the same reader.
      writeToken(sub)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(calls).toEqual(['firstTips:state'])
      expect(firstTip.get().phase).toBe('idle')
      expect(record()).toBeNull()
    })

    it('waits through missing answers after a clock jump and counts from the first usable life', async () => {
      await pressedAndHeld()
      vi.setSystemTime(Date.now() + 30 * 60_000)
      server({ 'firstTips:state': [NO_ANSWER] })
      const r = await reloaded()
      await r.step(90_000)
      expect(r.said.at(-1)).toBe('Checking: Your first tip')
      server({
        'firstTips:state': [
          { status: 'held' },
          { status: 'held', lifeMs: NaN },
          { status: 'held', lifeMs: 1_000 },
        ],
      })
      // First usable life at 99 s, plus 1 s of life and 65 s of margin and reads.
      await r.step(74_999)
      expect(r.after.firstTip.get().phase).toBe('opening')
      await r.step(1)
      expect(r.after.firstTip.get()).toMatchObject({
        phase: 'opening',
        words: 'Checking',
      })
      expect(record()).not.toBeNull()
      expect(r.toasts()).toEqual([])
    })

    it.each([
      { offset: 30, steady: false, failure: 'HOLD_RELEASED' },
      { offset: 30, steady: true, failure: 'HOLD_RELEASED' },
      { offset: 30, steady: false, failure: 'HOLD_OFF' },
    ])(
      'a fresh $failure with a device $offset minutes ahead (steady: $steady) is announced',
      async ({ offset, steady, failure }) => {
        const now = Date.now()
        if (steady) vi.setSystemTime(now + offset * 60_000)
        await pressedAndHeld()
        vi.setSystemTime(now + (offset + 1) * 60_000)
        server({
          'firstTips:state': [
            { status: 'failed', failure, expiresAt: now + LIFE, expiredMs: 0 },
          ],
        })
        const r = await reloaded()
        expect(r.said).toEqual(['not sent'])
        expect(r.toasts()).toEqual([])
      }
    )

    it('silently drops a failure 25 minutes past expiry on a device 30 minutes behind', async () => {
      await pressedAndHeld()
      const expiresAt = Date.now() + LIFE
      const expiredMs = 25 * 60_000
      vi.setSystemTime(expiresAt + expiredMs - 30 * 60_000)
      server({
        'firstTips:state': [{ status: 'failed', expiresAt, expiredMs }],
      })
      const r = await reloaded()
      expect(r.said).toEqual(['idle'])
      expect(r.toasts()).toEqual([])
      expect(record()).toBeNull()
    })

    it.each([
      { minutes: 1, end: 'not sent' },
      { minutes: 10, end: 'not sent' },
      { minutes: 2 * 24 * 60, end: 'idle' },
    ])(
      'a failed hold that expired $minutes minutes before reload: $end',
      async ({ minutes, end }) => {
        await pressedAndHeld()
        const expiresAt = Date.now() + LIFE
        vi.setSystemTime(expiresAt + minutes * 60_000)
        const calls = server({
          'firstTips:state': [
            { status: 'failed', expiresAt, expiredMs: minutes * 60_000 },
          ],
        })
        const r = await reloaded()
        expect(calls).toEqual(['firstTips:state'])
        expect(r.said).toEqual([end])
        expect(r.toasts()).toEqual([])
        expect(record()).toBeNull()
      }
    )

    it('the device clock set forward during the wait: no "not sent" while the server holds it, and the receipt when it is accepted', async () => {
      await pressedAndHeld()
      server({ 'firstTips:state': [{ holdId: 'h1', status: 'held' }] })
      const r = await reloaded()
      await r.step(3_000)
      vi.setSystemTime(Date.now() + 11 * 60_000)
      await r.step(3_000)
      await r.step(3_000)
      const afterJump = r.after.firstTip.get()
      server({ 'firstTips:state': [{ holdId: 'h1', status: 'accepted' }] })
      await r.step(3_000)
      expect({
        afterJump: afterJump.phase === 'opening' ? afterJump.detail : 'x',
        said: [...new Set(r.said)],
        toasts: r.toasts(),
      }).toEqual({
        afterJump: 'Your first tip is still on its way.',
        said: ['Sending: Your first tip is still on its way.', 'idle'],
        toasts: ['Sent $1 to Deniz Kaya.'],
      })
    })

    it("a record whose hold ends far ahead (the pressing page's clock ran fast): the page slows down after a full hold", async () => {
      const before = await page()
      before.firstTipWriter.set({ ...opening(), about: ABOUT })
      await signIn(before, 'reader-1')
      before.firstTipWriter.accountOpened('run-1', 'reader-1')
      before.firstTipWriter.grantAsked('run-1', ...ASKED)
      before.firstTipWriter.heldTip('run-1', {
        requestId: 'req-1',
        endsAt: Date.now() + 60 * 60_000,
      })
      server({ 'firstTips:state': [NO_ANSWER] })
      const r = await reloaded()
      await r.step(604_999)
      expect(r.said.at(-1)).toBe('Checking: Your first tip')
      expect(record()).not.toBeNull()
      await r.step(1)
      expect(r.toasts()).toEqual([])
      expect(r.after.firstTip.get()).toMatchObject({
        phase: 'opening',
        words: 'Checking',
      })
      expect(record()).not.toBeNull()
    })

    it('the device clock set forward while the server does not answer: still checking, with no press, and the answer is followed', async () => {
      await pressedAndHeld()
      server({ 'firstTips:state': [NO_ANSWER] })
      const r = await reloaded()
      await r.step(3_000)
      vi.setSystemTime(Date.now() + 11 * 60_000)
      await r.step(3_000)
      await r.step(3_000)
      const afterJump = r.after.firstTip.get()
      server({ 'firstTips:state': [{ holdId: 'h1', status: 'accepted' }] })
      await r.step(3_000)
      expect({
        afterJump: afterJump.phase === 'opening' ? afterJump.words : 'x',
        said: [...new Set(r.said)],
        toasts: r.toasts(),
      }).toEqual({
        afterJump: 'Checking',
        said: ['Checking: Your first tip', 'idle'],
        toasts: ['Sent $1 to Deniz Kaya.'],
      })
    })

    it('a reload while the signature is on its way (the hold answered, its sign not yet): the page reads the server, and one tip is sent', async () => {
      // The press wrote the hold when it answered; the sign then left and
      // the page went away before its answer.
      await pressedAndHeld()
      const calls = server({
        'firstTips:state': [
          { holdId: 'h1', status: 'held' },
          { holdId: 'h1', status: 'accepted' },
        ],
      })
      const r = await reloaded()
      await r.step(3_000)
      expect({
        said: [...new Set(r.said)],
        toasts: r.toasts(),
        calls: [...new Set(calls)],
        record: record(),
      }).toEqual({
        said: ['Sending: Your first tip is still on its way.', 'idle'],
        toasts: ['Sent $1 to Deniz Kaya.'],
        calls: ['firstTips:state'],
        record: null,
      })
      // The sign never reached the server: let go, and "not sent" is true.
      window.localStorage.clear()
      await pressedAndHeld()
      const lost = server({
        'firstTips:state': [{ holdId: 'h1', status: 'unsigned' }],
        'firstTips:release': [{ status: 'failed' }],
      })
      const s = await reloaded()
      expect({ calls: lost, end: s.said.at(-1) }).toEqual({
        calls: ['firstTips:state', 'firstTips:release'],
        end: 'not sent',
      })
    })

    it('a hold let go unsigned leaves the record: a reload reads nothing and says what it said before holds', async () => {
      await pressedAndHeld()
      const before = await import('@/shell/firstTip')
      before.firstTipWriter.heldTip('run-1', null)
      expect(JSON.parse(record() ?? '{}').held).toBeUndefined()
      const calls = server({ 'firstTips:state': [{ status: 'held' }] })
      const r = await reloaded()
      expect({ calls, said: r.said }).toEqual({
        calls: [],
        said: ['not sent'],
      })
    })

    it('a token that names another reader than the page reads (another tab signed in between): it is not sent', async () => {
      await pressedAndHeld()
      const calls = server({
        'firstTips:state': [{ holdId: 'h1', status: 'accepted' }],
      })
      const { jwt } = await import('../payments/sessionToken')
      vi.doMock('@/components/newcomer/live/storedToken', () => ({
        sessionToken: () => jwt('reader-2|s2'),
      }))
      try {
        const r = await reloaded()
        await r.step(3_000)
        expect({ calls, toasts: r.toasts() }).toEqual({
          calls: [],
          toasts: [],
        })
      } finally {
        vi.doUnmock('@/components/newcomer/live/storedToken')
      }
    })

    it('a hold still unsigned is let go first: "not sent" once released, sent when Quilltip accepted it first', async () => {
      await pressedAndHeld()
      const calls = server({
        'firstTips:state': [{ holdId: 'h1', status: 'unsigned' }],
        'firstTips:release': [{ status: 'failed' }],
      })
      const r = await reloaded()
      expect({ calls, end: r.said.at(-1) }).toEqual({
        calls: ['firstTips:state', 'firstTips:release'],
        end: 'not sent',
      })
      window.localStorage.clear()
      await pressedAndHeld()
      server({
        'firstTips:state': [{ holdId: 'h1', status: 'unsigned' }],
        'firstTips:release': [{ status: 'accepted' }],
      })
      const s = await reloaded()
      expect(s.toasts()).toContain('Sent $1 to Deniz Kaya.')
    })

    // The bar asks lib/payments/pressAfterResult.ts whether a press may become
    // a tip: none that began before the held tip had its end, and every one
    // after it, also where the record stays.
    describe('its end, for a press on a tip button beside it', () => {
      type Press = { at: number; stood: string }
      const pressNow = (): Press => ({
        at: Date.now(),
        stood: record() ? `\n${record()}` : '',
      })
      /** The rule as the page that loaded last has it. */
      const rule = async () => {
        const { mayBecomeTip } = await import('@/lib/payments/pressAfterResult')
        return ({ at, stood }: Press) => mayBecomeTip('reader-1', at, stood)
      }
      /** One press that saw the record, and one that began before it said
       * that the tip is held. */
      const during = () => [pressNow(), { ...pressNow(), stood: '' }]

      it.each([
        ['accepted', { status: 'accepted' }, false],
        ['closed', { status: 'failed', failure: 'TAB_NOT_ACCEPTED' }, false],
        ['failed', { status: 'failed', failure: 'SPONSOR_EXPIRED' }, true],
        ['long gone', { status: 'failed', expiredMs: 25 * 60_000 }, false],
        ['known to nobody any more', { status: 'not-here' }, true],
      ])(
        'read by a reloaded page as %s: the next press may, the earlier ones never',
        async (_end, answer, stays) => {
          await pressedAndHeld()
          server({ 'firstTips:state': [{ holdId: 'h1', status: 'held' }] })
          const r = await reloaded()
          const may = await rule()
          const [saw, first] = during()
          expect([may(saw!), may(first!)]).toEqual([false, true])
          server({ 'firstTips:state': [answer] })
          await r.step(3_001)
          expect(r.after.firstTip.get().phase).not.toBe('opening')
          expect(record() !== null).toBe(stays)
          expect([may(saw!), may(first!), may(pressNow())]).toEqual([
            false,
            false,
            true,
          ])
        }
      )

      it.each([
        ['let go unsigned', 'null'],
        ['accepted, as its own page hears', 'followed'],
      ])('%s: the same on that page', async (_end, way) => {
        const { firstTipWriter } = await pressedAndHeld()
        const may = await rule()
        const [saw, first] = during()
        expect([may(saw!), may(first!)]).toEqual([false, true])
        vi.advanceTimersByTime(1_000)
        const hold = { requestId: 'req-1', endsAt: Date.now() + LIFE }
        if (way === 'null') firstTipWriter.heldTip('run-1', null)
        else firstTipWriter.followHeld('run-1', 'reader-1', hold, true)
        vi.advanceTimersByTime(1)
        expect([may(saw!), may(first!), may(pressNow())]).toEqual([
          false,
          false,
          true,
        ])
      })
    })

    // A page that was open before another tab began the tip has not read its
    // record. The bar has it look when a press was not sent beside that tip.
    describe('begun in another tab after this page was open', () => {
      /** This page, then the other tab's press and its hold. That tab is
       * closed, and holds its lock still where `busy`. */
      async function openedBefore(busy = false) {
        const r = await reloaded()
        await pressedAndHeld()
        closePage()
        if (busy) lockHeldElsewhere()
        else lockFree()
        return r
      }
      const HELD = { 'firstTips:state': [{ holdId: 'h1', status: 'held' }] }

      it('it says nothing by itself; a look asks, once however often it is looked at, and follows it to its end', async () => {
        const asked = async (looks: number) => {
          window.localStorage.clear()
          const r = await openedBefore()
          const calls = server(HELD)
          await r.step(30_000)
          expect([calls.length, r.after.firstTip.get().phase]).toEqual([
            0,
            'idle',
          ])
          for (let n = 0; n < looks; n++) r.after.firstTip.look()
          await r.step(1_000)
          for (let n = 1; n < looks; n++) r.after.firstTip.look()
          await r.step(29_000)
          expect(r.after.firstTip.get()).toMatchObject({
            phase: 'opening',
            detail: 'Your first tip is still on its way.',
          })
          server({ 'firstTips:state': [{ status: 'accepted' }] })
          await r.step(3_000)
          expect(r.after.firstTip.get().phase).toBe('idle')
          expect(r.toasts()).toEqual(['Sent $1 to Deniz Kaya.'])
          expect(record()).toBeNull()
          return calls.length
        }
        const once = await asked(1)
        expect(once).toBeGreaterThan(5)
        expect(await asked(3)).toBe(once)
      })

      it('while the other tab still works on it, a look asks nothing; it asks once that tab lets go', async () => {
        const r = await openedBefore(true)
        const calls = server(HELD)
        r.after.firstTip.look()
        r.after.firstTip.look()
        await r.step(10_000)
        r.after.firstTip.look()
        await r.step(1_000)
        expect([calls.length, r.after.firstTip.get().phase]).toEqual([
          0,
          'idle',
        ])
        lockFree()
        await r.step(4_000)
        expect(calls.length).toBeGreaterThan(0)
        expect(r.after.firstTip.get().phase).toBe('opening')
      })

      it('a look just after that tab let go leaves it to the watch: one end is said, and the practice money stays "on its way"', async () => {
        const r = await openedBefore(true)
        const calls = server({
          'firstTips:state': [{ status: 'failed', failure: 'HOLD_EXPIRED' }],
        })
        r.after.firstTip.look()
        await r.step(1_000)
        lockFree()
        r.after.firstTip.look()
        await r.step(4_000)
        expect({
          asks: calls.length,
          end: r.after.firstTip.get().phase,
          onWay: onWay(),
        }).toEqual({ asks: 1, end: 'refused', onWay: true })
      })

      it('over the end of an earlier press that this page still says', async () => {
        const r = await openedBefore()
        const calls = server(HELD)
        r.after.firstTipWriter.set({
          ...{ phase: 'refused', id: 'run-0', articleId: 'a1' },
          ...{ notSent: true, earlier: true },
        })
        expect(record()).toContain('"held"')
        r.after.firstTip.look()
        await r.step(100)
        expect(calls.length).toBe(1)
        expect(r.after.firstTip.get().phase).toBe('opening')
      })

      it('its end is known here, or the record stops no press: a look changes nothing', async () => {
        const r = await openedBefore()
        server({
          'firstTips:state': [{ status: 'failed', failure: 'HOLD_EXPIRED' }],
        })
        r.after.firstTip.look()
        await r.step(100)
        const told = r.after.firstTip.get()
        expect([told.phase, record() !== null]).toEqual(['refused', true])
        const calls = server(HELD)
        r.after.firstTip.look()
        await r.step(3_000)
        const { held: _held, ...open } = JSON.parse(record()!)
        for (const other of [
          open,
          { ...open, held: _held, user: 'reader-2' },
          { ...open, held: _held, user: null },
        ]) {
          window.localStorage.setItem(
            'qt:first-tip:started',
            JSON.stringify(other)
          )
          r.after.firstTip.look()
          await r.step(3_000)
          expect(JSON.parse(record()!)).toEqual(other)
        }
        expect(calls).toEqual([])
        expect(r.after.firstTip.get()).toBe(told)
      })
    })

    it('no hold for a recorded press leaves the outcome unknown', async () => {
      await pressedAndHeld()
      server({ 'firstTips:state': [null] })
      const r = await reloaded()
      expect(r.said.at(-1)).toBe('Checking: Your first tip')
    })

    it('another reader signed in here: nothing is read and nothing said', async () => {
      await pressedAndHeld('reader-1')
      const calls = server({ 'firstTips:state': [{ status: 'held' }] })
      const r = await reloaded('reader-2')
      expect({ calls, said: r.said, record: record() }).toEqual({
        calls: [],
        said: ['idle'],
        record: null,
      })
    })

    it("a hold made late in the press's window is still read after that window, until the hold's own end", async () => {
      // The hold's end is past the press's ten minutes (made 30 s after it).
      const before = await page()
      before.firstTipWriter.set({ ...opening(), about: ABOUT })
      await signIn(before, 'reader-1')
      before.firstTipWriter.accountOpened('run-1', 'reader-1')
      before.firstTipWriter.grantAsked('run-1', ...ASKED)
      before.firstTipWriter.heldTip('run-1', {
        requestId: 'req-1',
        endsAt: Date.now() + LIFE + 30_000,
      })
      const calls = server({
        'firstTips:state': [{ holdId: 'h1', status: 'accepted' }],
      })
      closePage(before.GIFT_WAIT_MS + 10_000)
      expect(calls).toEqual([])
      const r = await reloaded()
      expect({ calls, toasts: r.toasts() }).toEqual({
        calls: ['firstTips:state'],
        toasts: ['Sent $1 to Deniz Kaya.'],
      })
    })

    it('another reader signed in here while it waits: the bar lets go of it, reads no more and says nothing', async () => {
      await pressedAndHeld()
      const calls = server({
        'firstTips:state': [{ holdId: 'h1', status: 'held' }],
      })
      const r = await reloaded()
      const readsBefore = calls.length
      writeToken('reader-2|s2')
      await r.step(3_000)
      await r.step(3_000)
      expect({
        end: r.after.firstTip.get().phase,
        said: [...new Set(r.said)],
        reads: calls.length - readsBefore,
        toasts: r.toasts(),
      }).toEqual({
        end: 'idle',
        said: ['Sending: Your first tip is still on its way.', 'idle'],
        reads: 0,
        toasts: [],
      })
    })

    it('a sign-out while it waits: the bar lets go of it and says nothing more', async () => {
      await pressedAndHeld()
      server({ 'firstTips:state': [{ holdId: 'h1', status: 'held' }] })
      const r = await reloaded()
      const { endGiftWait } = r.after
      writeToken(null)
      endGiftWait()
      await r.step(3_000)
      expect({
        end: r.after.firstTip.get().phase,
        said: [...new Set(r.said)],
      }).toEqual({
        end: 'idle',
        said: ['Sending: Your first tip is still on its way.', 'idle'],
      })
    })
  }
)

it('the real retirement cleanups keep the practice key and its account mark', async () => {
  const after = await page('reader-1')
  after.firstTip.setEnabled(true)
  const { giftMark } = await import('@/components/newcomer/giftMark')
  const services = await import('@/components/newcomer/services')
  const forgetGiftKey = vi.fn(async () => {})
  services.installNewcomerServices({ forgetGiftKey } as never)
  const { runSignOutCleanups } = await import('@/shell/signOut')
  giftMark.set('owner')
  try {
    await runSignOutCleanups(undefined, { retired: true, unfinished: [] })
    expect(giftMark.had('owner')).toBe(true)
    expect(forgetGiftKey).not.toHaveBeenCalled()
    await runSignOutCleanups()
    expect(giftMark.had('owner')).toBe(false)
    expect(forgetGiftKey).toHaveBeenCalledOnce()
  } finally {
    services.installNewcomerServices(null)
  }
})
