import { expect, test, type Locator, type Page } from '@playwright/test'
import { words as newcomerWords } from '../components/newcomer/words'
import {
  EARLIER_LOST,
  PRESS_SENT_NOTHING,
} from '../components/read/refusalWords'
import { highFeeWords } from '../lib/payments/highFee'
import {
  PRICE_PAUSE_AT_PRESS,
  PRICE_PAUSE_WORDS,
} from '../lib/payments/pricePause'
import { PROFILE_NAME_MAX_LENGTH } from '../lib/profile/profileRules'
import {
  NOT_COMPLETED,
  TIP_FINAL_REFUSAL_SHORT,
  TIP_FINAL_REFUSAL_WORDS,
  TIP_LOST_WORDS,
  TIP_UNCONFIRMED_WORDS,
} from '../system/money/tipNote'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { ARTICLE_PATH, LINES, TITLE } from './fixtures/read/article'
import {
  stillBox,
  tap,
  tapLine,
  tapWallet,
  wideFromTheStart,
} from './helpers/articleBar'
import { contrastScan } from './helpers/lightSurface'
import { passkeysOffered } from './helpers/webAuthn'
import { FONTS, setInAWideFont, unreadableWords } from './helpers/wideFont'

// Every sentence the tip bar can say, at large text on a phone, in both
// fonts: the pinned bar takes at most half of the screen, the sentence is
// whole, its way on is in view, and the article does not move. A sentence
// that would need more has the bar to itself (`data-tight`,
// shell/dockMeasure.ts), with its way on. The article is built with Tip from
// wallet and the first-tip path on (wallet-tip.config.ts), its wallet and
// server emulated. The cases set their own screen, so they run in one
// project of each engine.

/** The article's video player: never reached from the suite. */
const VIDEO_HOST = /^https:\/\/www\.youtube-nocookie\.com\//

let run = 0
async function open(page: Page, query = '') {
  await page.route(VIDEO_HOST, (route) => route.abort())
  const { project, testId } = test.info()
  await page.goto(
    `${ARTICLE_PATH}?run=${project.name}-${testId}-${Date.now()}-${run++}${query}`
  )
  await expect(
    page.getByRole('heading', { level: 1, name: TITLE })
  ).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  // Placed and measured (shell/dockMeasure.ts).
  await expect(page.locator('html[data-docked]')).toBeAttached()
  await stillBox(page, dock(page))
}

type Screen = { width: number; height: number; text: number }
/** The browser's text size before the bar is placed, as a reader sets it. */
async function onA(page: Page, { width, height, text }: Screen, wide = false) {
  await page.setViewportSize({ width, height })
  await page.addInitScript((text) => {
    addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = `${text}%`
    })
  }, text)
  if (wide) await wideFromTheStart(page)
}

const dock = (page: Page) => page.locator('.qt-read__dock')
const inBar = (page: Page, name: RegExp) =>
  dock(page).getByRole('button', { name })
const tipButton = (page: Page) =>
  dock(page)
    .locator('.qt-read__control .qt-tip__button')
    .filter({ visible: true })
const fromWallet = (page: Page) =>
  page.locator('[data-wallet-tip-action]').filter({ visible: true }).first()
const status = (page: Page) => dock(page).locator('.qt-read__said')
const note = (page: Page) =>
  dock(page)
    .locator('.qt-read__peek, .qt-read__off > p, .qt-tip__note')
    .filter({ visible: true })

/** The sentences a reader sees on the bar now, each on one line. */
const sentences = async (page: Page) =>
  (await note(page).allInnerTexts()).map((text) =>
    text.replace(/\s+/g, ' ').trim()
  )
/** The words of a sentence that are cut or broken. A name may end a line
 * after its hyphen. */
const notWholeHere = async (sentence: Locator) =>
  (await unreadableWords(sentence)).filter(
    (word) => !/^\p{L}+-\p{L}+ \(broken\)$/u.test(word)
  )

/** What the fixture page offers a case (e2e/fixtures/read/page.tsx). */
type FixturePage = {
  recent: { end(state: 'accepted' | 'failed'): void }
  endFirstTip(where: 'here' | 'elsewhere', writer?: string): void
  loseEarlierTip(): void
  __walletTip: { next: string; approvals: number; connects: number }
  __tipsStop(on: boolean): void
}
const earlierTipEnds = (page: Page, how: 'accepted' | 'failed') =>
  page.evaluate(
    (how) => (window as unknown as FixturePage).recent.end(how),
    how
  )
const walletNext = (page: Page, next: 'decline' | 'fee') =>
  page.evaluate((next) => {
    ;(window as unknown as FixturePage).__walletTip = {
      next,
      approvals: 0,
      connects: 0,
    }
  }, next)

/** As long as a name may be (PROFILE_NAME_MAX_LENGTH), with parts no line
 * of a small phone at 200% text holds. */
const LONGEST_NAME = 'Aleksandra Wiśniewska-Kowalczyk Montgomery-Fitzger'
const FIRST_TIP_ENDED = 'Your account is ready. The tip was not sent.'
const HIGH_FEE = highFeeWords('this tip', '334912345')
const KEEP_READING = /^Keep reading$/
const BALANCE = /Open balance$/
const WALLET = /from wallet$/

type Note = {
  /** When the bar says it. */
  when: string
  query: string
  reach?: (page: Page) => Promise<void>
  says: string | RegExp
  /** What the reader can do next. An end over the usual bar has that bar's
   * own controls; with the bar to itself it has Keep reading. */
  ways: RegExp[] | 'an end'
}
const press = (page: Page) => tap(page, tipButton(page))
const pressWallet = (page: Page) => tap(page, fromWallet(page))
const NOTES: Note[] = [
  {
    when: 'a first tip for another article was not sent, with the longest name',
    query: `&firstTipEnd=elsewhere&endWriter=${encodeURIComponent(LONGEST_NAME)}`,
    // The title is left out whole in a bar with no room for it.
    says: new RegExp(
      `^Your account is ready\\. Your first tip of \\$10\\.25 to ${LONGEST_NAME}( for “Notes from the Northwind harbour”)? was not sent\\.$`
    ),
    ways: 'an end',
  },
  {
    when: 'a first tip here was not sent',
    query: '&firstTipEnd=here',
    says: FIRST_TIP_ENDED,
    ways: 'an end',
  },
  {
    when: 'a first tip here was to be saved, and is not',
    query: '&firstTipEnd=unsaved',
    says: 'The tip is not saved. You were not charged.',
    ways: 'an end',
  },
  {
    when: 'an earlier tip did not complete',
    query: '&recent=pending',
    reach: (page) => earlierTipEnds(page, 'failed'),
    says: NOT_COMPLETED.earlier,
    ways: 'an end',
  },
  {
    when: 'an earlier tip was sent',
    query: '&recent=pending',
    reach: (page) => earlierTipEnds(page, 'accepted'),
    says: 'Your earlier tip was sent.',
    ways: 'an end',
  },
  {
    when: 'an earlier tip was sent, said again at a press for the same one',
    query: '&pay=failed&code=EARLIER_TIP_SENT',
    reach: press,
    says: 'Your earlier tip was sent.',
    ways: [KEEP_READING, WALLET],
  },
  {
    when: 'a press sent nothing, and nothing more is known',
    query: '&pay=failed&code=NOT_SENT',
    reach: press,
    says: PRESS_SENT_NOTHING,
    ways: [KEEP_READING, WALLET],
  },
  {
    when: 'nobody can tell whether an earlier tip was sent',
    query: '',
    reach: (page) =>
      page.evaluate(() => (window as unknown as FixturePage).loseEarlierTip()),
    says: EARLIER_LOST,
    ways: 'an end',
  },
  {
    when: 'nobody can tell whether the tip just pressed was sent',
    query: '&pay=failed&code=OUTCOME_LOST',
    reach: press,
    says: TIP_LOST_WORDS,
    ways: [/^Tip \$1$/, WALLET],
  },
  {
    when: 'the page is out of date, at a press',
    query: '&pay=failed&code=TAB_PAGE_OLD',
    reach: press,
    says: 'This page is out of date. Load it again to tip. You were not charged.',
    ways: [/^Reload$/, WALLET],
  },
  {
    when: 'the price pause, found on load',
    query: '&pay=price-paused',
    says: new RegExp(`^${PRICE_PAUSE_WORDS}`),
    ways: [BALANCE, WALLET],
  },
  {
    when: 'the price pause, at a press',
    query: '&pay=price-at-press',
    reach: press,
    says: PRICE_PAUSE_AT_PRESS,
    ways: [BALANCE, WALLET],
  },
  {
    when: 'tips are not working here, at a press',
    query: '&pay=failed-final',
    reach: press,
    says: TIP_FINAL_REFUSAL_WORDS,
    ways: [KEEP_READING, WALLET],
  },
  {
    when: 'tips are not working here, after Keep reading',
    query: '&pay=failed-final',
    reach: async (page) => {
      await press(page)
      // The button takes no press for a second after its own tip's result.
      await expect(inBar(page, KEEP_READING)).toBeVisible()
      await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 100)
      await tap(page, inBar(page, KEEP_READING))
    },
    says: TIP_FINAL_REFUSAL_SHORT,
    ways: [BALANCE, WALLET],
  },
  {
    when: 'a tip was refused',
    query: '&pay=failed',
    reach: press,
    says: /You were not charged\.$/,
    ways: [WALLET],
  },
  {
    when: 'a tip was not confirmed',
    query: '&pay=unconfirmed',
    reach: press,
    says: TIP_UNCONFIRMED_WORDS,
    ways: [],
  },
  {
    when: 'a wallet tip was declined',
    query: '',
    reach: async (page) => {
      await walletNext(page, 'decline')
      await pressWallet(page)
    },
    says: 'You cancelled in your wallet. Nothing was sent.',
    ways: [/^Try again$/],
  },
  {
    when: 'the network fee is far above normal',
    query: '',
    reach: async (page) => {
      await walletNext(page, 'fee')
      await pressWallet(page)
    },
    says: HIGH_FEE,
    ways: [KEEP_READING],
  },
  {
    when: 'the network fee is far above normal, in the price pause',
    query: '&pay=price-paused',
    reach: async (page) => {
      await walletNext(page, 'fee')
      await pressWallet(page)
    },
    says: HIGH_FEE,
    ways: [KEEP_READING],
  },
]

/** The pinned bar over the article: its height, and what it hides. */
const bar = (page: Page) =>
  dock(page).evaluate((el: HTMLElement) => ({
    pinned: !el.hasAttribute('data-in-flow'),
    overHalf: Math.max(0, el.offsetHeight - innerHeight / 2),
    under: el.scrollHeight - el.clientHeight,
    wider: el.scrollWidth - el.clientWidth,
    pageWider: document.documentElement.scrollWidth - innerWidth,
  }))
const HOLDS = { pinned: true, overHalf: 0, under: 0, wider: 0, pageWider: 0 }

/** Where the reader is: the page's scroll, and a line of the article. */
const place = (page: Page) =>
  page.evaluate((needle) => {
    const line = [...document.querySelectorAll('#read-body p')].find((p) =>
      p.textContent?.includes(needle)
    )!
    return { scrolled: scrollY, line: line.getBoundingClientRect().top }
  }, LINES.pesos)

/** `part` is whole in the bar, and a tap anywhere on it is its own. */
const inView = (part: Locator) =>
  part.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const bar = el.closest('.qt-read__dock')!.getBoundingClientRect()
    const own = [0.1, 0.3, 0.5, 0.7, 0.9].every((across) =>
      [3, box.height / 2, box.height - 3].every((down) => {
        const x = box.left + box.width * across
        const at = document.elementFromPoint(x, box.top + down)
        return !!at && (el.contains(at) || at.contains(el))
      })
    )
    return {
      own,
      whole:
        box.top >= bar.top - 0.5 &&
        box.bottom <= Math.min(bar.bottom, innerHeight) + 0.5 &&
        box.left >= -0.5 &&
        box.right <= innerWidth + 0.5,
    }
  })
const IN_VIEW = { own: true, whole: true }

const SCREENS: Screen[] = [
  { width: 320, height: 568, text: 200 },
  { width: 390, height: 664, text: 200 },
  // On its side.
  { width: 844, height: 390, text: 200 },
]

test('the longest name of the cases is as long as a name may be', () => {
  expect(LONGEST_NAME).toHaveLength(PROFILE_NAME_MAX_LENGTH)
})

for (const [font, wide] of FONTS)
  for (const { when, query, reach, says, ways } of NOTES)
    test(`${when}, in ${font}: the bar takes at most half of the screen, and the sentence and its way on are whole`, async ({
      page,
    }) => {
      if (wide) await wideFromTheStart(page)
      for (const screen of SCREENS)
        await test.step(`${screen.width} by ${screen.height}, ${screen.text}%`, async () => {
          await onA(page, screen)
          await open(page, `&wallet=connected${query}`)
          await expect(page.locator('html')).toHaveCSS('font-size', '32px')
          if (wide) await setInAWideFont(page)
          await expect.poll(() => bar(page)).toEqual(HOLDS)
          const before = await place(page)
          await reach?.(page)
          await expect
            .poll(() => sentences(page))
            .toContainEqual(
              typeof says === 'string' ? says : expect.stringMatching(says)
            )
          await stillBox(page, dock(page))
          await expect.poll(() => bar(page)).toEqual(HOLDS)
          for (const sentence of await note(page).all()) {
            expect(await notWholeHere(sentence)).toEqual([])
            expect((await inView(sentence)).whole).toBe(true)
          }
          const alone = await dock(page).getAttribute('data-tight')
          for (const way of ways !== 'an end'
            ? ways
            : alone === null
              ? [BALANCE, WALLET]
              : [KEEP_READING]) {
            await expect(inBar(page, way)).toBeVisible()
            expect(await inView(inBar(page, way)), String(way)).toEqual(IN_VIEW)
          }
          expect(await place(page)).toEqual(before)
        })
    })

// What stands in the tip button's place while no tip can go, or one is on its
// way: a line, or a button that says a sentence. Every word of it is drawn.

/** What a part hides of its own words: a line over or under its box, and a
 * text that ends in an ellipsis (WebKit gives such a text the box it is drawn
 * in, so `unreadableWords` does not see it there). */
const hiddenWords = (part: Locator) =>
  part.evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect()
    const hidden: string[] = []
    for (const box of [el, ...el.querySelectorAll<HTMLElement>('*')])
      if (
        box.checkVisibility() &&
        getComputedStyle(box).overflowX !== 'visible' &&
        box.textContent!.trim() &&
        box.scrollWidth > box.clientWidth + 1
      )
        hidden.push(`${box.textContent!.trim()} (cut)`)
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    while (texts.nextNode())
      for (const word of texts.currentNode.textContent!.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(texts.currentNode, word.index)
        range.setEnd(texts.currentNode, word.index + word[0].length)
        const line = range.getBoundingClientRect()
        const middle = line.top + line.height / 2
        if (middle < top || middle > bottom) hidden.push(word[0])
      }
    return hidden
  })
/** The control's own place in the bar, as a reader sees it. */
const inPlace = (page: Page) =>
  dock(page)
    .locator('.qt-read__control')
    .locator('.qt-read__dock-line, .qt-button, .qt-tip__button')
    .filter({ visible: true })
/** How far the control runs past the bar's own side, in pixels. */
const pastTheSide = (page: Page) =>
  dock(page).evaluate((el) => {
    const side =
      el.getBoundingClientRect().right -
      parseFloat(getComputedStyle(el).paddingRight)
    const control = el.querySelector('.qt-read__control')!
    return control.getBoundingClientRect().right - side
  })
const SPENT = '&pay=no-balance&holds=practice&acct=passkey'
const refill = async (page: Page) => {
  await tap(page, inBar(page, /^Get practice money$/))
}

/** A tip refused for now, and then the account's tips read as stopped. */
const refusedThenStopped = async (page: Page) => {
  await press(page)
  await expect(note(page)).toContainText('Tipping is busy right now.')
  await page.evaluate(() => (window as unknown as FixturePage).__tipsStop(true))
}

type Said = {
  when: string
  query: string
  reach?: (page: Page) => Promise<void>
  says: string
  /** It answers a press: the bar over the article keeps its place. */
  keeps?: true
  /** On its side a phone's bar draws "Tip $1": the rest is only spoken. */
  upright?: true
}
const SAID: Said[] = [
  {
    when: 'a line is chosen',
    query: '',
    reach: (page) => tapLine(page, LINES.pesos),
    says: 'Tip this line $1',
    upright: true,
  },
  {
    when: 'practice money is spent',
    query: SPENT,
    says: 'Your practice money is spent. Adding your own money comes later.',
  },
  {
    when: 'practice money is on its way',
    query: `${SPENT}&refill=late`,
    reach: refill,
    says: 'Your practice money is on its way.',
    keeps: true,
  },
  {
    when: 'the shared practice budget is used up',
    query: `${SPENT}&refill=PRACTICE_BUSY`,
    reach: refill,
    says: 'There isn’t enough in the shared practice budget for this refill.',
    keeps: true,
  },
  {
    when: 'no dollar price is known',
    query: '&pay=no-price',
    says: 'Dollar amounts are not available right now, so tipping is paused.',
  },
  {
    when: 'tipping is paused',
    query: '&pay=paused',
    says: 'Tipping is paused',
  },
  {
    when: 'tips from this account are stopped',
    query: '&stopped=1',
    says: 'Tips from your balance are on hold. See your balance.',
  },
  {
    when: 'tips from this account are stopped, with a press refused before it',
    query: '&pay=not-ready',
    reach: refusedThenStopped,
    says: 'Nothing was sent. Tips from your balance are on hold. See your balance.',
  },
  {
    when: 'tipping is not available',
    query: '&pay=unavailable',
    says: 'Tipping is not available now',
  },
  {
    when: 'a tip is checked',
    query: '&pay=failed-unknown',
    reach: press,
    says: 'Checking this tip $1',
  },
  {
    when: 'an earlier tip is checked',
    query: '&recent=pending',
    says: 'Checking this tip $1',
  },
  {
    when: 'a tip would be refused again',
    query: '&pay=failed-final',
    reach: press,
    says: 'Keep reading',
  },
]
for (const [font, wide] of FONTS)
  for (const { when, query, reach, says, keeps, upright } of SAID)
    test(`${when}, in ${font}: every word in the tip button's place is drawn at large text`, async ({
      page,
    }) => {
      if (wide) await wideFromTheStart(page)
      for (const screen of [
        ...SCREENS,
        // A phone 390 px wide, at 200% page zoom.
        { width: 195, height: 422, text: 100 },
      ].filter(({ width, height }) => !upright || width < height))
        await test.step(`${screen.width} by ${screen.height}, ${screen.text}%`, async () => {
          await onA(page, screen)
          await open(page, `&wallet=connected${query}`)
          if (wide) await setInAWideFont(page)
          // At page zoom the bar stands in the page, after the article.
          await dock(page).scrollIntoViewIfNeeded()
          const { height } = await stillBox(page, dock(page))
          await reach?.(page)
          await expect
            .poll(async () =>
              (await inPlace(page).innerText()).replace(/\s+/g, ' ').trim()
            )
            .toBe(says)
          const box = await stillBox(page, dock(page))
          expect(await hiddenWords(inPlace(page))).toEqual([])
          expect(await unreadableWords(inPlace(page))).toEqual([])
          expect(await unreadableWords(fromWallet(page))).toEqual([])
          expect(await pastTheSide(page)).toBeLessThan(1)
          const { pinned, overHalf } = await bar(page)
          expect(pinned ? overHalf : 0).toBe(0)
          if (keeps && pinned)
            expect(Math.abs(box.height - height)).toBeLessThan(2)
        })
    })

// Also between the usual size and twice it, where the amounts take a row of
// their own and a sentence a third line.
for (const [font, wide] of FONTS)
  for (const { when, query, reach, says } of SAID.filter(({ says }) =>
    /^(There isn’t enough|Checking this tip)/.test(says)
  ).slice(0, 2))
    test(`${when}, in ${font}, at every text size: the bar keeps its place`, async ({
      page,
    }) => {
      if (wide) await wideFromTheStart(page)
      for (const screen of [
        { width: 320, height: 568, text: 130 },
        { width: 320, height: 568, text: 160 },
        { width: 320, height: 568, text: 200 },
        { width: 390, height: 664, text: 150 },
        { width: 390, height: 664, text: 175 },
        { width: 1280, height: 800, text: 200 },
      ])
        await test.step(`${screen.width} by ${screen.height}, ${screen.text}%`, async () => {
          await onA(page, screen)
          await open(page, query)
          if (wide) await setInAWideFont(page)
          // A bar over half of the screen stands in the page.
          await dock(page).scrollIntoViewIfNeeded()
          const before = await stillBox(page, dock(page))
          await reach!(page)
          await expect
            .poll(async () =>
              (await inPlace(page).innerText()).replace(/\s+/g, ' ').trim()
            )
            .toBe(says)
          const after = await stillBox(page, dock(page))
          expect(await hiddenWords(inPlace(page))).toEqual([])
          expect(Math.abs(after.height - before.height)).toBeLessThan(2)
        })
    })

/** The bar's height, the page's place and the tip button's lower edge, in
 * every frame from now until `stop`: how far each has moved. */
const watchBar = async (page: Page) => {
  const watch = await page.evaluateHandle(() => {
    const seen: number[][] = []
    let on = true
    const look = () => {
      const bar = document.querySelector('.qt-read__dock')!
      const button = bar.querySelector(
        '.qt-read__control .qt-tip .qt-tip__button'
      )!
      seen.push([
        bar.getBoundingClientRect().height,
        scrollY,
        button.getBoundingClientRect().bottom,
      ])
      if (on) requestAnimationFrame(look)
    }
    look()
    return () => {
      on = false
      return [0, 1, 2].map((part) => {
        const all = seen.map((each) => each[part]!)
        return Math.max(...all) - Math.min(...all)
      })
    }
  })
  return async () => {
    const [bar, page, button] = await watch.evaluate((stop) => stop())
    return { bar: bar!, page: page!, button: button! }
  }
}
for (const [font, wide] of FONTS)
  for (const [left, cents] of [
    ['whole dollars', 1840],
    ['less than a dollar', 40],
    ['one amount', 15],
  ] as const)
    test(`a tip on its way and then checked, with ${left} to choose, in ${font}: the bar, its button and the page keep their place at every text size, at the page's end too`, async ({
      page,
    }) => {
      if (wide) await wideFromTheStart(page)
      for (const { says, query } of [
        { says: 'Sending', query: '' },
        { says: 'Checking this tip', query: '&pay=failed-unknown' },
      ])
        for (const screen of [
          { width: 320, height: 568, text: 200 },
          { width: 390, height: 664, text: 175 },
          // At 200% page zoom, where the bar stands in the page.
          { width: 195, height: 422, text: 100 },
          { width: 390, height: 664, text: 100 },
        ])
          await test.step(`${says}, ${screen.width} by ${screen.height}, ${screen.text}%`, async () => {
            await onA(page, screen)
            await open(page, `&wallet=connected${query}`)
            if (wide) await setInAWideFont(page)
            // The tip waits for its answer.
            if (!query)
              await page.request.post(`/api/hold${new URL(page.url()).search}`)
            await page.evaluate(
              (cents) =>
                (
                  window as unknown as {
                    __leavesToSpend: (cents: number) => void
                  }
                ).__leavesToSpend(cents),
              cents
            )
            await expect(dock(page).locator('.qt-tip__picks')).toHaveCount(
              cents < 25 ? 0 : 1
            )
            // The amount on the button may be another now: it holds a press.
            await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
            await page.evaluate(() =>
              window.scrollTo({ top: 1e6, behavior: 'instant' })
            )
            await stillBox(page, dock(page))
            const moved = await watchBar(page)
            await press(page)
            await expect(tipButton(page)).toContainText(says)
            await stillBox(page, dock(page))
            expect(await hiddenWords(tipButton(page))).toEqual([])
            const { bar, page: scrolled, button } = await moved()
            expect(bar, 'the bar').toBeLessThan(2)
            expect(scrolled, 'the page').toBeLessThan(2)
            expect(button, 'the button').toBeLessThan(2)
          })
    })

for (const [font, wide] of FONTS)
  test(`a line chosen beside a large balance, in ${font}: the figure stands clear of Keep, and the bar in its own width, at large text`, async ({
    page,
  }) => {
    if (wide) await wideFromTheStart(page)
    for (const screen of [
      { width: 320, height: 568, text: 200 },
      { width: 390, height: 664, text: 200 },
      { width: 195, height: 422, text: 100 },
    ])
      await test.step(`${screen.width} by ${screen.height}, ${screen.text}%`, async () => {
        await onA(page, screen)
        await open(page, '&wallet=connected')
        await page.evaluate(() =>
          (
            window as unknown as { __leavesToSpend: (cents: number) => void }
          ).__leavesToSpend(123456)
        )
        if (wide) await setInAWideFont(page)
        await tapLine(page, LINES.pesos)
        const top = dock(page).locator('.qt-read__top')
        const figure = top.locator('.qt-money__figure')
        await expect(figure).toContainText('1,234.56')
        const keep = top.locator('.qt-read__acts svg').first()
        await expect(keep).toBeVisible()
        await stillBox(page, dock(page))
        const [a, b] = [(await figure.boundingBox())!, await keep.boundingBox()]
        // Beside it, or on the row above.
        expect(a.x + a.width <= b!.x || a.y + a.height <= b!.y).toBe(true)
        expect(await pastTheSide(page)).toBeLessThan(1)
      })
  })

// One screen a test: the tab keeps the first tip it began.
for (const [font, wide] of FONTS)
  for (const screen of SCREENS)
    test(`a first tip on its way, at ${screen.width} by ${screen.height} and 200% text in ${font}: each thing its button says is whole, and the bar keeps its place`, async ({
      page,
    }) => {
      if (wide) await wideFromTheStart(page)
      await page.addInitScript(passkeysOffered)
      await page.addInitScript(() => {
        // In place of the browser's own (WebKit keeps its method read-only).
        const create = async () => ({ id: 'fixture-credential' })
        Object.defineProperty(navigator, 'credentials', {
          configurable: true,
          value: { create, get: create },
        })
      })
      await onA(page, screen)
      await open(page, '&pay=signed-out&offer=high&firstTip=fixture')
      if (wide) await setInAWideFont(page)
      // A newcomer's bar rests as one row, unless it stands in the page.
      if ((await dock(page).getAttribute('data-in-flow')) === null) {
        const rest = page.locator('.qt-read__rest')
        await tap(page, rest.getByRole('link', { name: 'Tip the article' }))
        await expect(dock(page)).toHaveAttribute('data-open', '')
      }
      await dock(page).scrollIntoViewIfNeeded()
      await tap(
        page,
        dock(page).locator('.qt-read__signin').filter({ visible: true })
      )
      const second = tipButton(page).locator('.qt-tip__detail')
      await expect(second).toHaveText(newcomerWords.opening)
      const heights = new Set<number>()
      // The account stays opening here: the later words are drawn in its
      // place.
      for (const words of [
        newcomerWords.opening,
        newcomerWords.openingSlow,
        newcomerWords.money,
        newcomerWords.moneySlow,
        newcomerWords.moneyReady,
      ]) {
        await second.evaluate((el, words) => {
          el.textContent = words
        }, words)
        const { height } = await stillBox(page, dock(page))
        heights.add(Math.round(height))
        expect(await hiddenWords(tipButton(page)), words).toEqual([])
        expect(await unreadableWords(tipButton(page)), words).toEqual([])
        const { pinned, overHalf } = await bar(page)
        expect(pinned ? overHalf : 0, words).toBe(0)
      }
      expect([...heights]).toHaveLength(1)
    })

test('a line chosen, at 200% text: a pause said at the press leaves the line in view, with Keep, Share and Tip from wallet', async ({
  page,
}) => {
  await onA(page, SCREENS[0]!, true)
  await open(page, '&wallet=connected&pay=price-at-press')
  await setInAWideFont(page)
  await tapLine(page, LINES.pesos)
  // The page brings the chosen line over the bar, in steps: done first.
  const chosen = page.locator('mark.qt-mark[data-state="chosen"]').first()
  await expect(tipButton(page)).toHaveAccessibleName(/^Tip this line/)
  await stillBox(page, chosen)
  await page.waitForTimeout(300)
  const height = async () => (await dock(page).boundingBox())!.height
  const before = { ...(await place(page)), height: await height() }
  await press(page)
  await expect(note(page)).toHaveText(PRICE_PAUSE_AT_PRESS)
  await stillBox(page, dock(page))
  await expect.poll(() => bar(page)).toEqual(HOLDS)
  for (const way of [BALANCE, /^Keep/, /^Share/, WALLET])
    expect(await inView(inBar(page, way)), String(way)).toEqual(IN_VIEW)
  // The page moves for the line alone, by what the bar grew at most.
  const moved = Math.abs((await place(page)).scrolled - before.scrolled)
  expect(moved).toBeLessThanOrEqual(
    Math.max(0, (await height()) - before.height) + 0.5
  )
  const line = (await chosen.boundingBox())!
  expect(line.y + line.height).toBeLessThanOrEqual(
    (await dock(page).boundingBox())!.y
  )
})

// The keyboard and a screen reader: a small phone at 200% text, where the
// sentence has the bar to itself.

/** Tab, with WebKit's option that includes buttons (as Safari's setting). */
const nextStop = (page: Page) =>
  page.keyboard.press(
    page.context().browser()?.browserType().name() === 'webkit'
      ? 'Alt+Tab'
      : 'Tab'
  )
/** Every text the bar's status is given from here on. */
const listen = (page: Page) =>
  status(page).evaluate((el) => {
    const said: string[] = []
    Object.assign(window, { barSaid: said })
    new MutationObserver(() => {
      if (el.textContent) said.push(el.textContent)
    }).observe(el, { childList: true, characterData: true, subtree: true })
  })
const said = (page: Page) =>
  page.evaluate(() => (window as unknown as { barSaid: string[] }).barSaid)

test('a pause said at a press by keyboard: focus is on the sentence, and the way to the balance and Tip from wallet are the next stops', async ({
  page,
}) => {
  await onA(page, SCREENS[0]!)
  await open(page, '&wallet=connected&pay=price-at-press')
  await tipButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(note(page)).toHaveText(PRICE_PAUSE_AT_PRESS)
  await expect(note(page)).toBeFocused()
  // Focus reads it: the status says it no more.
  await expect(status(page)).toBeEmpty()
  await nextStop(page)
  await expect(inBar(page, BALANCE)).toBeFocused()
  await nextStop(page)
  await expect(inBar(page, WALLET)).toBeFocused()
  expect(await page.evaluate(() => scrollY)).toBe(0)
  // The balance the bar no longer draws is one press away, and focus comes
  // back to where it was opened.
  await inBar(page, BALANCE).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(inBar(page, BALANCE)).toBeFocused()
})

test('a sentence that comes while the reader reads takes no focus and moves no line; Keep reading brings the usual bar back with no request and says nothing more', async ({
  page,
}) => {
  await onA(page, SCREENS[0]!)
  await open(page, '&wallet=connected&recent=pending')
  await expect(inBar(page, /^Checking this tip/)).toBeVisible()
  await page
    .locator('#read-body p')
    .filter({ hasText: LINES.pesos })
    .evaluate((el) => el.scrollIntoView({ block: 'start' }))
  const before = await place(page)
  await listen(page)
  await earlierTipEnds(page, 'failed')
  await expect(note(page)).toHaveText(NOT_COMPLETED.earlier)
  await stillBox(page, dock(page))
  expect(await place(page)).toEqual(before)
  await expect(page.locator('body')).toBeFocused()
  expect(await said(page)).toEqual([NOT_COMPLETED.earlier])

  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await tap(page, inBar(page, KEEP_READING))
  await expect(note(page)).toHaveCount(0)
  await expect(tipButton(page)).toBeFocused()
  await expect(inBar(page, BALANCE)).toBeVisible()
  await stillBox(page, dock(page))
  expect(await place(page)).toEqual(before)
  expect(await said(page)).toEqual([NOT_COMPLETED.earlier])
  expect(requests).toEqual([])
})

test('a first tip’s end: Keep reading brings the usual bar back, with focus on its button', async ({
  page,
}) => {
  await onA(page, SCREENS[0]!)
  await open(page, '&wallet=connected&firstTipEnd=here')
  await expect(status(page)).toHaveText(FIRST_TIP_ENDED)
  await listen(page)
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  await inBar(page, KEEP_READING).focus()
  await page.keyboard.press('Enter')
  await expect(note(page)).toHaveCount(0)
  await expect(tipButton(page)).toBeFocused()
  await expect(inBar(page, BALANCE)).toBeVisible()
  expect(await said(page)).toEqual([])
  // A screen reader that moves through the bar does not meet it either.
  await expect(status(page)).toBeEmpty()
  expect(requests).toEqual([])
})

for (const [how, next] of [
  [
    'the next tip is on its way',
    async (page: Page) => {
      // No answer comes: the tip stays on its way.
      await page.route('**/api/tip*', (route) => route.abort())
      await press(page)
      await expect(tipButton(page)).toContainText('Sending')
    },
  ],
  [
    'a line is chosen',
    async (page: Page) => {
      await tapLine(page, LINES.pesos)
      await expect(inBar(page, /^Share/)).toBeVisible()
    },
  ],
] as const)
  test(`a first tip’s end goes when ${how}, and the bar’s status keeps none of its words`, async ({
    page,
  }) => {
    await onA(page, { width: 390, height: 844, text: 100 })
    await open(page, '&wallet=connected&firstTipEnd=here')
    await expect(note(page)).toHaveText(FIRST_TIP_ENDED)
    await expect(status(page)).toHaveText(FIRST_TIP_ENDED)
    await next(page)
    await expect(note(page)).toHaveCount(0)
    await expect(status(page)).toBeEmpty()
  })

test('the text size back at 100%: the sentence stands over the usual bar, with no Keep reading', async ({
  page,
}) => {
  await onA(page, SCREENS[0]!)
  await open(page, '&wallet=connected&firstTipEnd=here')
  await expect(inBar(page, KEEP_READING)).toBeVisible()
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '100%'
  })
  await expect(tipButton(page)).toBeVisible()
  await expect(inBar(page, KEEP_READING)).toBeHidden()
  await expect(note(page)).toHaveText(FIRST_TIP_ENDED)
  await expect.poll(() => bar(page)).toEqual(HOLDS)
})

test('a sentence too long for half of a very low screen: the bar stops at half, the arrow keys scroll it, and its way on is the next stop', async ({
  page,
}) => {
  await onA(page, { width: 699, height: 234, text: 100 }, true)
  await open(page, '&wallet=connected')
  await setInAWideFont(page)
  await walletNext(page, 'fee')
  await fromWallet(page).focus()
  await page.keyboard.press('Enter')
  await expect(note(page)).toHaveText(HIGH_FEE)
  await expect(note(page)).toBeFocused()
  await stillBox(page, dock(page))
  const { overHalf, under, pinned } = await bar(page)
  expect({ overHalf, pinned }).toEqual({ overHalf: 0, pinned: true })
  // The case is a real one only while the sentence does not fit.
  expect(under).toBeGreaterThan(0)
  const scrolled = () => dock(page).evaluate((el) => el.scrollTop)
  const from = await scrolled()
  await page.keyboard.press(from > 0 ? 'ArrowUp' : 'ArrowDown', { delay: 100 })
  await expect.poll(scrolled).not.toBe(from)
  expect(await page.evaluate(() => scrollY)).toBe(0)
  await nextStop(page)
  await expect(inBar(page, KEEP_READING)).toBeFocused()
  await expect.poll(() => inView(inBar(page, KEEP_READING))).toEqual(IN_VIEW)
  expect(await page.evaluate(() => scrollY)).toBe(0)
})

for (const { way, query, name } of [
  { way: 'Keep reading', query: '&firstTipEnd=here', name: KEEP_READING },
  { way: 'the way to the balance', query: '&pay=price-paused', name: BALANCE },
])
  test(`focus on ${way} stays there when the bar is measured again, and goes to the sentence when the text size gives the usual bar back`, async ({
    page,
  }) => {
    await onA(page, SCREENS[0]!)
    await open(page, `&wallet=connected${query}`)
    await inBar(page, name).focus()
    // A bar of the browser goes: a new view.
    await page.setViewportSize({ width: 320, height: 600 })
    await stillBox(page, dock(page))
    await expect(dock(page)).toHaveAttribute('data-tight', '')
    await expect(inBar(page, name)).toBeFocused()
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '100%'
    })
    await expect(dock(page)).not.toHaveAttribute('data-tight')
    await expect(note(page)).toBeFocused()
  })

test('a bar that scrolls inside keeps the place the reader scrolled it to when it is measured again', async ({
  page,
}) => {
  await onA(page, { width: 699, height: 234, text: 100 }, true)
  await open(page, '&wallet=connected')
  await setInAWideFont(page)
  await walletNext(page, 'fee')
  await pressWallet(page)
  await expect(note(page)).toHaveText(HIGH_FEE)
  await stillBox(page, dock(page))
  expect((await bar(page)).under).toBeGreaterThan(0)
  await dock(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
  const scrolled = () => dock(page).evaluate((el) => el.scrollTop)
  const at = await scrolled()
  expect(at).toBeGreaterThan(0)
  // As when any row of the bar changes.
  await dock(page).evaluate((el) => el.classList.add('measured-again'))
  await stillBox(page, dock(page))
  expect(await scrolled()).toBe(at)
})

// A pause ends by itself: the sentence goes, and the bar's buttons move to
// where it was, at a moment the reader did not choose.

/** The fixture server's count of tips asked for by this page. */
const asked = async (page: Page) => {
  const run = new URL(page.url()).searchParams.get('run')
  const answer = await page.request.get(`/api/tips?run=${run}`)
  return ((await answer.json()) as { requests: number }).requests
}
const approvals = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as Partial<FixturePage>).__walletTip?.approvals ?? 0
  )
/** The page's clock stands from here: each press is at its own time. */
const standStill = async (page: Page) =>
  page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)

const PAUSES = [
  {
    pause: 'said at a press',
    query: '&pay=price-at-press',
    reach: press,
    // By time, a moment after the press.
    end: async (page: Page) => {
      for (let step = 0; step < 60 && (await note(page).count()); step++)
        await page.clock.runFor(250)
    },
    // The next press meets the price again.
    sends: false,
  },
  {
    pause: 'found on load',
    query: '&pay=price-paused',
    reach: undefined,
    end: (page: Page) =>
      page.evaluate(() =>
        (window as unknown as { __moneyArrives: () => void }).__moneyArrives()
      ),
    sends: true,
  },
]
for (const { pause, query, reach, end, sends } of PAUSES) {
  test(`a pause ${pause} ends by itself: a tap meant for what stood there opens no wallet and sends no tip`, async ({
    page,
  }) => {
    await page.clock.install()
    await onA(page, SCREENS[0]!)
    await open(page, `&wallet=connected${query}`)
    await walletNext(page, 'decline')
    await reach?.(page)
    await expect(inBar(page, BALANCE)).toBeVisible()
    const box = await stillBox(page, inBar(page, BALANCE))
    await standStill(page)
    await end(page)
    await expect(note(page)).toHaveCount(0)
    // One of the tip buttons stands there now.
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    expect(
      await page.evaluate(
        ([x, y]) =>
          !!document.elementFromPoint(x!, y!)?.closest('.qt-tip__button'),
        [x, y]
      )
    ).toBe(true)
    await page.touchscreen.tap(x, y)
    for (const button of [tipButton(page), fromWallet(page)]) {
      const { x, y, width, height } = (await button.boundingBox())!
      await page.touchscreen.tap(x + width / 2, y + height / 2)
    }
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 300)
    await expect(note(page)).toHaveCount(0)
    expect(await approvals(page)).toBe(0)
    expect(await asked(page)).toBe(0)
    // The hold is over: one press is one press.
    await page.clock.resume()
    await page.waitForTimeout(400)
    await pressWallet(page)
    await expect(note(page)).toHaveText(
      'You cancelled in your wallet. Nothing was sent.'
    )
    expect(await approvals(page)).toBe(1)
  })

  test(`a pause ${pause} ends by itself with focus in its row: focus goes to the tip button, and an Enter meant for the row sends no tip`, async ({
    page,
  }) => {
    await page.clock.install()
    await onA(page, SCREENS[0]!)
    await open(page, `&wallet=connected${query}`)
    if (reach) {
      await tipButton(page).focus()
      await page.keyboard.press('Enter')
      // The sentence itself has it.
      await expect(note(page)).toBeFocused()
    } else await inBar(page, BALANCE).focus()
    await standStill(page)
    await end(page)
    await expect(note(page)).toHaveCount(0)
    await expect(tipButton(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Space')
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 300)
    await expect(note(page)).toHaveCount(0)
    expect(await asked(page)).toBe(0)
    await page.clock.resume()
    await page.waitForTimeout(400)
    await page.keyboard.press('Enter')
    if (sends) await expect.poll(() => asked(page)).toBe(1)
    else await expect(note(page)).toHaveText(PRICE_PAUSE_AT_PRESS)
  })
}

for (const { end, query, reach } of [
  { end: 'a first tip’s end', query: '&firstTipEnd=here', reach: undefined },
  {
    end: 'an earlier tip’s end',
    query: '&recent=pending',
    reach: (page: Page) => earlierTipEnds(page, 'failed'),
  },
])
  test(`${end}: a second tap on Keep reading opens no wallet and sends no tip`, async ({
    page,
  }) => {
    await page.clock.install()
    await onA(page, SCREENS[0]!)
    await open(page, `&wallet=connected${query}`)
    await walletNext(page, 'decline')
    await reach?.(page)
    const way = inBar(page, KEEP_READING)
    await expect(way).toBeVisible()
    const { x, y, width, height } = await stillBox(page, way)
    await standStill(page)
    // Down the whole button: a tip button stands somewhere behind it next.
    await page.touchscreen.tap(x + width / 2, y + height / 2)
    await expect(note(page)).toHaveCount(0)
    await expect(tipButton(page)).toBeFocused()
    for (const across of [0.15, 0.5, 0.85])
      await page.touchscreen.tap(x + width * across, y + height / 2)
    for (const button of [tipButton(page), fromWallet(page)]) {
      const box = (await button.boundingBox())!
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    }
    await page.keyboard.press('Enter')
    await page.clock.runFor(SELF_CLOSE_HOLD_MS - 300)
    expect(await approvals(page)).toBe(0)
    expect(await asked(page)).toBe(0)
    // The hold is over: one press is one press.
    await page.clock.resume()
    await page.waitForTimeout(400)
    await pressWallet(page)
    await expect.poll(() => approvals(page)).toBe(1)
  })

for (const text of [100, 200])
  test(`a network fee far above normal, at ${text}% text: a second tap on Keep reading does not ask again`, async ({
    page,
  }) => {
    await page.clock.install()
    await onA(page, { ...SCREENS[0]!, text })
    await open(page, '&wallet=connected')
    await walletNext(page, 'fee')
    await pressWallet(page)
    await expect(note(page)).toHaveText(HIGH_FEE)
    const { x, y, width, height } = await stillBox(
      page,
      inBar(page, KEEP_READING)
    )
    await standStill(page)
    await page.touchscreen.tap(x + width / 2, y + height / 2)
    await expect(note(page)).toHaveCount(0)
    await page.touchscreen.tap(x + width / 2, y + height / 2)
    await page.keyboard.press('Enter')
    await page.clock.resume()
    // Time enough for the fee to be read again.
    await page.waitForTimeout(1500)
    await expect(note(page)).toHaveCount(0)
    await expect(inBar(page, WALLET)).toBeVisible()
    expect(await approvals(page)).toBe(0)
    // Then a press asks, as ever.
    await walletNext(page, 'decline')
    await pressWallet(page)
    await expect.poll(() => approvals(page)).toBe(1)
  })

/** A reader with no account, their wallet tip stopped for its fee: the bar
 * says why, with Keep reading. The tip button is a link to the sign-in. */
async function stoppedWithNoAccount(page: Page, text: number) {
  // WebKit on Linux offers no passkey by itself.
  await page.addInitScript(passkeysOffered)
  await page.clock.install()
  await onA(page, { width: 390, height: 664, text })
  await open(page, '&wallet=connected&pay=signed-out')
  // A newcomer's bar rests as one row, unless it stands in the page.
  if ((await dock(page).getAttribute('data-in-flow')) === null) {
    const rest = page.locator('.qt-read__rest')
    await tap(page, rest.getByRole('link', { name: 'Tip the article' }))
    await expect(dock(page)).toHaveAttribute('data-open', '')
  }
  await walletNext(page, 'fee')
  await pressWallet(page)
  const row = page
    .locator('[data-wallet-tip]')
    .getByRole('button', { name: /Varial/ })
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await tapWallet(page, row)
  await expect(note(page)).toHaveText(HIGH_FEE)
  return stillBox(page, inBar(page, KEEP_READING))
}
const onTheArticle = async (page: Page) => {
  // Time enough for a page or a sheet to open.
  await page.waitForTimeout(700)
  expect(new URL(page.url()).pathname).toBe(ARTICLE_PATH)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
}

for (const text of [100, 200])
  for (const by of ['a tap', 'Enter'])
    test(`with no account, at ${text}% text: ${by} on the tip button right after Keep reading stays on the article, and one after that opens the sign-in once`, async ({
      page,
    }) => {
      const { x, y, width, height } = await stoppedWithNoAccount(page, text)
      const link = tipButton(page)
      const pressIt = async () => {
        if (by === 'Enter') {
          await link.focus()
          return page.keyboard.press('Enter')
        }
        const box = (await link.boundingBox())!
        await page.touchscreen.tap(
          box.x + box.width / 2,
          box.y + box.height / 2
        )
      }
      await standStill(page)
      await page.touchscreen.tap(x + width / 2, y + height / 2)
      await expect(note(page)).toHaveCount(0)
      await expect(link).toHaveAttribute('href', /signin|login/)
      await pressIt()
      await page.clock.runFor(SELF_CLOSE_HOLD_MS - 300)
      await pressIt()
      await onTheArticle(page)
      // The hold is over: one press is one press.
      await page.clock.resume()
      await page.waitForTimeout(400)
      await pressIt()
      await expect(page.locator('dialog[open]')).toHaveCount(1)
      expect(new URL(page.url()).pathname).toBe(ARTICLE_PATH)
    })

for (const text of [100, 200])
  test(`with no account, at ${text}% text: a second tap in the place of Keep reading, or on a link under it, stays on the article; after a moment the links work`, async ({
    page,
  }) => {
    const { x, y, width, height } = await stoppedWithNoAccount(page, text)
    const links = [
      dock(page).getByRole('link', { name: 'I have an account' }),
      dock(page).getByRole('link', { name: 'Terms' }),
    ]
    await standStill(page)
    await page.touchscreen.tap(x + width / 2, y + height / 2)
    await expect(note(page)).toHaveCount(0)
    // Anywhere in that place, then on each link where it is on the screen.
    for (const across of [0.15, 0.5, 0.85])
      for (const down of [0.2, 0.5, 0.8])
        await page.touchscreen.tap(x + width * across, y + height * down)
    const at = async (link: Locator) => {
      const box = (await link.boundingBox())!
      return [box.x + box.width / 2, box.y + box.height / 2] as const
    }
    for (const link of links)
      if ((await at(link))[1] < page.viewportSize()!.height)
        await page.touchscreen.tap(...(await at(link)))
    await onTheArticle(page)
    await page.clock.runFor(SELF_CLOSE_HOLD_MS)
    await page.clock.resume()
    await tap(page, links[1]!)
    await expect(page).toHaveURL(/\/terms$/)
  })

// At 200% text the end has the bar to itself, with Keep reading (above).
test('an earlier tip’s end: a press on the button that read “Checking this tip” sends nothing for a moment, then one tip', async ({
  page,
}) => {
  await page.clock.install()
  await onA(page, { width: 390, height: 664, text: 100 })
  await open(page, '&recent=pending')
  const checking = inBar(page, /^Checking this tip/)
  const { x, y, width, height } = await stillBox(page, checking)
  await standStill(page)
  await earlierTipEnds(page, 'failed')
  await expect(checking).toHaveCount(0)
  await page.touchscreen.tap(x + width / 2, y + height / 2)
  await tipButton(page).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(SELF_CLOSE_HOLD_MS - 300)
  await page.keyboard.press('Enter')
  expect(await asked(page)).toBe(0)
  await page.clock.resume()
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await expect.poll(() => asked(page)).toBe(1)
})

test('an earlier tip’s end that leaves less to spend: the amount falls, and the button takes no press for a moment', async ({
  page,
}) => {
  await page.clock.install()
  await onA(page, { width: 390, height: 664, text: 100 })
  await open(page, '&recent=pending')
  const checking = inBar(page, /^Checking this tip/)
  const { x, y, width, height } = await stillBox(page, checking)
  await standStill(page)
  await page.evaluate(() =>
    (
      window as unknown as { __leavesToSpend: (cents: number) => void }
    ).__leavesToSpend(50)
  )
  await expect(checking).toHaveCount(0)
  await expect(tipButton(page)).toHaveAccessibleName(/\$0\.10$/)
  await page.touchscreen.tap(x + width / 2, y + height / 2)
  await tipButton(page).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(SELF_CLOSE_HOLD_MS - 300)
  await page.keyboard.press('Enter')
  expect(await asked(page)).toBe(0)
  await page.clock.resume()
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await expect.poll(() => asked(page)).toBe(1)
})

test('money lands and the amount on the button rises by itself: it takes no press for a moment, then one tip', async ({
  page,
}) => {
  await page.clock.install()
  await onA(page, { width: 390, height: 664, text: 100 })
  await open(page, '')
  const leaves = (cents: number) =>
    page.evaluate(
      (cents) =>
        (
          window as unknown as { __leavesToSpend: (cents: number) => void }
        ).__leavesToSpend(cents),
      cents
    )
  await leaves(50)
  await expect(tipButton(page)).toHaveAccessibleName(/\$0\.10$/)
  await page.clock.runFor(SELF_CLOSE_HOLD_MS)
  const { x, y, width, height } = await stillBox(page, tipButton(page))
  await standStill(page)
  await leaves(150)
  await expect(tipButton(page)).toHaveAccessibleName(/\$1$/)
  await page.touchscreen.tap(x + width / 2, y + height / 2)
  await tipButton(page).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(SELF_CLOSE_HOLD_MS - 300)
  await page.keyboard.press('Enter')
  expect(await asked(page)).toBe(0)
  await page.clock.resume()
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  await expect.poll(() => asked(page)).toBe(1)
})

test('an earlier tip being checked: another amount can be tipped at once', async ({
  page,
}) => {
  await page.clock.install()
  await onA(page, { width: 390, height: 664, text: 100 })
  await open(page, '&recent=pending')
  await expect(inBar(page, /^Checking this tip/)).toBeVisible()
  await standStill(page)
  await tap(page, dock(page).locator('label').filter({ hasText: '$2' }))
  await expect(tipButton(page)).toHaveAccessibleName(/\$2$/)
  await tipButton(page).focus()
  await page.keyboard.press('Enter')
  await page.clock.runFor(300)
  await expect.poll(() => asked(page)).toBe(1)
})

// What an accessibility scan reports of the bar and of the sheets it opens
// (WCAG A and AA; a contrast it cannot decide counts too), in light and dark.
// The bar and its sheets are the real ones. A stand-in answers for the tip
// engine, the wallet and the first tip's services, so a state is reached as
// the fixture reaches it, and only what is drawn is scanned.
const NEWCOMER = '&pay=signed-out&offer=high&firstTip=fixture'
const BAR = '.qt-read__dock'
/** What the scan reports of the balance figure in the bar, and why it
 * stands. A state that shows the figure expects these two lines and no other:
 * the same rule on another element is a new line, and a repair takes the line
 * out here. */
const BALANCE_FIGURE = [
  // WCAG 2.5.3. It draws "≈ $18.40 ready to tip" and is named "about 18
  // dollars 40 ready to tip. Open balance": an amount is spoken in words, the
  // same everywhere (system/money). Known, not repaired: voice control by the
  // drawn words has not been tried on a phone.
  'label-content-name-mismatch: .qt-balance-caption__open',
  // Undecided, not too weak: the scan does not judge a text of symbols only.
  // By the colours in system/tokens.css, "≈" has 7.5 to 1 in light and 9.9 to
  // 1 in dark, where 4.5 is needed.
  'color-contrast, not decided (nonBmp): .qt-balance-caption__open > .qt-money[data-size="s"][data-tone="default"] > .qt-money__figure > .qt-money__digits[aria-hidden="true"] > .qt-money__approx',
]
const SCANNED: {
  state: string
  query?: string
  reach?: (page: Page) => Promise<void>
  /** What is scanned once it is drawn. */
  part?: string
  /** Words the state has, so that no other state is scanned for it. */
  has: string | RegExp
  /** Findings that are known, word for word. */
  known?: string[]
}[] = [
  { state: 'the bar at rest', has: /Tip Tomás \$1/, known: BALANCE_FIGURE },
  {
    state: 'a line chosen',
    reach: (page) => tapLine(page, LINES.pesos),
    has: /Tip this line/,
    known: BALANCE_FIGURE,
  },
  {
    state: 'a newcomer’s row',
    query: NEWCOMER,
    part: '.qt-read__rest',
    has: 'Tip the article',
  },
  {
    state: 'a newcomer’s bar, open',
    query: NEWCOMER,
    reach: async (page) => {
      const rest = page.locator('.qt-read__rest')
      await tap(page, rest.getByRole('link', { name: 'Tip the article' }))
      await expect(dock(page)).toHaveAttribute('data-open', '')
    },
    has: /Use a wallet/,
  },
  {
    state: 'a tip refused',
    query: '&pay=failed',
    reach: press,
    has: /You were not charged\./,
  },
  {
    state: 'a tip being checked',
    query: '&pay=failed-unknown',
    reach: press,
    has: /Checking this tip/,
  },
  {
    state: 'a wallet tip declined',
    query: '&wallet=connected',
    reach: async (page) => {
      await walletNext(page, 'decline')
      await pressWallet(page)
    },
    has: 'You cancelled in your wallet. Nothing was sent.',
  },
  {
    state: 'the choice of a wallet',
    reach: pressWallet,
    part: '[data-wallet-tip]',
    has: 'Stellar testnet. No cash value.',
  },
  {
    state: 'the first-tip sheet',
    // The passkey is late, so the press opens the sheet.
    query: `${NEWCOMER}&wallets=phone&prepareMs=6000`,
    reach: async (page) => {
      await tapLine(page, LINES.pesos)
      await tap(
        page,
        dock(page).locator('.qt-read__signin').filter({ visible: true })
      )
    },
    part: '.qt-newcomer',
    has: 'Create a passkey and tip $1',
  },
  {
    state: 'the receipt',
    reach: press,
    part: '.qt-receipt',
    has: /97\.5% goes to Tomás\./,
  },
]

test('the scan reports a text that is too weak and one it cannot decide, each with its reason', async ({
  page,
}) => {
  await page.setContent(`<!doctype html><html lang="en"><title>Scan</title>
    <main style="background: #ffffff">
      <p id="weak" style="color: #999999">Weak words</p>
      <p id="shaded" style="color: #111111; background-image:
        linear-gradient(#ffffff, #eeeeee)">Words on a gradient</p>
      <p style="color: #111111">Strong words</p>
    </main></html>`)
  expect(await contrastScan(page, 'main')).toEqual([
    'color-contrast, too weak (#999999 on #ffffff; 2.84 of 4.5:1; with main): #weak',
    // On a gradient the scan names neither colour.
    'color-contrast, not decided (bgGradient; with #shaded): #shaded',
  ])
})

for (const { state, query, reach, part = BAR, has, known = [] } of SCANNED)
  for (const colorScheme of ['light', 'dark'] as const)
    test(`${state}, in ${colorScheme}: an accessibility scan reports nothing new`, async ({
      page,
    }) => {
      // Still: a colour on its way to another is not the one that is read.
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      await page.addInitScript(passkeysOffered)
      await open(page, query)
      await reach?.(page)
      const drawn = page.locator(part).filter({ visible: true })
      await expect(drawn).toContainText(has)
      await stillBox(page, drawn)
      expect(await contrastScan(page, part)).toEqual(known)
    })
