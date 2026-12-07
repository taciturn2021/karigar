'use client'
import { BrowserOnly } from '@/components/ClientRoot'
import { Shell } from '@/components/Shell'
import { Task } from '@/components/Task'
import { StatePanel } from '@/components/ui'
import { useLang } from '@/lib/i18n'
import { Link, Redirect, useLocation } from '@/lib/router'
import { appRedirect, NOT_FOUND } from '@/lib/routes'
import { useMe } from '@/lib/session'

/**
 * Unknown addresses, and app addresses whose id is not a number. App addresses still need sign-in first,
 * which only the browser knows, so those are drawn in the browser only.
 */
export default function NotFound() {
  const { path } = useLocation()
  return path === '/app' || path.startsWith('/app/') ? <BrowserOnly><AppNotFound /></BrowserOnly> : <Page />
}

function AppNotFound() {
  const { path, query } = useLocation()
  const to = appRedirect(useMe(), path, query)
  return to ? <Redirect to={to} /> : <Page />
}

function Page() {
  const lang = useLang()
  return (
    <Shell>
      <Task screen="not-found" wide>
        <StatePanel kind="error" icon="CircleHelp" title={lang === 'ur' ? NOT_FOUND.ur : NOT_FOUND.en} text={lang === 'ur' ? 'یہ صفحہ موجود نہیں۔' : 'This page doesn’t exist.'} />
        <Link className="button full" href="/">{lang === 'ur' ? 'ہوم پر جائیں' : 'Go home'}</Link>
      </Task>
    </Shell>
  )
}
