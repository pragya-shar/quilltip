import { describe, expect, it } from 'vitest'
import {
  buildPerformanceReportMarkdown,
  DEVICE_PROFILES,
  formatResultLine,
  FULL_LOAD_TARGET_MS,
  LCP_TARGET_MS,
  summarizeMeasurement,
  type PageLoadMeasurement,
  type RunTiming,
} from '../page-load-performance'

// Fixed inputs: the throttled mobile medians of one live testnet run on
// 2026-12-19 (Today, an article and a writer page), plus edge cases.

function run(overrides: Partial<RunTiming>): RunTiming {
  return {
    status: 200,
    finalPath: '/',
    domContentLoadedMs: 900,
    loadEventMs: 1_000,
    firstContentfulPaintMs: 800,
    largestContentfulPaintMs: 800,
    contentReadyMs: null,
    readyMs: 3_000,
    transferSize: 10_000,
    ...overrides,
  }
}

function measurement(
  name: string,
  path: string,
  runs: Partial<RunTiming>[],
  profile: PageLoadMeasurement['profile'] = 'mobile'
): PageLoadMeasurement {
  return {
    name,
    path,
    profile,
    runs: runs.map(run),
    consoleErrors: [],
    failedRequests: [],
  }
}

const today = measurement('today', '/', [
  {
    largestContentfulPaintMs: 1_084,
    loadEventMs: 2_275,
    contentReadyMs: 2_388,
  },
])
const article = measurement('article', '/joys/of-gardens', [
  { largestContentfulPaintMs: 1_280, loadEventMs: 5_090 },
])
const writer = measurement('profile', '/joys', [
  { largestContentfulPaintMs: 1_120, loadEventMs: 4_387 },
])

describe('page-load targets', () => {
  it('states two numbers, LCP stricter than full load', () => {
    expect(LCP_TARGET_MS).toBe(2_000)
    expect(FULL_LOAD_TARGET_MS).toBe(4_000)
  })

  it('Today: LCP 1084 within, full load (content ready 2388) within', () => {
    const { lcp, fullLoad, problems } = summarizeMeasurement(today)
    expect(lcp).toMatchObject({ ms: 1_084, measure: 'LCP', within: true })
    expect(fullLoad).toMatchObject({
      ms: 2_388,
      measure: 'content ready',
      within: true,
    })
    expect(problems).toEqual([])
  })

  it('article: LCP 1280 within, full load 5090 over', () => {
    const { lcp, fullLoad, problems } = summarizeMeasurement(article)
    expect(lcp).toMatchObject({ ms: 1_280, within: true })
    expect(fullLoad).toMatchObject({
      ms: 5_090,
      measure: 'load event',
      within: false,
    })
    expect(problems).toEqual([
      'Full load: median load event 5090 ms is above 4000 ms',
    ])
  })

  it('writer page: LCP 1120 within, full load 4387 over', () => {
    const { lcp, fullLoad } = summarizeMeasurement(writer)
    expect(lcp).toMatchObject({ ms: 1_120, within: true })
    expect(fullLoad).toMatchObject({ ms: 4_387, within: false })
  })

  it('a value at the target is within; one millisecond more is over', () => {
    const at = summarizeMeasurement(
      measurement('at', '/', [
        { largestContentfulPaintMs: 2_000, loadEventMs: 4_000 },
      ])
    )
    expect(at.lcp.within).toBe(true)
    expect(at.fullLoad.within).toBe(true)
    const above = summarizeMeasurement(
      measurement('above', '/', [
        { largestContentfulPaintMs: 2_001, loadEventMs: 4_001 },
      ])
    )
    expect(above.lcp.within).toBe(false)
    expect(above.fullLoad.within).toBe(false)
    expect(above.problems).toEqual([
      'LCP: median LCP 2001 ms is above 2000 ms',
      'Full load: median load event 4001 ms is above 4000 ms',
    ])
  })

  it('judges the median of the runs, not the slowest run', () => {
    const { lcp, fullLoad } = summarizeMeasurement(
      measurement('median', '/', [
        { largestContentfulPaintMs: 1_000, loadEventMs: 3_000 },
        { largestContentfulPaintMs: 9_000, loadEventMs: 9_000 },
        { largestContentfulPaintMs: 1_500, loadEventMs: 3_500 },
      ])
    )
    expect(lcp).toMatchObject({ ms: 1_500, within: true })
    expect(fullLoad).toMatchObject({ ms: 3_500, within: true })
  })

  it('a missing LCP is over, not within', () => {
    const { lcp, problems } = summarizeMeasurement(
      measurement('no-lcp', '/', [{ largestContentfulPaintMs: null }])
    )
    expect(lcp).toMatchObject({ ms: null, within: false })
    expect(problems).toEqual(['LCP: not measured'])
  })

  it('an HTTP error on navigation is over on both targets', () => {
    const { lcp, fullLoad, problems } = summarizeMeasurement(
      measurement('error', '/', [{ status: 503 }])
    )
    expect(lcp.within).toBe(false)
    expect(fullLoad.within).toBe(false)
    expect(problems).toEqual(['HTTP 503 on navigation'])
  })

  it('prints LCP and full load separately on the console line', () => {
    expect(
      formatResultLine('mobile', '/joys', summarizeMeasurement(writer))
    ).toBe('mobile /joys: LCP: 1120 ms within, Full load: 4387 ms over')
  })

  it('reports each target by name in the Markdown report', () => {
    const markdown = buildPerformanceReportMarkdown({
      capturedAt: '2026-12-19T13:51:11.425Z',
      commit: 'unknown (pass --commit)',
      baseUrl: 'https://example.test',
      runs: 1,
      tool: 'test',
      profiles: DEVICE_PROFILES,
      measurements: [today, article, writer],
      notes: [],
    })
    expect(markdown).toContain(
      '- **LCP target:** median largest contentful paint (LCP) at or under 2000 ms'
    )
    expect(markdown).toContain('at or under 4000 ms')
    expect(markdown).toContain('| LCP | Full load |')
    expect(markdown).toContain('| within | over |')
    expect(markdown).toContain(
      '- **LCP:** every measured page is within 2000 ms in this run.'
    )
    expect(markdown).toContain(
      '- **Full load:** these pages are over 4000 ms in this run:\n' +
        '  - article (`/joys/of-gardens`, mobile): median load event 5090 ms\n' +
        '  - profile (`/joys`, mobile): median load event 4387 ms'
    )
    expect(markdown).not.toContain('Goal')
  })
})
