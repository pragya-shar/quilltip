import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test'
import { PRESS_HOLD_MS } from '../system/pressGuard'

// A sheet whose code does not arrive, on a production build (the real
// bundler, its chunk cache and its own retry; scripts/app-checks): what the
// reader is told, and that Try again, an open after a failure and the
// connection coming back each load the code afresh. The write desk's
// Publish sheet loads its code on first open.

test.skip(
  !process.env.NO_SCRIPT_CHECK,
  'Needs a production build (bun scripts/app-checks/run.ts)'
)

const CODE = /\/_next\/static\/.*\.js(\?|$)/

type Block = 'abort' | '404' | 'script-only'

/** Fails every code file the page has not loaded yet: aborted (no
 * answer), answered 404 (an earlier version's file), or aborted for the
 * script but answered for a check of the file (a passing fault). Returns
 * how often each was asked for, and the release. */
async function blockNewCode(page: Page, how: Block) {
  const loaded = new Set(
    await page.evaluate(() =>
      performance.getEntriesByType('resource').map((entry) => entry.name)
    )
  )
  const asked = new Map<string, number>()
  const handler = async (route: Route) => {
    const request = route.request()
    const url = request.url().split('?')[0]!
    if (loaded.has(request.url()) || loaded.has(url)) return route.continue()
    asked.set(url, (asked.get(url) ?? 0) + 1)
    if (how === '404')
      return route.fulfill({ status: 404, contentType: 'text/plain', body: '' })
    if (how === 'script-only' && request.method() === 'HEAD')
      return route.continue()
    return route.abort('failed')
  }
  await page.route(CODE, handler)
  return { asked, release: () => page.unroute(CODE, handler) }
}

function pageErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/** The fixture article with a line chosen: its Share sheet's code is
 * the only code a press on Share loads. */
/** The write desk with a new draft open, its Publish sheet's code not
 * loaded yet; with `words`, a title and a line typed. Returns Publish. */
async function deskReady(page: Page, { words = true } = {}) {
  await page.goto('/write/new')
  const article = page.getByRole('textbox', { name: 'Article' })
  await expect(article).toBeVisible()
  await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
  if (words) {
    await page.getByLabel('Title').fill('Kept through a reload')
    await article.click()
    await page.keyboard.type('Typed just before Publish.')
  }
  await page.waitForLoadState('networkidle')
  return page.getByRole('button', { name: 'Publish' })
}

const publishSheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Publish', exact: true })

async function openPublish(page: Page, publish: Locator) {
  await publish.click()
  return publishSheet(page)
}

/** The sheet's own body (checking, or the name and link). */
const body = (sheet: Locator) => sheet.locator('.qt-write-publish')

test('no answer for the code while online: the connection, nothing sent, tried four times; Try again loads it', async ({
  page,
}) => {
  const errors = pageErrors(page)
  const publish = await deskReady(page)
  const block = await blockNewCode(page, 'abort')
  const sheet = await openPublish(page, publish)
  // The browser says it is online: not "offline", whose try by itself
  // would wait for a connection event that does not come.
  await expect(sheet.getByText('This did not load')).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    sheet.getByText('Check your connection. Nothing was sent.')
  ).toBeVisible()
  await expect(sheet.locator('[data-error]')).toHaveAttribute(
    'data-error',
    'network:ChunkLoadError'
  )
  // The bundler tries each file twice; the sheet once more after a wait.
  // (The modal's viewport helper is not the sheet's: tried twice, and
  // its failure is no page error.)
  expect(Math.max(...block.asked.values())).toBeGreaterThanOrEqual(4)
  const failed = [...block.asked.keys()]
  await block.release()
  const again = new Set<string>()
  page.on('request', (request) => again.add(request.url().split('?')[0]!))
  await sheet.getByRole('button', { name: 'Try again' }).click()
  await expect(body(sheet)).toBeVisible()
  await expect(sheet.locator('[data-error]')).toHaveCount(0)
  expect(failed.filter((url) => again.has(url)).length).toBeGreaterThan(0)
  // A modal's own lazy part failing is no page error.
  expect(errors).toEqual([])
})

test('offline, the sheet says so and loads by itself when the connection comes back', async ({
  page,
  context,
}) => {
  const publish = await deskReady(page)
  await context.setOffline(true)
  const sheet = await openPublish(page, publish)
  await expect(sheet.getByText('You’re offline')).toBeVisible({
    timeout: 15_000,
  })
  // Focus on Try again: the try by itself keeps it in the sheet.
  await sheet.getByRole('button', { name: 'Try again' }).focus()
  await context.setOffline(false)
  await expect(body(sheet)).toBeVisible()
  await expect(sheet.getByText('You’re offline')).toHaveCount(0)
  expect(
    await page.evaluate(
      () => document.activeElement?.closest('dialog') !== null
    )
  ).toBe(true)
})

test('closed on the failure and opened again, the sheet loads afresh', async ({
  page,
}) => {
  const publish = await deskReady(page)
  const block = await blockNewCode(page, 'abort')
  let sheet = await openPublish(page, publish)
  await expect(sheet.locator('[data-error]')).toBeVisible({ timeout: 15_000 })
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await block.release()
  // A pointer press within PRESS_HOLD_MS of a modal closing does nothing
  // (system/pressGuard): the reader's next open comes later.
  await page.waitForTimeout(PRESS_HOLD_MS + 100)
  sheet = await openPublish(page, publish)
  await expect(body(sheet)).toBeVisible()
  await expect(sheet.locator('[data-error]')).toHaveCount(0)
})

test('code the server still has: the connection sentence, and Try again', async ({
  page,
}) => {
  const publish = await deskReady(page)
  await blockNewCode(page, 'script-only')
  const sheet = await openPublish(page, publish)
  await expect(sheet.getByText('This did not load')).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    sheet.getByText('Check your connection. Nothing was sent.')
  ).toBeVisible()
  await expect(sheet.locator('[data-error]')).toHaveAttribute(
    'data-error',
    'network:ChunkLoadError'
  )
  await expect(sheet.getByRole('button', { name: 'Try again' })).toBeVisible()
})

test('code an earlier version had (404), nothing typed yet: updated, Reload, and no claim about a draft', async ({
  page,
}) => {
  const publish = await deskReady(page, { words: false })
  const block = await blockNewCode(page, '404')
  const sheet = await openPublish(page, publish)
  await expect(sheet.getByText('Quilltip has been updated')).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    sheet.getByText('Reload to continue.', { exact: true })
  ).toBeVisible()
  await expect(sheet.getByText(/draft/)).toHaveCount(0)
  await expect(sheet.locator('[data-error]')).toHaveAttribute(
    'data-error',
    'gone:ChunkLoadError'
  )
  await expect(sheet.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  await block.release()
  await sheet.getByRole('button', { name: 'Reload' }).click()
  await page.waitForLoadState('load')
  await expect(publishSheet(page)).toHaveCount(0)
})

test('on the write desk, a 404 for Publish says the draft is saved, and it is there after Reload', async ({
  page,
}) => {
  await page.goto('/write/new')
  const article = page.getByRole('textbox', { name: 'Article' })
  await expect(article).toBeVisible()
  await expect(page).toHaveURL(/\/write\/l-[0-9a-f-]{36}$/)
  await page.getByLabel('Title').fill('Kept through a reload')
  await article.click()
  await page.keyboard.type('Typed just before Publish.')
  await page.waitForLoadState('networkidle')
  const block = await blockNewCode(page, '404')
  await page.getByRole('button', { name: 'Publish' }).click()
  const sheet = page.getByRole('dialog', { name: 'Publish', exact: true })
  await expect(sheet.getByText('Quilltip has been updated')).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    sheet.getByText('Reload to continue. Your draft is saved.')
  ).toBeVisible()
  const address = page.url()
  await block.release()
  await sheet.getByRole('button', { name: 'Reload' }).click()
  await expect(page).toHaveURL(address)
  await expect(page.getByLabel('Title')).toHaveValue('Kept through a reload')
  await expect(page.getByRole('textbox', { name: 'Article' })).toContainText(
    'Typed just before Publish.'
  )
})

// The modal history's steps are out of the first load
// (system/modalHistory.ts): a page that loads on an entry above a closed
// sheet's asks for them only when Back lands on a modal's entry. Holding
// their file shows what the reader's next Backs and links do meanwhile.

/** The steps' file: the only one that defines these three methods
 * (system/modalHistorySteps.ts). `popped` may take more than one
 * argument, so its list is read up to the body. */
const isSteps = (code: string) =>
  code.includes('settle(){') &&
  code.includes('restored(){') &&
  /popped\([^{]*\)\{/.test(code)

/** Holds the steps' file until release; every other file goes through.
 * Returns the held addresses and the release. */
async function holdSteps(page: Page) {
  const held: string[] = []
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route(CODE, async (route) => {
    const response = await route.fetch()
    const body = await response.text()
    if (isSteps(body)) {
      held.push(route.request().url())
      await gate
    }
    await route.fulfill({ response, body })
  })
  return { held, release }
}

/** The end of a case that held the steps: the page may still ask for other
 * files, and a request open when the test ends would fail it. */
const letGo = (page: Page) => page.unrouteAll({ behavior: 'ignoreErrors' })

type Watched = {
  __pops: number
  __ran: string[]
  __pageBacks: number
  __testBack: boolean
}

/** Counts, in each document: Back and Forward, the scripts that ran, and
 * the page's own calls of history.back() (not this test's). */
async function watchDocument(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as Watched
    w.__pops = 0
    w.__ran = []
    w.__pageBacks = 0
    w.__testBack = false
    const browserBack = window.history.back.bind(window.history)
    window.history.back = () => {
      if (!w.__testBack) w.__pageBacks += 1
      browserBack()
    }
    window.addEventListener('popstate', () => {
      w.__pops += 1
    })
    document.addEventListener(
      'load',
      (event) => {
        if (event.target instanceof HTMLScriptElement)
          w.__ran.push(event.target.src)
      },
      true
    )
  })
}
const pops = (page: Page) =>
  page.evaluate(() => (window as unknown as Watched).__pops)
const pageBacks = (page: Page) =>
  page.evaluate(() => (window as unknown as Watched).__pageBacks)
const where = (page: Page) =>
  page.evaluate(() => ({
    address: window.location.href,
    state: JSON.stringify(window.history.state),
  }))

/** Back by script, once, and waits for its popstate in this document. */
async function back(page: Page) {
  const before = await pops(page)
  await page.evaluate(() => {
    const w = window as unknown as Watched
    w.__testBack = true
    window.history.back()
    w.__testBack = false
  })
  await expect.poll(() => pops(page)).toBe(before + 1)
}

/** A link in the main navigation, by the keyboard: a sheet's close holds
 * pointer presses for a moment (system/pressGuard.ts). */
async function follow(page: Page, name: string) {
  const link = page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name, exact: true })
  await link.focus()
  await page.keyboard.press('Enter')
}

/** Lets the held file through and waits until it has run, and a task after
 * it: by then the steps have done what they do when they arrive. */
async function letThrough(
  page: Page,
  hold: { held: string[]; release: () => void }
) {
  hold.release()
  await expect
    .poll(() =>
      page.evaluate(
        (held) =>
          held.every((url) =>
            (window as unknown as Watched).__ran.includes(url)
          ),
        hold.held
      )
    )
    .toBe(true)
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

/** Waits until the page's script has taken over the main navigation, and
 * two frames after it, so the shell's effects (its history listener) ran. */
async function hydrated(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect
    .poll(() =>
      nav.evaluate((node) =>
        Object.keys(node).some((key) => key.startsWith('__reactFiber$'))
      )
    )
    .toBe(true)
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      )
  )
}

/** Today, then the Sign in sheet opened and closed by its own control (a
 * closed entry), then Write by a link; the page loads again there, so the
 * steps are not here (a part the page loads later that holds them is held
 * too). Returns Write's first address. */
async function closedSheetUnderReload(page: Page) {
  await page.goto('/write')
  await page.waitForLoadState('networkidle')
  const first = page.url()
  await follow(page, 'Today')
  await expect(page).toHaveURL(/\/$/)
  await page.waitForLoadState('networkidle')
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Sign in' })
    .click()
  const sheet = page.getByRole('dialog', { name: 'Sign in to Quilltip' })
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window.history.state as { qtModalClosed?: boolean } | null)
            ?.qtModalClosed
      )
    )
    .toBe(true)
  await follow(page, 'Write')
  await expect(page).toHaveURL(/\/write$/)
  await watchDocument(page)
  const hold = await holdSteps(page)
  await page.reload()
  await hydrated(page)
  return { first, hold }
}

test('two Backs while the history steps load, past a closed sheet: the reader stays on the page reached, and the next Back moves one page', async ({
  page,
}) => {
  const { first, hold } = await closedSheetUnderReload(page)
  // Onto the closed sheet's entry: the steps are asked for, and held.
  await back(page)
  await expect.poll(() => hold.held.length).toBeGreaterThan(0)
  // Onto the page under it.
  await back(page)
  const reached = await where(page)
  await letThrough(page, hold)
  expect(await pageBacks(page)).toBe(0)
  expect(await where(page)).toEqual(reached)
  expect(await pops(page)).toBe(2)
  // The next Back moves one page, as usual (in either document).
  await page.evaluate(() => {
    const w = window as unknown as Watched
    w.__testBack = true
    window.history.back()
    w.__testBack = false
  })
  await expect(page).toHaveURL(first)
  await letGo(page)
})

test('Back onto a closed sheet, then a link, while the history steps load: the reader stays on the link’s page', async ({
  page,
}) => {
  const { hold } = await closedSheetUnderReload(page)
  await back(page)
  await expect.poll(() => hold.held.length).toBeGreaterThan(0)
  await follow(page, 'Write')
  await expect(page).toHaveURL(/\/write$/)
  const reached = await where(page)
  await letThrough(page, hold)
  expect(await pageBacks(page)).toBe(0)
  expect(await where(page)).toEqual(reached)
  expect(await pops(page)).toBe(1)
  await letGo(page)
})
