'use client'
import { Shell } from '@/components/Shell'
import { Task } from '@/components/Task'
import { StatePanel } from '@/components/ui'
import { useLang } from '@/lib/i18n'
import { Link, Redirect, useLocation } from '@/lib/router'
import { appRedirect, NOT_FOUND } from '@/lib/routes'
import { useMe } from '@/lib/session'

/** Unknown addresses, and app addresses whose id is not a number. App addresses still need sign-in first. */
export default function NotFound() {
  const { path, query } = useLocation()
  const me = useMe()
  const lang = useLang()
  const to = path === '/app' || path.startsWith('/app/') ? appRedirect(me, path, query) : null
  if (to) return <Redirect to={to} />
  return (
    <Shell>
      <Task screen="not-found" wide>
        <StatePanel kind="error" icon="CircleHelp" title={lang === 'ur' ? NOT_FOUND.ur : NOT_FOUND.en} text={lang === 'ur' ? 'یہ صفحہ موجود نہیں۔' : 'This page doesn’t exist.'} />
        <Link className="button full" href="/">{lang === 'ur' ? 'ہوم پر جائیں' : 'Go home'}</Link>
      </Task>
    </Shell>
  )
}
