import type { BitMatrix, create } from 'qrcode'

export const QR_QUIET_ZONE = 4
const MARK_AREA_LIMIT = 0.12
const MARK_MARGIN = 1
const MARK_MAX_SIDE = 9

export function qrMarkWindow(size: number) {
  const max = Math.min(
    MARK_MAX_SIDE,
    Math.floor(size * Math.sqrt(MARK_AREA_LIMIT))
  )
  // QR matrices have odd sides. An odd window is centred on a module.
  const side = max % 2 ? max : max - 1
  return { start: (size - side) / 2, side, margin: MARK_MARGIN }
}

type MarkWindow = ReturnType<typeof qrMarkWindow>

function coversReserved(matrix: BitMatrix, { start, side }: MarkWindow) {
  for (let row = start; row < start + side; row++)
    for (let column = start; column < start + side; column++)
      if (matrix.isReserved(row, column)) return true
  return false
}

export function qrMatrix(
  encode: typeof create,
  value: string,
  withMark: boolean
) {
  if (withMark) {
    const { modules } = encode(value, { errorCorrectionLevel: 'Q' })
    const mark = qrMarkWindow(modules.size)
    if (!coversReserved(modules, mark)) return { modules, mark }
  }
  const { modules } = encode(value, { errorCorrectionLevel: 'M' })
  return { modules, mark: null }
}

export function qrPath(matrix: BitMatrix, mark?: MarkWindow | null) {
  const { data, size } = matrix
  let path = ''
  for (let index = 0; index < data.length; index++) {
    if (!data[index]) continue
    const column = index % size
    const row = Math.floor(index / size)
    if (
      mark &&
      column >= mark.start &&
      column < mark.start + mark.side &&
      row >= mark.start &&
      row < mark.start + mark.side
    )
      continue
    const x = column + QR_QUIET_ZONE
    const y = row + QR_QUIET_ZONE
    path += `M${x} ${y}h1v1h-1z`
  }
  return path
}
