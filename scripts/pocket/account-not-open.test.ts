// A passkey account that did not open: the words of the tip bar and of the
// balance page for each answer of the server, through the money layer's own
// view of the session. No wallet can fund such an account, and nothing in it
// was spent.
import { describe, expect, it } from 'vitest'
import type { SessionRead } from '@/lib/payments/views'
import { addMoneyWay, dockAddMoney } from '@/lib/pocket/addMoneyWay'
import { openingLine } from '@/lib/pocket/openAgain'
import { noBalanceView } from '../../e2e/fixtures/pocket/accountOpening'

const NOW = Date.UTC(2026, 11, 28, 16, 0, 0)
type Practice = NonNullable<SessionRead>['practice']

/** `address` null: the account is not open. */
const view = (practice: Partial<Practice>, address: string | null = null) =>
  noBalanceView(NOW, practice, address)
/** The server says "not a passkey account" for one that did not open. */
const NOT_PASSKEY = false
const bar = (practice: Partial<Practice>) =>
  dockAddMoney(view(practice), NOT_PASSKEY)
const page = (practice: Partial<Practice>) => {
  const { practice: said } = view(practice)
  return openingLine(said, 'idle')
}

const ON_ITS_WAY = 'Your practice money is on its way.'
const TRYING = 'Your account is not open yet. Quilltip is trying again.'
const WAITS = 'Your account opens when Quilltip sends your saved tip.'

describe('the first tries go on', () => {
  it('its practice money was sent: on its way', () => {
    expect(bar({ started: true })).toEqual({ line: ON_ITS_WAY })
    expect(page({ started: true })).toBe(ON_ITS_WAY)
  })
})

describe('tried again within minutes', () => {
  it('its practice money was sent: on its way', () => {
    const soon = { started: true, opening: 'soon' as const }
    expect(bar(soon)).toEqual({ line: ON_ITS_WAY })
    expect(page(soon)).toBe(ON_ITS_WAY)
  })
  it('none was sent: the account is not open yet', () => {
    expect(bar({ opening: 'soon' })).toEqual({ line: TRYING })
    expect(page({ opening: 'soon' })).toBe(TRYING)
  })
})

describe('tried again each hour', () => {
  it('its practice money was sent, and the page says how often', () => {
    const trying = { started: true, opening: 'trying' as const }
    expect(bar(trying)).toEqual({ line: TRYING })
    expect(page(trying)).toBe(
      'Your practice money was sent, but your account is not open yet. Quilltip tries again about once an hour.'
    )
  })
  it('none was sent: nothing is said of practice money', () => {
    expect(bar({ opening: 'trying' })).toEqual({ line: TRYING })
    expect(page({ opening: 'trying' })).toBe(TRYING)
  })
})

describe('it waits for a saved first tip', () => {
  it('the same words with and without practice money, and no wallet can fund it', () => {
    for (const started of [true, false]) {
      const waits = { started, opening: 'waits' as const }
      expect(addMoneyWay(view(waits), NOT_PASSKEY)).toBe('not-open')
      expect(bar(waits)).toEqual({ line: WAITS })
      expect(page(waits)).toBe(WAITS)
    }
  })
  it('a word this page does not know is an account that is not open, never one to add money to', () => {
    for (const started of [true, false]) {
      const later = { started, opening: 'a-later-word' as unknown as 'soon' }
      expect(addMoneyWay(view(later), NOT_PASSKEY)).toBe('not-open')
      expect(bar(later)).toEqual({ line: TRYING })
    }
  })
})

describe('not tried again by itself', () => {
  const ENDED = { line: 'Your account did not open. Try again in your Pocket.' }
  it('its practice money was sent, and cannot be used yet', () => {
    const ended = { started: true, opening: 'ended' as const }
    expect(bar(ended)).toEqual(ENDED)
    expect(page(ended)).toBe(
      'Your account did not open, so you cannot use your practice money yet.'
    )
  })
  it('none was sent: nothing is said of practice money', () => {
    expect(bar({ opening: 'ended' })).toEqual(ENDED)
    expect(page({ opening: 'ended' })).toBe('Your account did not open.')
  })
  it('a first tip can start: it opens the account, so adding comes later', () => {
    const again = { opening: 'ended' as const, first: 'pass-1' }
    expect(addMoneyWay(view(again), NOT_PASSKEY)).toBe('later')
    expect(bar(again)).toEqual({ line: 'Adding your own money comes later.' })
  })
  it('after a press that starts no attempt, or has no answer', () => {
    const sent = view({ started: true, opening: 'ended' }).practice
    expect(openingLine(sent, 'refused')).toBe(
      'Your account did not open, so you cannot use your practice money yet. Quilltip cannot try again now.'
    )
    const none = view({ opening: 'ended' }).practice
    expect(openingLine(none, 'refused')).toBe(
      'Your account did not open. Quilltip cannot try again now.'
    )
    expect(openingLine(none, 'no-answer')).toBe(
      'Your account did not open. No answer came. Check your connection and try again.'
    )
  })
})

describe('after a press that started an attempt', () => {
  it('it is tried at that moment, whatever the server says of the next one', () => {
    for (const opening of ['soon', 'trying'] as const)
      for (const started of [true, false])
        for (const phase of ['asking', 'started'] as const)
          expect(
            openingLine(view({ started, opening }).practice, phase),
            `${opening} ${started} ${phase}`
          ).toBe(TRYING)
  })
  it('an attempt that ended, and an account that opened, say what is so then', () => {
    expect(
      openingLine(view({ started: true, opening: 'ended' }).practice, 'started')
    ).toBe(
      'Your account did not open, so you cannot use your practice money yet.'
    )
    expect(openingLine(view({ started: true }).practice, 'started')).toBe(
      ON_ITS_WAY
    )
  })
})

describe('a reader the words are not for', () => {
  it('a wallet of their own and no passkey account: the add-money sheet', () => {
    expect(dockAddMoney(view({}, 'GWALLET'), false)).toBe('add')
    expect(dockAddMoney(view({}), false)).toBe('add')
    expect(dockAddMoney(view({}), null)).toBeNull()
  })
  it('an open passkey account whose first gift never came: later', () => {
    for (const passkey of [true, false, null])
      expect(addMoneyWay(view({ first: 'pass-1' }, 'CREADER'), passkey)).toBe(
        'later'
      )
  })
})
