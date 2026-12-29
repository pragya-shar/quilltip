// The writer page's dock code (components/writer/dockCode.ts), the real one.
// `?dock=stalled`: it does not come on the first load of this tab, and does
// on the next.
const STALLED = 'fixture:dock-stalled'
if (
  new URLSearchParams(location.search).get('dock') === 'stalled' &&
  !sessionStorage.getItem(STALLED)
) {
  sessionStorage.setItem(STALLED, '1')
  await new Promise(() => {})
}
export * from '../../../components/writer/dockCode'
