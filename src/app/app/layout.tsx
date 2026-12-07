'use client'
import { Fragment, useEffect, type ReactNode } from 'react'
import { AppShell } from '@/components/AppShell'
import { BrowserOnly } from '@/components/ClientRoot'
import { useLang } from '@/lib/i18n'
import { Redirect, useLocation } from '@/lib/router'
import { appRedirect, pageTitle } from '@/lib/routes'
import { doneLeaving, leaving, useMe } from '@/lib/session'

/** The signed-in app, drawn in the browser only. Signed-out visitors go to sign-in, workers without a profile to onboarding. */
export default function AppLayout({ children }: LayoutProps<'/app'>) {
  return <BrowserOnly><App>{children}</App></BrowserOnly>
}

function App({ children }: { children: ReactNode }) {
  const { path, query } = useLocation()
  const me = useMe()
  const lang = useLang()
  // After "Sign out" the visitor is on the way to the landing page, not to sign-in.
  useEffect(() => doneLeaving, [])
  const to = appRedirect(me, path, query)
  if (!me && leaving) return null
  if (to) return <Redirect to={to} />
  return <AppShell title={pageTitle(path, lang)}><Fragment key={path}>{children}</Fragment></AppShell>
}
