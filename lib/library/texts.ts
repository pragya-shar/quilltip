/** A text in the public domain that Quilltip put up, and where it stands. */
export type LibraryText = {
  /** The account it stands under, which takes its tips and did not write it. */
  handle: string
  /** The address the article got from its title when it was written. */
  slug: string
  /** The article's title, which can be shorter than the text's own. */
  title: string
  author: string
  work: string
  book: string
  /** When it was first published, in any form: often a magazine, years
   * before `book`. */
  year: number
  /** That first print, where `book` came out in a later year. The article's
   * own last line gives the book's year, so the page says this one under it
   * (components/read/FirstPrint.tsx). */
  firstPrint?: string
  /** Quilltip left parts of the text out. */
  shortened: boolean
  sourceUrl: string
}

/**
 * The Quilltip Library, by author. The credits of the articles are written
 * from this list (convex/articleCredits.ts), and the Library page shows it.
 * Author, book and address are from the source each text was taken from. The
 * year is not: a source gives the year of its book, and most of these texts
 * were in print before it. `firstPrint`, or a line above the year, names that
 * print; a year with neither is the book's.
 */
export const LIBRARY_TEXTS: readonly LibraryText[] = [
  {
    handle: 'farahbauer',
    slug: 'the-royal-exchange',
    title: 'The Royal Exchange',
    author: 'Joseph Addison',
    work: 'The Spectator, No. 69 (The Royal Exchange)',
    book: 'The Spectator, Volume 1',
    // The Spectator, 19 May 1711.
    year: 1711,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/9334',
  },
  {
    handle: 'joys',
    slug: 'of-gardens',
    title: 'Of Gardens',
    author: 'Francis Bacon',
    work: 'Of Gardens',
    book: 'Essays (The Works of Francis Bacon, Volume 1)',
    year: 1625,
    shortened: true,
    sourceUrl:
      'https://en.wikisource.org/wiki/The_Works_of_Francis_Bacon/Volume_1/Essays/Of_Gardens',
  },
  {
    handle: 'dalia_mahlangu',
    slug: 'the-mowing-of-a-field',
    title: 'The Mowing of a Field',
    author: 'Hilaire Belloc',
    work: 'The Mowing of a Field',
    book: 'Hills and the Sea',
    year: 1905,
    firstPrint: 'The Independent Review, August 1905, as “On Making Hay”',
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/13367',
  },
  {
    handle: 'omar_vos',
    slug: 'the-apple',
    title: 'The Apple',
    author: 'John Burroughs',
    work: 'The Apple',
    book: 'Winter Sunshine',
    year: 1875,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/4279',
  },
  {
    handle: 'dalia_mahlangu',
    slug: 'the-snow-walkers',
    title: 'The Snow-Walkers',
    author: 'John Burroughs',
    work: 'The Snow-Walkers',
    book: 'Winter Sunshine',
    year: 1866,
    firstPrint: 'The Atlantic Monthly, March 1866',
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/4279',
  },
  {
    handle: 'dalia_mahlangu',
    slug: 'darwin-among-the-machines',
    title: 'Darwin Among the Machines',
    author: 'Samuel Butler',
    work: 'Darwin among the Machines',
    book: 'The Press (Christchurch, New Zealand)',
    year: 1863,
    shortened: false,
    sourceUrl: 'https://en.wikisource.org/wiki/Darwin_among_the_Machines',
  },
  {
    handle: 'nakamura_camila',
    slug: 'on-running-after-one-s-hat',
    title: "On Running After One's Hat",
    author: 'G. K. Chesterton',
    work: "On Running after One's Hat",
    book: 'All Things Considered',
    year: 1906,
    firstPrint: 'The Illustrated London News, 7 July 1906',
    shortened: false,
    sourceUrl:
      "https://en.wikisource.org/wiki/All_Things_Considered/On_Running_after_One's_Hat",
  },
  {
    handle: 'joys',
    slug: 'a-piece-of-chalk',
    title: 'A Piece of Chalk',
    author: 'G. K. Chesterton',
    work: 'A Piece of Chalk',
    book: 'Tremendous Trifles',
    year: 1905,
    firstPrint: 'The Daily News, 1905',
    shortened: false,
    sourceUrl:
      'https://en.wikisource.org/wiki/Tremendous_Trifles/A_Piece_of_Chalk',
  },
  {
    handle: 'nakamura_camila',
    slug: 'landfalls-and-departures',
    title: 'Landfalls and Departures',
    author: 'Joseph Conrad',
    work: 'Landfalls and Departures',
    book: 'The Mirror of the Sea',
    year: 1905,
    firstPrint: 'The Pall Mall Magazine, January 1905',
    shortened: true,
    sourceUrl: 'https://en.wikisource.org/wiki/The_Mirror_of_the_Sea/Chapter_I',
  },
  {
    handle: 'julian',
    slug: 'friendship',
    title: 'Friendship',
    author: 'Ralph Waldo Emerson',
    work: 'Friendship',
    book: 'Essays: First Series',
    year: 1841,
    shortened: true,
    sourceUrl: 'https://en.wikisource.org/wiki/Essays:_First_Series/Friendship',
  },
  {
    handle: 'omar_vos',
    slug: 'self-reliance',
    title: 'Self-Reliance',
    author: 'Ralph Waldo Emerson',
    work: 'Self-Reliance',
    book: 'Essays: First Series',
    year: 1841,
    shortened: true,
    sourceUrl:
      'https://en.wikisource.org/wiki/Essays:_First_Series/Self-Reliance',
  },
  {
    handle: 'farahbauer',
    slug: 'the-way-to-wealth',
    title: 'The Way to Wealth',
    author: 'Benjamin Franklin',
    work: 'The Way to Wealth',
    book: "Way to Wealth, or, Poor Richard's Maxims Improved",
    year: 1757,
    firstPrint: 'Poor Richard’s almanac for 1758, on sale in October 1757',
    shortened: true,
    sourceUrl:
      "https://en.wikisource.org/wiki/Way_to_wealth,_or,_Poor_Richard's_maxims_improved/Way_to_Wealth,_or,_Poor_Richard's_Maxims_Improved",
  },
  {
    handle: 'gabrielc',
    slug: 'on-going-a-journey',
    title: 'On Going a Journey',
    author: 'William Hazlitt',
    work: 'On Going a Journey',
    book: 'Table-Talk',
    // The New Monthly Magazine, January 1822.
    year: 1822,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/3020',
  },
  {
    handle: 'farahbauer',
    slug: 'a-liberal-education',
    title: 'A Liberal Education',
    author: 'Thomas Henry Huxley',
    work: 'A Liberal Education; and Where to Find It',
    book: 'Lay Sermons, Addresses and Reviews',
    // Macmillan's Magazine, March 1868.
    year: 1868,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/16729',
  },
  {
    handle: 'nakamura_camila',
    slug: 'on-a-piece-of-chalk',
    title: 'On a Piece of Chalk',
    author: 'Thomas Henry Huxley',
    work: 'On a Piece of Chalk',
    book: 'Lay Sermons, Addresses and Reviews',
    // Macmillan's Magazine, September 1868.
    year: 1868,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/16729',
  },
  {
    handle: 'julian',
    slug: 'westminster-abbey',
    title: 'Westminster Abbey',
    author: 'Washington Irving',
    work: 'Westminster Abbey',
    book: 'The Sketch Book of Geoffrey Crayon, Gent.',
    year: 1820,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/2048',
  },
  {
    handle: 'nakamura_camila',
    slug: 'on-being-idle',
    title: 'On Being Idle',
    author: 'Jerome K. Jerome',
    work: 'On Being Idle',
    book: 'Idle Thoughts of an Idle Fellow',
    year: 1885,
    firstPrint: 'Home Chimes, 31 January 1885',
    shortened: true,
    sourceUrl:
      'https://en.wikisource.org/wiki/Idle_Thoughts_of_an_Idle_Fellow/On_being_idle',
  },
  {
    handle: 'ereyes',
    slug: 'a-chapter-on-ears',
    title: 'A Chapter on Ears',
    author: 'Charles Lamb',
    work: 'A Chapter on Ears',
    book: 'Essays of Elia',
    // The London Magazine, March 1821.
    year: 1821,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/10343',
  },
  {
    handle: 'omar_vos',
    slug: 'a-dissertation-upon-roast-pig',
    title: 'A Dissertation upon Roast Pig',
    author: 'Charles Lamb',
    work: 'A Dissertation upon Roast Pig',
    book: 'Essays of Elia',
    // The London Magazine, September 1822.
    year: 1822,
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/10343',
  },
  {
    handle: 'ereyes',
    slug: 'the-rhythm-of-life',
    title: 'The Rhythm of Life',
    author: 'Alice Meynell',
    work: 'The Rhythm of Life',
    book: 'The Rhythm of Life, and Other Essays',
    year: 1889,
    firstPrint: 'The Scots Observer, 16 March 1889',
    shortened: false,
    sourceUrl: 'https://www.gutenberg.org/ebooks/1276',
  },
  {
    handle: 'ereyes',
    slug: 'what-children-read',
    title: 'What Children Read',
    author: 'Agnes Repplier',
    work: 'What Children Read',
    book: 'Books and Men',
    year: 1887,
    firstPrint: 'The Atlantic Monthly, January 1887',
    shortened: true,
    sourceUrl: 'https://www.gutenberg.org/ebooks/75456',
  },
  {
    handle: 'nakamura_camila',
    slug: 'an-apology-for-idlers',
    title: 'An Apology for Idlers',
    author: 'Robert Louis Stevenson',
    work: 'An Apology for Idlers',
    book: 'Virginibus Puerisque and Other Papers',
    year: 1877,
    firstPrint: 'The Cornhill Magazine, July 1877',
    shortened: true,
    sourceUrl:
      'https://en.wikisource.org/wiki/Virginibus_Puerisque_and_Other_Papers/An_Apology_for_Idlers',
  },
  {
    handle: 'gabrielc',
    slug: 'walking-tours',
    title: 'Walking Tours',
    author: 'Robert Louis Stevenson',
    work: 'Walking Tours',
    book: 'Virginibus Puerisque and Other Papers',
    year: 1876,
    firstPrint: 'The Cornhill Magazine, June 1876',
    shortened: true,
    sourceUrl:
      'https://en.wikisource.org/wiki/Virginibus_Puerisque_and_Other_Papers/Walking_Tours',
  },
  {
    handle: 'gabrielc',
    slug: 's-triplex',
    title: 'Æs Triplex',
    author: 'Robert Louis Stevenson',
    work: 'Æs Triplex',
    book: 'Virginibus Puerisque and Other Papers',
    year: 1878,
    firstPrint: 'The Cornhill Magazine, April 1878',
    shortened: true,
    sourceUrl:
      'https://en.wikisource.org/wiki/Virginibus_Puerisque_and_Other_Papers/Æs_Triplex',
  },
  {
    handle: 'gabrielc',
    slug: 'walking',
    title: 'Walking',
    author: 'Henry David Thoreau',
    work: 'Walking',
    book: 'Excursions',
    // The Atlantic Monthly, June 1862.
    year: 1862,
    shortened: true,
    sourceUrl:
      'https://en.wikisource.org/wiki/Excursions_(1863)_Thoreau/Walking',
  },
  {
    handle: 'nakamura_camila',
    slug: 'how-to-tell-a-story',
    title: 'How to Tell a Story',
    author: 'Mark Twain',
    work: 'How to Tell a Story',
    book: 'How to Tell a Story and Other Essays',
    // The Youth's Companion, 3 October 1895.
    year: 1895,
    shortened: true,
    sourceUrl: 'https://en.wikisource.org/wiki/How_to_Tell_a_Story',
  },
]

/** Where a text is read. */
export const pathOf = ({
  handle,
  slug,
}: Pick<LibraryText, 'handle' | 'slug'>): string => `/${handle}/${slug}`

/** The first print of a credited text, where its book came out later. */
export const firstPrintOf = (
  credit: Pick<LibraryText, 'author' | 'work'>
): string | undefined =>
  LIBRARY_TEXTS.find(
    ({ author, work }) => author === credit.author && work === credit.work
  )?.firstPrint

/** The site a text was taken from, by its address. */
export const sourceNameOf = (sourceUrl: string): string =>
  new URL(sourceUrl).hostname.endsWith('gutenberg.org')
    ? 'Project Gutenberg'
    : 'Wikisource'

/** Pieces written to test Quilltip. They have no author to name. */
export const SAMPLE_PIECES: readonly { handle: string; slug: string }[] = [
  { handle: 'mara_quinn', slug: 'twenty-grams' },
  { handle: 'mara_quinn', slug: 'hold-luggage' },
  { handle: 'mara_quinn', slug: 'found-items-night-of-the-snow' },
  { handle: 'tobias_reed', slug: 'leave-it-overnight' },
  { handle: 'tobias_reed', slug: 'holding-the-wall' },
  { handle: 'tobias_reed', slug: 'five-o-clock' },
  { handle: 'ana_prado', slug: 'the-nine-o-clock-reading' },
  { handle: 'ana_prado', slug: 'moderate-oven' },
  { handle: 'ana_prado', slug: 'the-last-tram-in-the-alfama' },
  { handle: 'wen_hsu', slug: 'the-winter-shelf' },
  { handle: 'wen_hsu', slug: 'the-back-pages' },
  { handle: 'deniz_kaya', slug: 'centring' },
  { handle: 'deniz_kaya', slug: 'the-bechstein-on-alma-road' },
  { handle: 'ola_adeyemi', slug: 'card-seven' },
  { handle: 'ola_adeyemi', slug: 'violets-in-chapter-nineteen' },
  { handle: 'ola_adeyemi', slug: 'the-dog-who-knew-the-bell' },
]
