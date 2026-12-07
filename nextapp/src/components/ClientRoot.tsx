'use client'
import { usePathname, useRouter } from 'next/navigation'
import { Suspense, use, useEffect, type ReactNode } from 'react'
import { browser } from 'react-dom'
import { announceError } from '../lib/errors'
import { useLang } from '../lib/i18n'
import { setRouter } from '../lib/router'
import { pageTitle } from '../lib/routes'
import { onSignedOut } from '../lib/session'

/**
 * Every page depends on what this browser tab holds (the signed-in user, the language choice, drafts),
 * so pages render in the browser only; the server sends the empty frame.
 */
export function ClientRoot({ children }: { children: ReactNode }) {
  return <><PageTitle /><Suspense fallback={null}><InBrowser>{children}</InBrowser></Suspense></>
}

/**
 * The page title says where the visitor is, in their language. The server writes it in the default
 * language (nobody is signed in there); in the browser it follows the stored choice.
 */
function PageTitle() {
  return <title>{`${pageTitle(usePathname(), useLang())} · Roshan Rozgar`}</title>
}

function InBrowser({ children }: { children: ReactNode }) {
  use(browser('Pages read the signed-in user and the language choice from browser storage.'))
  setRouter(useRouter())
  const lang = useLang()
  // The whole page follows the chosen language: Urdu reads right to left.
  useEffect(() => { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ur' ? 'rtl' : 'ltr' }, [lang])
  // A failed action shows its reason as a short message; a 401 means the stored user is signed out.
  useEffect(() => {
    window.addEventListener('rr:error', announceError)
    window.addEventListener('rr:signed-out', onSignedOut)
    return () => { window.removeEventListener('rr:error', announceError); window.removeEventListener('rr:signed-out', onSignedOut) }
  }, [])
  return children
}
