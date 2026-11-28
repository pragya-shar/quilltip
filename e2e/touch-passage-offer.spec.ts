import { test, expect, type Locator, type Page } from '@playwright/test'

/**
 * Passage selection on a touch screen (#665). A long press selects one word
 * and the finger lifts; the reader then drags the selection handles. The
 * passage slip must not open at the first step.
 *
 * What this proves: the reader's state machine for this event order, with
 * synthetic touch events and a scripted Range, on the real article reader
 * (the passage-touch fixture, no backend). What it does not prove: a real
 * long press, a real handle drag, or whether the offer covers a handle.
 * Those are checked by hand in Safari on the iOS Simulator.
 *
 *   bun e2e/fixtures/passage-touch/server.mjs
 *   PASSAGE_TOUCH_FIXTURES=1 bunx playwright test --config e2e/fixtures/passage-touch/playwright.config.ts
 */
test.skip(
  process.env.PASSAGE_TOUCH_FIXTURES !== '1',
  'Start e2e/fixtures/passage-touch/server.mjs and set PASSAGE_TOUCH_FIXTURES=1.'
)

// Select the first `words` words of the paragraph, as the browser does after
// a long press (one word) or a drag of the selection handles (more words).
async function selectWords(paragraph: Locator, words: number) {
  return paragraph.evaluate((element, count) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const text = walker.nextNode() as Text | null
    if (!text) throw new Error('No text in the paragraph')
    const value = text.textContent ?? ''
    let end = 0
    for (let seen = 0; seen < count && end < value.length; ) {
      const next = value.indexOf(' ', end + 1)
      end = next === -1 ? value.length : next
      seen += 1
    }
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, end)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    return range.toString()
  }, words)
}

async function open(page: Page, query = '') {
  await page.goto(`/${query}`)
  const paragraph = page.locator('.highlightable-article .tiptap p').first()
  await expect(paragraph).toBeVisible()
  return {
    paragraph,
    slip: page.getByRole('dialog', { name: 'Create highlight', exact: true }),
    offer: page.getByRole('button', { name: 'Keep these words', exact: true }),
  }
}

/**
 * Two frames: the frame a step asked for has run. The reader reads the
 * selection in one requestAnimationFrame after the event that changed it
 * (the lift, or a selection change); the second frame starts only after the
 * first frame's callbacks ran, so after two frames that read is done.
 */
const twoFrames = (scope: Locator) =>
  scope.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(null)))
      )
  )

/**
 * A long press: the finger lands, one word is selected, the finger lifts.
 * The lift asks for a frame to read the final selection; a person reaches
 * for the offer after it, so the helper waits for it. The test that holds
 * that frame covers a page too busy to run it in time (#744).
 */
async function longPress(paragraph: Locator, end: 'touchend' | 'touchcancel') {
  await paragraph.dispatchEvent('touchstart')
  await selectWords(paragraph, 1)
  await paragraph.dispatchEvent(end)
  await twoFrames(paragraph)
}

/**
 * Before the page loads: frame callbacks asked for while `__holdFrames` is on
 * wait until `__releaseFrames()`, as on a page too busy to run them.
 */
function holdFrames() {
  const w = window as unknown as {
    __holdFrames: boolean
    __releaseFrames: () => void
  }
  const raf = window.requestAnimationFrame.bind(window)
  const held: FrameRequestCallback[] = []
  w.__holdFrames = false
  window.requestAnimationFrame = (callback) => {
    if (!w.__holdFrames) return raf(callback)
    held.push(callback)
    return 0
  }
  w.__releaseFrames = () => {
    for (const callback of held.splice(0)) raf(callback)
  }
}

/** The long press's lift, with the frame its handler asks for held. */
async function liftHoldingItsFrame(paragraph: Locator) {
  await paragraph.evaluate((element) => {
    const w = window as unknown as { __holdFrames: boolean }
    w.__holdFrames = true
    element.dispatchEvent(
      new TouchEvent('touchend', { bubbles: true, cancelable: true })
    )
    w.__holdFrames = false
  })
}

/** A press on the offer that empties the native selection, as some browsers do. */
async function pressClearingSelection(offer: Locator) {
  // Wait for the selectionchange event itself, not a frame: it is its own
  // task, so a frame can pass before it is dispatched.
  await offer.evaluate(
    (button) =>
      new Promise((resolve) => {
        document.addEventListener('selectionchange', () => resolve(null), {
          once: true,
        })
        button.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            pointerType: 'touch',
          })
        )
        window.getSelection()?.removeAllRanges()
      })
  )
}

for (const [who, query] of [
  ['signed out', ''],
  ['signed in', '?auth=in'],
] as const) {
  test(`${who}: a long press does not open the passage slip; the offer opens it with the grown selection`, async ({
    page,
  }) => {
    const { paragraph, slip, offer } = await open(page, query)
    await longPress(paragraph, 'touchend')
    // The defect: the slip opened here with one word, over the handles.
    await expect(slip).toBeHidden()
    await expect(offer).toBeVisible()

    // The handles move; the page sees selection changes only.
    const passage = await selectWords(paragraph, 8)
    await expect(slip).toBeHidden()
    await expect(offer).toBeVisible()

    await offer.tap()
    await expect(slip).toBeVisible()
    await expect(slip.locator('blockquote')).toContainText(passage.trim())
    await expect(offer).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(slip).toBeHidden()
  })
}

// The offer follows each selection change, so it is up before any touch end.
// A cancelled long press must still end the drag: otherwise the next keyboard
// selection, which waits for the drag to end, never opens the slip.
test('after a long press that ends in a touch cancel, a keyboard selection opens the slip', async ({
  page,
}) => {
  const { paragraph, slip, offer } = await open(page)
  await longPress(paragraph, 'touchcancel')
  await expect(offer).toBeVisible()
  await expect(slip).toBeHidden()
  const editor = page.locator('.highlightable-article .tiptap')
  await editor.focus()
  await paragraph.evaluate((element) => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 0)
    range.collapse(true)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.keyboard.press('Shift+End')
  await expect(slip).toBeVisible()
})

test('a tap in the article that clears the selection withdraws the offer', async ({
  page,
}) => {
  const { paragraph, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  await expect(offer).toBeVisible()
  // The offer follows the selection: a tap that keeps it (as iOS can) keeps
  // the offer; a tap that collapses it withdraws the offer.
  await paragraph.dispatchEvent('touchstart')
  await paragraph.evaluate((element) => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 0)
    range.collapse(true)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await paragraph.dispatchEvent('touchend')
  await expect(offer).toBeHidden()
})

test('a tap outside the article withdraws the offer, so no stale words open', async ({
  page,
}) => {
  const { paragraph, slip, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  await expect(offer).toBeVisible()
  // A tap outside clears the page's selection; the editor keeps its own.
  await page.getByText('Below the article.').tap()
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await expect(offer).toBeHidden()
  await expect(slip).toBeHidden()
})

test('a long press that ends in a pointer cancel still offers the passage', async ({
  page,
}) => {
  const { paragraph, slip, offer } = await open(page)
  await paragraph.dispatchEvent('touchstart')
  await selectWords(paragraph, 1)
  await page.evaluate(() =>
    document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }))
  )
  await expect(slip).toBeHidden()
  await expect(offer).toBeVisible()
})

test('a press on the offer that clears the selection still opens the slip with the passage', async ({
  page,
}) => {
  const { paragraph, slip, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  const passage = await selectWords(paragraph, 6)
  await expect(offer).toBeVisible()
  // The offer reads the six words in one frame after their selection
  // change (the follower's requestAnimationFrame). Nothing on the page shows
  // its words, so wait for that read: two frames, as twoFrames explains.
  await twoFrames(paragraph)
  // Some browsers clear the native selection when the button is pressed.
  await pressClearingSelection(offer)
  await expect(offer).toBeVisible()
  // Finish the same press: the release and the click on the same button.
  await offer.dispatchEvent('pointerup', { pointerType: 'touch' })
  await offer.dispatchEvent('click')
  await expect(slip).toBeVisible()
  await expect(slip.locator('blockquote')).toContainText(passage.trim())
})

// A page busy past the lift's frame (#744): the press on the offer comes
// first and the browser empties the selection; the lift's frame runs after.
// It must not withdraw the offer, or the tap on it does nothing.
test('a press that comes before the long press frame keeps the offer and opens the slip', async ({
  page,
}) => {
  await page.addInitScript(holdFrames)
  const { paragraph, slip, offer } = await open(page)
  await paragraph.dispatchEvent('touchstart')
  await selectWords(paragraph, 1)
  await liftHoldingItsFrame(paragraph)
  const passage = await selectWords(paragraph, 6)
  await expect(offer).toBeVisible()
  await twoFrames(paragraph)
  await pressClearingSelection(offer)
  // Now the page catches up: the lift's frame runs.
  await page.evaluate(() =>
    (window as unknown as { __releaseFrames: () => void }).__releaseFrames()
  )
  await twoFrames(paragraph)
  await expect(offer).toBeVisible()
  await offer.dispatchEvent('pointerup', { pointerType: 'touch' })
  await offer.dispatchEvent('click')
  await expect(slip).toBeVisible()
  await expect(slip.locator('blockquote')).toContainText(passage.trim())
})

// The lift's frame skips its read while the offer is pressed. A press that
// ends without a click leaves the offer to the selection follower, which
// reads the next selection change once the press is over.
test('after a press that ends without a click, the next selection change still updates the offer', async ({
  page,
}) => {
  await page.addInitScript(holdFrames)
  const { paragraph, offer } = await open(page)
  await paragraph.dispatchEvent('touchstart')
  await selectWords(paragraph, 1)
  await liftHoldingItsFrame(paragraph)
  await selectWords(paragraph, 6)
  await expect(offer).toBeVisible()
  await offer.dispatchEvent('pointerdown', { pointerType: 'touch' })
  await page.evaluate(() =>
    (window as unknown as { __releaseFrames: () => void }).__releaseFrames()
  )
  await offer.dispatchEvent('pointerup', { pointerType: 'touch' })
  // The press guard lasts 500 ms past the release (releaseOfferPress).
  await page.waitForTimeout(600)
  // Only the selection changes (a touch in the article would close the
  // offer itself): the follower sees it collapse and withdraws the offer.
  await paragraph.evaluate((element) => {
    const range = document.createRange()
    range.setStart(element.firstChild!, 0)
    range.collapse(true)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await expect(offer).toBeHidden()
})

/** The offer, pressed and released, opens the slip with these words. */
async function tapOffer(page: Page, offer: Locator, words: string) {
  await offer.dispatchEvent('pointerdown', { pointerType: 'touch' })
  await offer.dispatchEvent('pointerup', { pointerType: 'touch' })
  await offer.dispatchEvent('click')
  const slip = page.getByRole('dialog', {
    name: 'Create highlight',
    exact: true,
  })
  await expect(slip).toBeVisible()
  await expect(slip.locator('blockquote')).toContainText(words.trim())
}

// A press on the offer whose release never reaches the offer must not keep
// later offers away, or freeze the offer on old words (#751). The stale
// offer holds two words and the new selection six, so a slip with the old
// words fails the last check.
test('a press on the offer closed by a second touch does not keep later offers away', async ({
  page,
}) => {
  const { paragraph, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  await selectWords(paragraph, 2)
  await expect(offer).toBeVisible()
  // The first finger presses the offer; a second touch lands in the article
  // and closes the offer before the first finger lifts.
  await offer.dispatchEvent('pointerdown', { pointerType: 'touch' })
  await paragraph.dispatchEvent('touchstart')
  await expect(offer).toBeHidden()
  // That second touch becomes a long press of its own.
  const passage = await selectWords(paragraph, 6)
  await paragraph.dispatchEvent('touchend')
  await twoFrames(paragraph)
  await expect(offer).toBeVisible()
  await tapOffer(page, offer, passage)
})

// The same leak with real touch input (CDP, Chromium only: Playwright drives
// no multi-touch in WebKit). It records which releases the engine delivers
// to the document when the pressed offer unmounts, as data for #751; the
// guard does not depend on them (it also resets and expires by age).
test('real touch: what the engine delivers when the pressed offer closes (#751)', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'CDP touch input is Chromium only.')
  const { paragraph, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  await selectWords(paragraph, 2)
  await expect(offer).toBeVisible()
  await page.evaluate(() => {
    const seen: string[] = []
    ;(window as unknown as { __released: string[] }).__released = seen
    for (const type of [
      'pointerup',
      'pointercancel',
      'touchend',
      'touchcancel',
    ])
      document.addEventListener(
        type,
        (event) => {
          const target = event.target as Element
          seen.push(
            `${type} on ${target.tagName.toLowerCase()}${target.className ? `.${String(target.className).split(' ')[0]}` : ''}${target.isConnected ? '' : ' (detached)'}`
          )
        },
        true
      )
  })
  const cdp = await page.context().newCDPSession(page)
  const o = (await offer.boundingBox())!
  const p = (await paragraph.boundingBox())!
  const onOffer = { x: o.x + o.width / 2, y: o.y + o.height / 2, id: 0 }
  const inArticle = { x: p.x + 20, y: p.y + 10, id: 1 }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [onOffer],
  })
  // A second finger in the article closes the offer while the first holds it.
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [onOffer, inArticle],
  })
  await expect(offer).toBeHidden()
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  })
  const released = await page.evaluate(
    () => (window as unknown as { __released: string[] }).__released
  )
  test.info().annotations.push({
    type: 'released at the document',
    description: released.join('; ') || 'nothing',
  })
  console.log(`DELIVERED ${browserName}: ${released.join('; ') || 'nothing'}`)
  // Whatever arrived, a fresh long press offers the new words.
  await paragraph.dispatchEvent('touchstart')
  const passage = await selectWords(paragraph, 6)
  await paragraph.dispatchEvent('touchend')
  await twoFrames(paragraph)
  await expect(offer).toBeVisible()
  await tapOffer(page, offer, passage)
})

/** A mouse press on the offer released off it: the offer hears nothing. */
async function mousePressReleasedOff(page: Page, offer: Locator) {
  await offer.dispatchEvent('pointerdown', { pointerType: 'mouse' })
  await page.evaluate(() => {
    document.body.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' })
    )
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
  // Past the grace after the release.
  await page.waitForTimeout(600)
}

test('a mouse press on the offer released off it does not keep later offers away', async ({
  page,
}) => {
  const { paragraph, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  await selectWords(paragraph, 2)
  await expect(offer).toBeVisible()
  await mousePressReleasedOff(page, offer)
  // A new long press in the article.
  await paragraph.dispatchEvent('touchstart')
  const passage = await selectWords(paragraph, 6)
  await paragraph.dispatchEvent('touchend')
  await twoFrames(paragraph)
  await expect(offer).toBeVisible()
  await tapOffer(page, offer, passage)
})

// iOS moves the selection handles with no touch event in the article: only
// the release at the document can end the press before the offer follows.
test('after a press released off the offer, a handle drag still moves the offer to the new words', async ({
  page,
}) => {
  const { paragraph, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  await selectWords(paragraph, 2)
  await expect(offer).toBeVisible()
  await mousePressReleasedOff(page, offer)
  // The handles move: a selection change, no touch event.
  const passage = await selectWords(paragraph, 6)
  await twoFrames(paragraph)
  await tapOffer(page, offer, passage)
})

// A finger that rests on the offer past the guard's maximum, then lifts, in
// a browser that empties the selection on the release: the grace after the
// release still keeps the offer for the click (offerPress.ts).
test('a press held past the maximum, released with the selection emptied, still opens the slip', async ({
  page,
}) => {
  const { paragraph, slip, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  const passage = await selectWords(paragraph, 6)
  await expect(offer).toBeVisible()
  await twoFrames(paragraph)
  await offer.dispatchEvent('pointerdown', { pointerType: 'touch' })
  // Past OFFER_PRESS_MAX_MS (5000 ms).
  await page.waitForTimeout(5300)
  await offer.evaluate(
    (button) =>
      new Promise((resolve) => {
        document.addEventListener('selectionchange', () => resolve(null), {
          once: true,
        })
        button.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' })
        )
        window.getSelection()?.removeAllRanges()
      })
  )
  await twoFrames(paragraph)
  await expect(offer).toBeVisible()
  await offer.dispatchEvent('click')
  await expect(slip).toBeVisible()
  await expect(slip.locator('blockquote')).toContainText(passage.trim())
})

// The editor keeps its own selection when the page's selection leaves the
// article, so only the selection follower withdraws the offer then. After a
// press released off the offer it must still be listening.
test('after a press released off the offer, a selection cleared outside the article withdraws it', async ({
  page,
}) => {
  const { paragraph, slip, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  await selectWords(paragraph, 2)
  await expect(offer).toBeVisible()
  await mousePressReleasedOff(page, offer)
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await expect(offer).toBeHidden()
  await expect(slip).toBeHidden()
})

// Some browsers empty the selection on the release, not the press. The press
// still guards the offer for a moment after the release, so the click that
// follows opens the slip (the grace in offerPress.ts).
test('a selection emptied after the release still lets the click open the slip', async ({
  page,
}) => {
  const { paragraph, slip, offer } = await open(page)
  await longPress(paragraph, 'touchend')
  const passage = await selectWords(paragraph, 6)
  await expect(offer).toBeVisible()
  await twoFrames(paragraph)
  await offer.dispatchEvent('pointerdown', { pointerType: 'touch' })
  await offer.dispatchEvent('pointerup', { pointerType: 'touch' })
  await offer.evaluate(
    () =>
      new Promise((resolve) => {
        document.addEventListener('selectionchange', () => resolve(null), {
          once: true,
        })
        window.getSelection()?.removeAllRanges()
      })
  )
  await twoFrames(paragraph)
  await expect(offer).toBeVisible()
  await offer.dispatchEvent('click')
  await expect(slip).toBeVisible()
  await expect(slip.locator('blockquote')).toContainText(passage.trim())
})
