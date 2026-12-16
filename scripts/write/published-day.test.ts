import { expect, test, vi } from 'vitest'
import { publishedOn } from '@/components/write/DeskPublishedItem'
import { publishedLabel } from '@/components/read/readModel'

test('Write names the same published day as the article, in every time zone', () => {
  for (const zone of ['Pacific/Kiritimati', 'America/Los_Angeles', 'UTC']) {
    vi.stubEnv('TZ', zone)
    for (const at of [
      Date.UTC(2026, 11, 15, 0, 5),
      Date.UTC(2026, 11, 15, 23, 55),
    ]) {
      const write = publishedOn(at)
      expect(write, zone).toContain('15')
      expect(publishedLabel(at), zone).toContain('15')
    }
  }
  vi.unstubAllEnvs()
})
