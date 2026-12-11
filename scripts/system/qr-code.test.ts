import { expect, test } from 'vitest'
import QR from 'qrcode'
import { qrMarkWindow, qrMatrix, qrPath } from '@/system/components/qrMatrix'

const address = 'https://quilltip.com/fixture-writer'

test.each([
  ['M', false],
  ['Q', true],
] as const)('uses the encoder matrix at correction %s', (level, marked) => {
  const expected = QR.create(address, { errorCorrectionLevel: level }).modules
  const actual = qrMatrix(QR.create, address, marked)
  expect(actual.modules.size).toBe(expected.size)
  expect(actual.modules.data).toEqual(expected.data)
  expect(Boolean(actual.mark)).toBe(marked)
})

test('draws the dark modules in row order with a four-module quiet zone', () => {
  const { modules } = qrMatrix(QR.create, address, false)
  const positions = []
  for (let row = 0; row < modules.size; row++)
    for (let column = 0; column < modules.size; column++)
      if (modules.get(row, column)) positions.push([column + 4, row + 4])
  const drawn = [...qrPath(modules).matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(
    ([, x, y]) => [Number(x), Number(y)]
  )
  expect(drawn).toEqual(positions)
})

test('centres the mark inside the area limit, including its light margin', () => {
  for (let size = 21; size <= 177; size += 4) {
    const { start, side, margin } = qrMarkWindow(size)
    expect(side ** 2 / size ** 2).toBeLessThanOrEqual(0.12)
    expect(start * 2 + side).toBe(size)
    expect(margin).toBe(1)
  }
})

test('leaves the mark off if it would cover an alignment pattern', () => {
  const longAddress = `https://quilltip.com/${'time-capsule'.repeat(11)}`
  const { modules, mark } = qrMatrix(QR.create, longAddress, true)
  expect(mark).toBeNull()
  expect(modules.data).toEqual(
    QR.create(longAddress, { errorCorrectionLevel: 'M' }).modules.data
  )
})
