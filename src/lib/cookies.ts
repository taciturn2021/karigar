// What the server needs to know to draw the public pages as the browser will: the language choice and
// whether this browser holds a signed-in tab. Plain values and helpers only, so server code can import it.

export type Lang = 'en' | 'ur'
/** The language choice is kept per kind of visitor, so a worker switching to English (or a customer to Urdu) never changes what the other sees. */
export type Who = 'worker' | 'customer' | 'guest'
export type Choice = Record<Who, Lang | null>

export const LANG_COOKIE: Record<Who, string> = { worker: 'lang_worker', customer: 'lang_customer', guest: 'lang_guest' }

/**
 * Set while a tab of this browser holds a signed-in user (the user itself stays in that tab's sessionStorage).
 * Only a display hint: the signed-out-only pages then wait for the browser to decide instead of drawing first.
 */
export const HINT_COOKIE = 'signed_in'

/** Request header the proxy adds to page requests: the address, which the root layout cannot see otherwise. */
export const PATH_HEADER = 'x-pathname'

export const asLang = (v: string | undefined | null): Lang | null => (v === 'en' || v === 'ur' ? v : null)

/** Signed out, the worker pages count as a worker and anything else as a guest. */
export const whoAt = (path: string): Who => (path.startsWith('/worker') ? 'worker' : 'guest')

/** The visitor's own choice; until they choose, workers get Urdu and customers and guests English. */
export const langFor = (choice: Choice, who: Who): Lang => choice[who] ?? (who === 'worker' ? 'ur' : 'en')

/** Browser only. */
export function readCookie(name: string): string | null {
  const hit = document.cookie.split('; ').find((c) => c.startsWith(name + '='))
  return hit ? decodeURIComponent(hit.slice(name.length + 1)) : null
}

/** Browser only. maxAge in seconds; 0 deletes; undefined keeps it until the browser closes. */
export function writeCookie(name: string, value: string, maxAge?: number) {
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; SameSite=Lax${maxAge === undefined ? '' : `; Max-Age=${maxAge}`}`
}
