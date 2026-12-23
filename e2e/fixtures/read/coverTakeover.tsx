import { useEffect } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { CoverPage, type CoverPageProps } from './cover'

// `/cover?react=yes`: React takes over the page the server sent, as in the
// app. `takeover` holds the image as the server sent it, whether React is
// done, and what it could not take over.
declare global {
  interface Window {
    __COVER__: CoverPageProps
    takeover: { image: Element | null; done: boolean; errors: string[] }
  }
}

window.takeover = {
  image: document.querySelector('.qt-read__cover img'),
  done: false,
  errors: [],
}

function TakenOver() {
  useEffect(() => {
    window.takeover.done = true
  }, [])
  return <CoverPage {...window.__COVER__} />
}

hydrateRoot(document, <TakenOver />, {
  onRecoverableError: (error) => window.takeover.errors.push(String(error)),
})
