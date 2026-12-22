// The balance's own code, as its file would arrive after the page:
// `?page=fails` fails that load, as a lost connection does.
if (new URLSearchParams(location.search).get('page') === 'fails')
  throw new Error('The balance did not load (fixture)')

export { PocketPage } from '../../../components/pocket/PocketPage'
