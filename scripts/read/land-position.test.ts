// @vitest-environment happy-dom
// A page that lands on the line its address names scrolls itself there. That
// is not the reader's place: the one they had is kept, and the article is not
// finished, until they move the page. From then on every place counts, also
// the very one the page had landed at.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  landHere,
  markLanded,
  markPut,
  markReader,
  movedFromPut,
  placeOfVisit,
} from '@/components/read/landedBefore'
import { readerMoved } from '@/components/read/readingInput'
import {
  readReadingProgress,
  saveReadingProgress,
} from '@/lib/articles/readingProgress'
import {
  FINISHED_AT,
  READING_PLACE_KEY,
  readPlaces,
  savePlace,
} from '@/hooks/read/readingPlace'
import { useReadingPosition } from '@/hooks/read/useReadingPosition'
import { clearVisits, noteVisit } from '@/hooks/read/visit'

const BODY = 3000
const VIEW = 800
/** The text begins 100 px down, and 300 px follow it. */
const END = 100 + BODY + 300 - VIEW
const ARTICLE = { articleId: 'a', href: '/tomas/ledger', title: 'The Ledger' }
const BEFORE = { percent: 0.06, finished: false }
const readTo = (scroll: number) => (VIEW - 100 + scroll) / BODY

type Body = HTMLElement & { qtReadingInputPath?: string }
let scroll = 0
let root: Root
let body: Body

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const scrollTo = (next: number) => {
  act(() => {
    scroll = Math.max(0, Math.min(END, next))
    window.dispatchEvent(new Event('scroll'))
  })
  wait(400)
}
/** A touch, a wheel or a key, as the page's own script notes it. */
const input = () =>
  act(() => {
    body.qtReadingInputPath = location.pathname
    window.dispatchEvent(new Event('wheel'))
  })
const saved = () => {
  const [place] = readPlaces()
  return { percent: place!.percent, finished: place!.finished }
}
const seen = () =>
  localStorage.setItem(
    READING_PLACE_KEY,
    JSON.stringify([
      { ...ARTICLE, ...BEFORE, sentence: 'First.', updatedAt: 1 },
    ])
  )

/** The hook as the article's view uses it. */
function View() {
  useReadingPosition(ARTICLE.articleId, {
    body: () => body,
    visited: placeOfVisit,
    onSave: ({ ratio, offset }) => {
      noteVisit({ place: { ratio, offset } })
      savePlace({
        ...ARTICLE,
        sentence: 'Here.',
        percent: ratio,
        updatedAt: 2,
        finished: ratio >= FINISHED_AT,
      })
    },
    onStay: ({ ratio, offset }) => noteVisit({ place: { ratio, offset } }),
    there: () => {
      const place = placeOfVisit()
      return !!place && Math.abs((scroll - 100) / BODY - place.offset) < 0.0005
    },
    onScrolled: (top, still) => {
      if (readerMoved(body) || (still && movedFromPut()))
        markReader(top ? 'top' : 'text')
    },
  })
  return null
}
function open(address: string, state: object = { router: 1 }) {
  history.replaceState(state, '', ARTICLE.href + address)
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(View)))
}
/** The page goes to its line at once, and the browser says so after. */
function land(at: number) {
  act(() => {
    scroll = at
    landHere()
  })
  scrollTo(at)
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  scroll = 0
  body = document.createElement('div')
  body.getBoundingClientRect = () =>
    ({ top: 100 - scroll, height: BODY }) as DOMRect
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => scroll)
  vi.stubGlobal('innerHeight', VIEW)
  // The browser moves at once, and says so a moment later.
  vi.spyOn(window, 'scrollTo').mockImplementation(((to: ScrollToOptions) => {
    const next = Math.max(0, Math.min(END, to.top ?? 0))
    if (next === scroll) return
    scroll = next
    setTimeout(() => window.dispatchEvent(new Event('scroll')), 10)
  }) as typeof window.scrollTo)
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(
    END + VIEW
  )
  seen()
})
afterEach(() => {
  act(() => root.unmount())
  clearVisits()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a page that landed on its line', () => {
  it.each(['#w-abc-1-2', '#s-12-2', '?highlight=k1', ''])(
    'keeps the place the reader had (%s)',
    (address) => {
      open(address)
      land(END)
      expect(saved()).toEqual(BEFORE)
    }
  )

  it('finishes no article, with no older place either', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    land(END)
    expect(readPlaces().some(({ finished }) => finished)).toBe(false)
  })

  it('keeps it where the page lands again, once the font is there', () => {
    open('#s-12-2')
    land(2000)
    land(2140)
    expect(saved()).toEqual(BEFORE)
  })

  it('keeps it where a finger only touched the page before', () => {
    open('#s-12-2')
    input()
    land(END)
    expect(saved()).toEqual(BEFORE)
  })

  it('keeps it through a smooth move that rests on its way', () => {
    open('#s-12-2')
    act(() => {
      markLanded()
      markPut(END)
    })
    scrollTo(900)
    scrollTo(1900)
    scrollTo(END)
    expect(saved()).toEqual(BEFORE)
  })
})

describe('the reader who then moves the page', () => {
  it('has their place saved', () => {
    open('#w-abc-1-2')
    land(END)
    input()
    scrollTo(1200)
    expect(saved().percent).toBeCloseTo(readTo(1200), 3)
  })

  it('has not finished an article by the first move up from its end', () => {
    open('#w-abc-1-2')
    land(END)
    input()
    for (const up of [60, 160, 400, 1200]) scrollTo(END - up)
    expect(saved().finished).toBe(false)
  })

  it('has it saved by a scrollbar too, which no input tells of', () => {
    open('#w-abc-1-2')
    land(END)
    scrollTo(1200)
    expect(saved().percent).toBeCloseTo(readTo(1200), 3)
  })

  it('has it saved where they break off the page’s smooth move', () => {
    open('#s-12-2')
    act(() => {
      markLanded()
      markPut(END)
    })
    scrollTo(900)
    input()
    scrollTo(1500)
    expect(saved().percent).toBeCloseTo(readTo(1500), 3)
  })

  it.each([
    ['with a finger', input],
    ['by the scrollbar', () => {}],
  ])(
    'finishes the article at the very end it had landed at, %s',
    (_, first) => {
      open('#w-abc-1-2')
      land(END)
      first()
      scrollTo(0)
      scrollTo(1200)
      scrollTo(END)
      expect(saved()).toEqual({ percent: 1, finished: true })
    }
  )

  it('finishes it on a visit they came back to', () => {
    open('#s-12-2')
    land(END)
    input()
    scrollTo(1200)
    act(() => root.unmount())
    delete body.qtReadingInputPath
    open('#s-12-2', history.state as object)
    wait(3000)
    input()
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })
})

describe('an article landed at its end is not finished by the first move up', () => {
  // A shared line's page is placed before paint, and the browser goes to a
  // paragraph by itself: no scroll is heard, the page only says where it is.
  it.each([
    ['by a wheel', input],
    ['by the scrollbar', () => {}],
  ])('where it landed before the scripts ran, %s', (_, first) => {
    scroll = END
    open('#s-12-0')
    act(() => {
      markLanded()
      markPut()
    })
    wait(400)
    first()
    scrollTo(END - 60)
    expect(saved()).toEqual(BEFORE)
    scrollTo(1200)
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })

  it('where that move and the landing are one scroll to the browser', () => {
    open('#w-abc-1-2')
    act(() => {
      markLanded()
      scroll = END
      markPut()
    })
    input()
    scrollTo(END - 60)
    expect(saved()).toEqual(BEFORE)
  })

  it('nor by a reload after that move', () => {
    open('#w-abc-1-2')
    land(END)
    input()
    scrollTo(END - 60)
    act(() => root.unmount())
    delete body.qtReadingInputPath
    open('#w-abc-1-2', history.state as object)
    scrollTo(END - 60)
    wait(2000)
    expect(saved()).toEqual(BEFORE)
    input()
    scrollTo(1200)
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })

  it('nor by the landing where a finger had moved the page a few pixels', () => {
    open('?highlight=k1')
    input()
    scrollTo(12)
    land(END)
    expect(saved().finished).toBe(false)
    scrollTo(END - 60)
    expect(saved().finished).toBe(false)
  })
})

describe('the page lands again as the reading font comes', () => {
  // The late font moves the line: the page puts itself there once more, where
  // the reader has moved it by less than two lines of text.
  const again = (at: number) => {
    act(() => {
      scroll = at
      landHere()
    })
    scrollTo(at)
  }

  it('and that is not the reader at the end', () => {
    open('?highlight=k1')
    land(1500)
    input()
    scrollTo(1512)
    again(END)
    expect(saved().finished).toBe(false)
    scrollTo(END - 60)
    expect(saved().finished).toBe(false)
    scrollTo(1200)
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })

  it('and keeps the older place where nobody touched the page', () => {
    open('?highlight=k1')
    land(1500)
    again(1590)
    expect(saved()).toEqual(BEFORE)
  })

  it('but not where a line is brought back after a sign-in', () => {
    open('#s-4-3')
    land(1500)
    input()
    scrollTo(1200)
    act(() => {
      scroll = 1212
      markPut()
    })
    scrollTo(1212)
    expect(placeOfVisit()?.ratio).toBeCloseTo(readTo(1212), 3)
  })

  it("and a sentence brought clear of the bar is still the reader's place", () => {
    open('?highlight=k1')
    land(1500)
    input()
    scrollTo(1800)
    act(() => markPut(1840))
    scrollTo(1840)
    expect(saved().percent).toBeCloseTo(readTo(1840), 3)
  })
})

describe('a quick way back to the end', () => {
  const quick = (...places: number[]) => {
    for (const place of places)
      act(() => {
        scroll = place
        window.dispatchEvent(new Event('scroll'))
        vi.advanceTimersByTime(16)
      })
    wait(400)
  }

  it('finishes the article: they were above it', () => {
    open('#w-abc-1-2')
    land(END)
    input()
    quick(END - 60, 1900, 1200, 1900, END - 60, END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })

  it('finishes it from the title too, by Home and End', () => {
    open('#w-abc-1-2')
    land(END)
    input()
    scrollTo(0)
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })

  it('does not, where they only moved about the end', () => {
    open('#w-abc-1-2')
    land(END)
    input()
    quick(END - 60, END - 90, END - 30, END)
    expect(saved()).toEqual(BEFORE)
  })
})

it('a page that landed nowhere saves each place as before', () => {
  open('')
  wait(3000)
  input()
  scrollTo(1500)
  expect(saved().percent).toBeCloseTo(readTo(1500), 3)
})

describe('when the browser combines scroll events', () => {
  it('keeps an older place when the first scroll reported is already on the way up', () => {
    open('#s-12-2')
    act(() => {
      markLanded()
      scroll = END
      markPut()
    })
    input()
    scrollTo(END - 50)
    expect(saved()).toEqual(BEFORE)
    scrollTo(1200)
    expect(saved().percent).toBeCloseTo(readTo(1200), 3)
  })

  it('finishes after dragging up to the middle and back without pausing', () => {
    open('#w-abc-1-2')
    land(END)
    act(() => {
      scroll = 1200
      window.dispatchEvent(new Event('scroll'))
      scroll = END
      window.dispatchEvent(new Event('scroll'))
    })
    wait(400)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })

  it('counts End from an earlier sentence, even when the landing itself sent no scroll event', () => {
    open('#s-4-3')
    act(() => {
      markLanded()
      scroll = 700
      markPut()
    })
    input()
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })
})

describe('small moves and returning to the page', () => {
  const reload = () => {
    act(() => root.unmount())
    delete body.qtReadingInputPath
    open('#s-12-2', history.state as object)
  }
  it('lands at the end, up 10 px, reload where the browser brings the scroll back: not finished', () => {
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 10)
    expect(saved().finished).toBe(false)
    reload()
    scrollTo(END - 10)
    expect(saved().finished).toBe(false)
  })
  it('a wheel before the landing is told, then reads on', () => {
    open('#s-12-2')
    act(() => {
      markLanded()
      scroll = 1500
      markPut()
    })
    input()
    scrollTo(1500)
    scrollTo(1900)
    expect(saved().percent).toBeCloseTo(readTo(1900), 3)
  })
  it('a middle landing, then straight to the end: finished', () => {
    open('#s-12-2')
    land(900)
    input()
    scrollTo(END)
    expect(saved()).toEqual({ percent: 1, finished: true })
  })
  it('reload untouched at the end lands again: the older place stays', () => {
    open('#s-12-2')
    land(END)
    reload()
    land(END)
    expect(saved()).toEqual(BEFORE)
  })
  it('up 10 px and down again, never above the end: not finished', () => {
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 10)
    scrollTo(END)
    expect(saved().finished).toBe(false)
  })
  it('no older place, up 10 px, reload: not finished', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 10)
    reload()
    scrollTo(END - 10)
    expect(readPlaces().some((p) => p.finished)).toBe(false)
  })
  it('Back from another page to it, up 10 px before: not finished by Back', () => {
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 10)
    act(() => root.unmount())
    open('#s-12-2', history.state as object)
    scrollTo(END - 10)
    expect(saved().finished).toBe(false)
  })
})

describe('a reader who stays at the end the page landed at', () => {
  const again = (at: number) => {
    act(() => root.unmount())
    delete body.qtReadingInputPath
    scroll = at
    open('#s-12-2', history.state as object)
    wait(1500)
  }

  it.each([END - 60, END, 0])(
    'comes back to their own line, and it is not reading (the browser at %s)',
    (at) => {
      open('#s-12-2')
      land(END)
      input()
      scrollTo(END - 60)
      expect(saved()).toEqual(BEFORE)
      again(at)
      expect(scroll).toBeCloseTo(END - 60, 0)
      expect(saved()).toEqual(BEFORE)
      input()
      scrollTo(END)
      expect(saved()).toEqual(BEFORE)
      scrollTo(1200)
      scrollTo(END)
      expect(saved()).toEqual({ percent: expect.any(Number), finished: true })
    }
  )

  it('leaves the share read before as it was', () => {
    const share = { id: ARTICLE.articleId, ratio: 0.3, offset: 0.1 }
    saveReadingProgress(share)
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 60)
    expect(readReadingProgress()).toMatchObject([share])
    scrollTo(1200)
    expect(readReadingProgress()[0]?.ratio).toBeCloseTo(readTo(1200), 3)
  })

  it('has that line kept too where they leave at once', () => {
    open('#s-12-2')
    land(END)
    input()
    act(() => {
      scroll = END - 60
      window.dispatchEvent(new Event('scroll'))
    })
    again(END)
    expect(scroll).toBeCloseTo(END - 60, 0)
    expect(saved()).toEqual(BEFORE)
  })

  it('is above it with a quick move, and that counts', () => {
    open('#s-12-2')
    land(END)
    input()
    act(() => {
      scroll = END - 60
      window.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(30)
      scroll = 1200
      window.dispatchEvent(new Event('scroll'))
    })
    wait(400)
    expect(saved().percent).toBeCloseTo(readTo(1200), 3)
  })

  it('had come above it before a reload: the end counts then', () => {
    open('#s-12-2')
    land(END)
    input()
    scrollTo(1200)
    again(1200)
    expect(scroll).toBeCloseTo(1200, 0)
    input()
    scrollTo(END)
    expect(saved().finished).toBe(true)
  })

  it('keeps an article finished that was', () => {
    open('#s-12-2')
    land(END)
    input()
    scrollTo(1200)
    scrollTo(END)
    again(END)
    input()
    scrollTo(END - 60)
    expect(saved().finished).toBe(true)
  })
})

describe('a reader who stays at the end, and the place in the list', () => {
  const again = () => {
    act(() => root.unmount())
    delete body.qtReadingInputPath
    scroll = END
    open('#s-12-2', history.state as object)
    wait(1500)
  }
  it('comes back to their own line where the list never had the article', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 60)
    expect(readPlaces()).toEqual([])
    again()
    expect(scroll).toBeCloseTo(END - 60, 0)
    expect(readPlaces()).toEqual([])
    input()
    scrollTo(1200)
    expect(saved().percent).toBeCloseTo(readTo(1200), 3)
  })
  it('and still does after a second reload', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 60)
    again()
    again()
    expect(scroll).toBeCloseTo(END - 60, 0)
  })
  it('does not where the whole history was cleared in another tab since', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 60)
    act(() => root.unmount())
    localStorage.setItem('quilltip:reading-reset:v1', '1')
    delete body.qtReadingInputPath
    scroll = 900
    open('#s-12-2', history.state as object)
    wait(1500)
    expect(scroll).toBe(900)
    expect(readPlaces()).toEqual([])
  })
  it('does not where the article was taken from the list since', () => {
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 60)
    expect(saved()).toEqual(BEFORE)
    act(() => root.unmount())
    localStorage.setItem(READING_PLACE_KEY, '[]')
    delete body.qtReadingInputPath
    scroll = END
    open('#s-12-2', history.state as object)
    wait(1500)
    expect(scroll).toBe(END)
    expect(readPlaces()).toEqual([])
  })
  it('nor where they went above the end, and the article was taken from the list since', () => {
    localStorage.removeItem(READING_PLACE_KEY)
    open('#s-12-2')
    land(END)
    input()
    scrollTo(END - 60)
    scrollTo(1200)
    expect(saved().percent).toBeCloseTo(readTo(1200), 3)
    act(() => root.unmount())
    localStorage.setItem(READING_PLACE_KEY, '[]')
    delete body.qtReadingInputPath
    scroll = 900
    open('#s-12-2', history.state as object)
    wait(1500)
    expect(scroll).toBe(900)
    expect(readPlaces()).toEqual([])
  })
})
