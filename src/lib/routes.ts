import type { Me } from './api'
import type { Lang } from './i18n'

// Page titles by address, in English and Urdu. Every page of the site is listed here.
const TITLES: [path: string, en: string, ur: string][] = [
  ['/', 'Good hands. Right around you.', 'اچھا کاریگر، آپ کے قریب'],
  ['/start', 'Get started', 'شروع کریں'],
  ['/login', 'Sign in', 'سائن اِن'],
  ['/signup', 'Create account', 'اکاؤنٹ بنائیں'],
  ['/worker/login', 'Worker sign in', 'کاریگر سائن اِن'],
  ['/worker/onboard', 'Worker onboarding', 'اپنا تعارف'],
  ['/worker/location', 'Your location', 'آپ کی لوکیشن'],
  ['/worker/confirm', 'Confirm your profile', 'پروفائل دیکھیں'],
  ['/app', 'Dashboard', 'کام'],
  ['/app/find', 'Find a worker', 'کاریگر ڈھونڈیں'],
  ['/app/find/confirm', 'Find a worker', 'کاریگر ڈھونڈیں'],
  ['/app/find/location', 'Find a worker', 'کاریگر ڈھونڈیں'],
  ['/app/workers', 'Workers near you', 'قریب کے کاریگر'],
  ['/app/workers/:id', 'Worker profile', 'کاریگر کا پروفائل'],
  ['/app/jobs', 'Jobs', 'میرے کام'],
  ['/app/jobs/:id', 'Job chat', 'بات چیت'],
  ['/app/jobs/:id/offer', 'Offer a price', 'قیمت'],
  ['/app/jobs/:id/status', 'Job', 'کام'],
  ['/app/jobs/:id/cancel', 'Cancel job', 'منسوخ'],
  ['/app/jobs/:id/review', 'Leave a review', 'ریویو دیں'],
  ['/app/profile', 'Profile', 'پروفائل'],
  ['/app/profile/edit', 'Edit profile', 'پروفائل بدلیں'],
  ['/app/admin', 'Admin', 'ایڈمن'],
]

/**
 * Where an app address (/app/...) sends the visitor instead, or null to show it:
 * signed out to sign-in (coming back afterwards), a worker without a profile to onboarding,
 * an admin to the admin screen (their only one), anyone else away from it.
 */
export function appRedirect(me: Me | null, path: string, query: URLSearchParams) {
  if (!me) return `/login?next=${encodeURIComponent(path + (query.size ? `?${query}` : ''))}`
  const admin = me.user.role === 'admin', onAdmin = path === '/app/admin' || path.startsWith('/app/admin/')
  if (admin !== onAdmin) return admin ? '/app/admin' : '/app'
  if (me.user.role === 'worker' && !me.worker) return '/worker/onboard'
  return null
}

/** Signed-in visitors skip these and go straight to the app. */
export const SIGNED_OUT_ONLY = ['/', '/login', '/signup', '/worker/login', '/start']

export const NOT_FOUND = { en: 'Page not found', ur: 'صفحہ نہیں ملا' }

/** True when the address is one of the pages above; an id must be a number. */
const fits = (pattern: string, path: string) => {
  const p = pattern.split('/'), s = path.replace(/(.)\/$/, '$1').split('/')
  return p.length === s.length && p.every((part, i) => (part === ':id' ? /^\d+$/.test(s[i]) : part === s[i]))
}

export function pageTitle(path: string, lang: Lang) {
  const hit = TITLES.find(([pattern]) => fits(pattern, path))
  return hit ? (lang === 'ur' ? hit[2] : hit[1]) : lang === 'ur' ? NOT_FOUND.ur : NOT_FOUND.en
}
