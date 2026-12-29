/**
 * What the upload endpoint answers when it cannot take the picture itself:
 * its file is damaged, or holds no picture of a type Quilltip takes. The same
 * file is refused again, so the page asks for another one. Any other failure
 * can pass, and there the page says to try again.
 */
export const PICTURE_REFUSED = 'PICTURE_REFUSED'

export const PICTURE_REFUSED_COPY =
  'This picture can’t be used. The file may be damaged. Choose another one.'
