/** Where the texts in the public domain are listed. */
export const LIBRARY_PATH = '/library'
export const LIBRARY_NAME = 'Quilltip Library'

/**
 * Who takes the tips on a text Quilltip put up itself: the account it stands
 * under is Quilltip's own.
 */
export const LIBRARY_PAYEE = 'Quilltip'

/** On the page of an account Quilltip made. */
export const SAMPLE_ACCOUNT_NOTE =
  'Sample account. Quilltip made it to test the site. It is not a person.'

/** Who wrote a text Quilltip put up itself, as every page names them. */
export const creditBy = (
  credit: { kind: 'library'; author: string } | { kind: 'sample' }
) => (credit.kind === 'library' ? credit.author : 'Quilltip sample')
