'use client'
import { useContext } from 'react'
import { Shell } from '@/components/Shell'
import { Redirect, useLocation } from '@/lib/router'
import { SIGNED_OUT_ONLY } from '@/lib/routes'
import { safeNext, ServerHint, useHydrated, useMe } from '@/lib/session'

/** The public site: landing, sign-in and worker sign-up. Signed-in visitors skip the signed-out-only pages. */
export default function PublicLayout({ children }: LayoutProps<'/'>) {
  const { path, query } = useLocation()
  const me = useMe()
  const hint = useContext(ServerHint)
  const hydrated = useHydrated()
  if (SIGNED_OUT_ONLY.includes(path)) {
    if (me) return <Redirect to={safeNext(query.get('next'))} />
    // This browser may hold a signed-in tab: draw nothing until the browser has checked, so it never shows a page it leaves at once.
    if (hint && !hydrated) return null
  }
  return <Shell key={path}>{children}</Shell>
}
