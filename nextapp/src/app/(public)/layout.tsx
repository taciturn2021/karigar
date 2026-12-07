'use client'
import { Shell } from '@/components/Shell'
import { Redirect, useLocation } from '@/lib/router'
import { SIGNED_OUT_ONLY } from '@/lib/routes'
import { safeNext, useMe } from '@/lib/session'

/** The public site: landing, sign-in and worker sign-up. Signed-in visitors skip the signed-out-only pages. */
export default function PublicLayout({ children }: LayoutProps<'/'>) {
  const { path, query } = useLocation()
  const me = useMe()
  if (me && SIGNED_OUT_ONLY.includes(path)) return <Redirect to={safeNext(query.get('next'))} />
  return <Shell key={path}>{children}</Shell>
}
