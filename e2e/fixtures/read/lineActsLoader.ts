import type { loadLineActs as normalLoad } from '../../../components/read/lineActsLoader'

// A chosen line's Keep and Share, as their file would arrive. `?line-acts=`:
// `slow` holds the file until `lineActsChunk.release()`; `fail` fails every
// load until then; `fail-once` fails the first load only.
const mode = new URLSearchParams(location.search).get('line-acts')

export const lineActsChunk = {
  attempts: 0,
  ready: false,
  release: () => {},
}

let blocked = mode === 'fail' || mode === 'fail-once'
const wait = new Promise<void>((resolve) => {
  lineActsChunk.release = () => {
    blocked = false
    resolve()
  }
})
Object.assign(window, { lineActsChunk })

export const loadLineActs: typeof normalLoad = async () => {
  lineActsChunk.attempts++
  if (blocked) {
    if (mode === 'fail-once') blocked = false
    throw new Error('Keep and Share did not load (fixture)')
  }
  if (mode === 'slow') await wait
  const { LineActs } = await import('../../../components/read/LineActs')
  lineActsChunk.ready = true
  return LineActs
}
