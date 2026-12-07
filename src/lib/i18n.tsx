import { createContext, useContext, useSyncExternalStore } from 'react'
import { usePathname } from 'next/navigation'
import { asLang, langFor, LANG_COOKIE, readCookie, whoAt, writeCookie, type Choice, type Lang, type Who } from './cookies'
import { useMe } from './session'

// English / Urdu. Every screen text is written as t('English', 'اردو').
export type { Lang }

// The choice is kept in cookies, one per kind of visitor, so the server can draw the public pages in it.
const listeners = new Set<() => void>()
// Read on first use in the browser.
let chosen: Choice | undefined
const all = () => (chosen ??= { worker: asLang(readCookie(LANG_COOKIE.worker)), customer: asLang(readCookie(LANG_COOKIE.customer)), guest: asLang(readCookie(LANG_COOKIE.guest)) })

/** The choices as the server read them from the request; the first browser render uses the same, so both draw the same page. */
export const ServerChoice = createContext<Choice>({ worker: null, customer: null, guest: null })

function setLang(who: Who, lang: Lang) {
  chosen = { ...all(), [who]: lang }
  writeCookie(LANG_COOKIE[who], lang, 60 * 60 * 24 * 400)
  listeners.forEach((l) => l())
}

/** Signed in: the account's role (an admin keeps the customer's choice: both sign in on the customer page). Signed out: the worker pages count as a worker, anything else as a guest. */
function useWho(): Who {
  const me = useMe()
  const path = usePathname()
  const role = me?.user.role
  return role === 'admin' ? 'customer' : (role ?? whoAt(path))
}

/** The visitor's own choice for their role; until they choose, workers get Urdu and customers and guests English. */
export function useLang(): Lang {
  const server = useContext(ServerChoice)
  const choice = useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), all, () => server)
  return langFor(choice, useWho())
}

/** const t = useT(); t('Sign in', 'سائن اِن'). Call it at the top of the component, before any early return. */
export function useT() {
  const lang = useLang()
  return (en: string, ur: string) => (lang === 'ur' ? ur : en)
}

/** One button that switches to the other language; it is labelled in the language it switches to. */
export function LangSwitch() {
  const lang = useLang()
  const who = useWho()
  return (
    <button className="lang-switch" type="button" lang={lang === 'ur' ? 'en' : 'ur'} dir={lang === 'ur' ? 'ltr' : 'rtl'}
      aria-label={lang === 'ur' ? 'Switch to English' : 'اردو میں دیکھیں'} onClick={() => setLang(who, lang === 'ur' ? 'en' : 'ur')}>
      {lang === 'ur' ? 'English' : 'اردو'}
    </button>
  )
}
