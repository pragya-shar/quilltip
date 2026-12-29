// The first-tip kit of the writer page's dock (components/writer/WriterDock.tsx),
// the real one. `?dock=late`: it comes two seconds after the page is drawn, as
// on a slow line, and the tip bar with it.
if (new URLSearchParams(location.search).get('dock') === 'late')
  await new Promise((done) => setTimeout(done, 2_000))
export * from '../../../components/read/firstTipKit'
