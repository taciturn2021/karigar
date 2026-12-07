import { notFound, useParams, usePathname, useRouter, useSearchParams } from 'next/navigation'
import { useEffect } from 'react'

// The screens' navigation helpers, on top of the Next.js router.
export { default as Link } from 'next/link'
type Router = ReturnType<typeof useRouter>
let router: Router | null = null

/** Called by the root client component on every render, so `navigate` works from event handlers and effects. */
export const setRouter = (r: Router) => { router = r }

export function navigate(to: string, replace = false) {
  router?.[replace ? 'replace' : 'push'](to)
}

export function useLocation() {
  return { path: usePathname(), query: useSearchParams() }
}

/** Replaces the current page once rendered. */
export function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, true), [to])
  return null
}

/** The page's [id] as a number; any other value is a page that does not exist. */
export function useIdParam() {
  const { id } = useParams<{ id: string }>()
  if (!/^\d+$/.test(id)) notFound()
  return Number(id)
}
