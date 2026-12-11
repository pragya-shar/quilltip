import type { loadReceipt as normalLoad } from '../../../components/read/receiptLoader'

const mode = new URLSearchParams(location.search).get('receipt-chunk')

export const receiptChunk = {
  attempts: 0,
  ready: false,
  release: () => {},
}

let blocked = mode === 'fail'
const wait = new Promise<void>((resolve) => {
  receiptChunk.release = () => {
    blocked = false
    resolve()
  }
})
Object.assign(window, { receiptChunk })

export const loadReceipt: typeof normalLoad = async () => {
  receiptChunk.attempts++
  if (blocked) throw new Error('The receipt did not load (fixture)')
  if (mode === 'slow') await wait
  const receipt = await import('../../../components/read/sheets/Receipt')
  receiptChunk.ready = true
  return receipt
}
