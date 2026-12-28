// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  landedAt,
  leftAtTop,
  markLanded,
  markPut,
  markReader,
  movedFromPut,
  placeOfVisit,
  staysPut,
} from '@/components/read/landedBefore'
import { VISITS_KEY, noteVisit, visit } from '@/hooks/read/visit'
import {
  LANDED_FIELD,
  SHARED_LINE_ID,
  SHARED_LINE_PLACE_SCRIPT,
} from '@/lib/share/sharedLinePlace'
import { MODAL_DEPTH, VISIT_FIELD } from '@/system/modalHistory'
import { createModalHistory } from '@/system/modalHistorySteps'

const PLACE = { ratio: 0.4, offset: 0.2, at: 310, gap: 0 }
const place = () => noteVisit({ place: PLACE })
const at = (y: number) =>
  Object.defineProperty(window, 'scrollY', { value: y, configurable: true })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  history.replaceState({ __NA: true }, '')
  at(0)
})

/** A sheet over the page: its entry, which the reader stays on after a close
 * (`system/modalHistorySteps.ts`). */
const openSheet = () =>
  createModalHistory({
    state: () => history.state,
    push: (state) => history.pushState({ __NA: true, ...state }, ''),
    replace: (state) => history.replaceState(state, ''),
    back: () => {},
    href: () => location.href,
    active: () => true,
  }).opened({}, () => {})

describe('the mark on the history entry', () => {
  it('is not there on a link just opened', () => {
    expect(landedAt()).toBeNull()
    expect(staysPut()).toBe(false)
  })

  it('is set once, and keeps the state the router put there', () => {
    history.replaceState({ __NA: true, tree: 'x' }, '')
    markLanded(100)
    markLanded(200)
    expect(history.state).toEqual({
      __NA: true,
      tree: 'x',
      [LANDED_FIELD]: 100,
      [VISIT_FIELD]: visit()!.id,
    })
    expect(landedAt()).toBe(100)
  })

  it('leaves an entry the router did not write as it is', () => {
    history.replaceState(null, '')
    markLanded(100)
    expect(history.state).toBeNull()
  })
})

describe('whether the page stays where the reader left it', () => {
  it('does with a place saved since the landing, once the reader read on', () => {
    markLanded(100)
    // The landing's own scroll is saved too: that is no reading on.
    place()
    expect(staysPut()).toBe(false)
    markReader('text')
    expect(placeOfVisit()).toEqual(PLACE)
    expect(staysPut()).toBe(true)
  })

  it('goes by this visit’s own place, not by another one’s', () => {
    markLanded(100)
    markReader('text')
    place()
    const first = history.state
    // A second link to the same article, read on from too.
    history.pushState({ __NA: true }, '')
    expect(placeOfVisit()).toBeUndefined()
    markLanded(200)
    markReader('text')
    expect(staysPut()).toBe(false)
    noteVisit({ place: { ratio: 0.8, offset: 0.7 } })
    expect(placeOfVisit()).toEqual({ ratio: 0.8, offset: 0.7 })
    history.replaceState(first, '')
    expect(placeOfVisit()).toEqual(PLACE)
  })

  it('has a place on a visit that landed nowhere', () => {
    place()
    expect(placeOfVisit()).toEqual(PLACE)
    // Nothing to stay put for: no line is named.
    expect(staysPut()).toBe(false)
  })

  it('does where the browser put the scroll back', () => {
    markLanded(100)
    at(1818)
    expect(staysPut()).toBe(true)
  })

  it('does not where nobody took the page since it put itself on its line', () => {
    markPut(861)
    // Nothing for a visit that did not land.
    expect(visit()).toBeNull()
    markLanded(100)
    markPut(861)
    // The browser's own way back: the same scroll, or near the same text.
    for (const y of [861, 827, 0]) {
      at(y)
      expect(staysPut()).toBe(false)
    }
    markReader('text')
    at(827)
    expect(staysPut()).toBe(true)
  })

  it('does not on a first visit, wherever the page is', () => {
    at(1818)
    place()
    expect(staysPut()).toBe(false)
  })
})

describe('a scroll no input told of', () => {
  const end = (px: number) =>
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      value: px + window.innerHeight,
      configurable: true,
    })

  it('is one that rests away from where the page put itself', () => {
    end(3000)
    at(900)
    // The page put itself nowhere: not known.
    expect(movedFromPut()).toBe(false)
    markLanded(100)
    expect(movedFromPut()).toBe(false)
    markPut(899.4)
    expect(movedFromPut()).toBe(false)
    at(960)
    expect(movedFromPut()).toBe(true)
  })

  it('is not one while the page is still on its way to that place', () => {
    end(3000)
    markLanded(100)
    at(1321)
    markPut(1413)
    // A busy page can rest before the smooth move has begun, or in it.
    expect(movedFromPut()).toBe(false)
    at(1377)
    expect(movedFromPut()).toBe(false)
    at(1413)
    expect(movedFromPut()).toBe(false)
    at(1300)
    expect(movedFromPut()).toBe(true)
  })

  it('is not one where a short page stops at its end', () => {
    end(827)
    markLanded(100)
    markPut(861)
    at(827)
    expect(movedFromPut()).toBe(false)
  })
})

describe('a reader who went up to the title', () => {
  it('is back at the top, not at the last place below it', () => {
    markLanded(100)
    place()
    markReader('top')
    expect(leftAtTop()).toBe(true)
    expect(placeOfVisit()).toBeUndefined()
    expect(staysPut()).toBe(true)
    markReader('text')
    expect(placeOfVisit()).toEqual(PLACE)
  })

  it('is written once, beside the router’s state, and never on an entry without one', () => {
    const write = vi.spyOn(history, 'replaceState')
    markReader('top')
    markReader('top')
    expect(write).toHaveBeenCalledTimes(1)
    expect(history.state).toMatchObject({ __NA: true })
    write.mockRestore()
    history.replaceState(null, '')
    markReader('top')
    expect(history.state).toBeNull()
  })
})

describe('a sheet opened over the page', () => {
  it('is the same visit: the reader reads on from its entry', () => {
    markLanded(100)
    markPut(861)
    openSheet()
    expect(history.state[MODAL_DEPTH]).toBe(1)
    expect(landedAt()).toBe(100)
    // The script before paint leaves the page alone there too.
    expect(history.state[LANDED_FIELD]).toBe(100)
    markReader('text')
    place()
    expect(staysPut()).toBe(true)
  })

  it('leaves the page’s own entry no older than the reader’s last move', () => {
    markLanded(100)
    markReader('top')
    const page = history.state
    openSheet()
    markReader('text')
    place()
    markPut(1200)
    // Back, to the entry below the sheet.
    history.replaceState(page, '')
    expect(leftAtTop()).toBe(false)
    expect(visit()).toMatchObject({ reader: 'text', put: 1200 })
    expect(staysPut()).toBe(true)
  })

  it('that came before the landing leaves it marked on both entries', () => {
    noteVisit()
    const page = history.state
    openSheet()
    markLanded(100)
    history.replaceState(page, '')
    expect(landedAt()).toBe(100)
    markLanded(200)
    expect(history.state[LANDED_FIELD]).toBe(100)
  })
})

describe('what the tab keeps of a visit', () => {
  it('is one record for each visit, and only its name is on the entry', () => {
    markLanded(100)
    const first = history.state
    history.pushState({ __NA: true }, '')
    expect(landedAt()).toBeNull()
    markLanded(200)
    markReader('text')
    expect(history.state[VISIT_FIELD]).not.toBe(first[VISIT_FIELD])
    history.replaceState(first, '')
    expect(landedAt()).toBe(100)
    expect(visit()?.reader).toBeUndefined()
  })

  it('ends with the 20 latest; an older one still knows that it landed', () => {
    markLanded(100)
    const first = history.state
    for (let i = 0; i < 20; i += 1) {
      history.pushState({ __NA: true }, '')
      noteVisit()
    }
    expect(JSON.parse(sessionStorage.getItem(VISITS_KEY)!)).toHaveLength(20)
    history.replaceState(first, '')
    at(1818)
    expect(landedAt()).toBe(100)
    expect(staysPut()).toBe(true)
  })

  it('is on the entry itself where storage is blocked', () => {
    const no = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    vi.stubGlobal('sessionStorage', { getItem: no, setItem: no })
    markLanded(100)
    markReader('text')
    expect(history.state[VISIT_FIELD]).toMatchObject({
      landed: 100,
      reader: 'text',
    })
    const page = history.state
    openSheet()
    markReader('top')
    expect(history.state[VISIT_FIELD]).toMatchObject({ reader: 'top' })
    history.replaceState(page, '')
    expect(visit()).toMatchObject({ landed: 100, reader: 'top' })
    vi.unstubAllGlobals()
  })
})

describe('the script that places a shared line before paint', () => {
  const run = () => {
    document.body.innerHTML = `<div id="read-body"><mark id="${SHARED_LINE_ID}">A line.</mark></div>`
    document.getElementById(SHARED_LINE_ID)!.getBoundingClientRect = () =>
      ({ top: 900 }) as DOMRect
    const move = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    new Function(SHARED_LINE_PLACE_SCRIPT)()
    const calls = move.mock.calls.length
    move.mockRestore()
    return calls
  }

  it('moves a page just opened to its line', () => {
    expect(run()).toBe(1)
  })

  it('leaves a page that landed before to the browser', () => {
    markLanded(100)
    expect(run()).toBe(0)
  })
})
