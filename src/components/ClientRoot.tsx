'use client'
import { usePathname, useRouter } from 'next/navigation'
import { Suspense, use, useEffect, type ReactNode } from 'react'
import { browser } from 'react-dom'
import type { Choice } from '../lib/cookies'
import { announceError } from '../lib/errors'
import { ServerChoice, useLang } from '../lib/i18n'
import { setRouter } from '../lib/router'
import { pageTitle } from '../lib/routes'
import { onSignedOut, ServerHint } from '../lib/session'

/**
 * The public pages render on the server too, in the language the request's cookies ask for; the first
 * browser render starts from the same values. Pages that need the signed-in user, the microphone,
 * location or drafts wrap themselves in BrowserOnly.
 */
export function ClientRoot({ choice, hint, children }: { choice: Choice; hint: boolean; children: ReactNode }) {
  return (
    <ServerChoice value={choice}>
      <ServerHint value={hint}>
        <Root>{children}</Root>
      </ServerHint>
    </ServerChoice>
  )
}

function Root({ children }: { children: ReactNode }) {
  const router = useRouter()
  // `navigate` works from event handlers and effects; it is never called on the server.
  if (typeof window !== 'undefined') setRouter(router)
  const lang = useLang()
  const path = usePathname()
  // The server sets lang and dir for the first page; after that they follow the switch and the signed-in user's role.
  useEffect(() => { document.documentElement.lang = lang; document.documentElement.dir = lang === 'ur' ? 'rtl' : 'ltr' }, [lang, path])
  // A failed action shows its reason as a short message; a 401 means the stored user is signed out.
  useEffect(() => {
    window.addEventListener('karigar:error', announceError)
    window.addEventListener('karigar:signed-out', onSignedOut)
    return () => { window.removeEventListener('karigar:error', announceError); window.removeEventListener('karigar:signed-out', onSignedOut) }
  }, [])
  // The page title says where the visitor is, in their language.
  return <><title>{`${pageTitle(path, lang)} · Karigar`}</title>{children}</>
}

/** Renders its content in the browser only; the server sends nothing in its place. */
export function BrowserOnly({ children }: { children: ReactNode }) {
  return <Suspense fallback={null}><InBrowser>{children}</InBrowser></Suspense>
}

function InBrowser({ children }: { children: ReactNode }) {
  use(browser('Reads the signed-in user, the microphone, location or drafts from the browser.'))
  return children
}
