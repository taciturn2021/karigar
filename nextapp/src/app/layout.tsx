import type { Metadata, Viewport } from 'next'
import { Inter, Noto_Nastaliq_Urdu } from 'next/font/google'
import { cookies, headers } from 'next/headers'
import { ClientRoot } from '@/components/ClientRoot'
import { asLang, HINT_COOKIE, langFor, LANG_COOKIE, PATH_HEADER, whoAt, type Choice } from '@/lib/cookies'
import '@/styles/site.css'
import '@/styles/app.css'

// Served from this site; the stylesheets use them through --font-sans and --font-urdu.
// No metric-matched fallback font: it is Arial, which has Arabic letters, so Urdu text would be drawn
// in Arial instead of falling through to the Urdu font.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap', adjustFontFallback: false })
// The Urdu font is large and only needed on Urdu pages, so it is not preloaded: the browser fetches it when Urdu text appears.
const nastaliq = Noto_Nastaliq_Urdu({ subsets: ['arabic'], weight: ['400', '600'], variable: '--font-nastaliq', display: 'swap', preload: false, adjustFontFallback: false })

// The page title comes from ClientRoot: it follows the page and the visitor's language, on the server too.
export const metadata: Metadata = {
  description: 'Roshan Rozgar — local skilled workers, clear prices, voice-first work.',
  icons: { icon: { url: '/favicon.svg', type: 'image/svg+xml' } },
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1, colorScheme: 'light' }

export default async function RootLayout({ children }: LayoutProps<'/'>) {
  const jar = await cookies()
  const choice: Choice = { worker: asLang(jar.get(LANG_COOKIE.worker)?.value), customer: asLang(jar.get(LANG_COOKIE.customer)?.value), guest: asLang(jar.get(LANG_COOKIE.guest)?.value) }
  // The server never knows who is signed in (that lives in the tab), so it uses the signed-out rule.
  const lang = langFor(choice, whoAt((await headers()).get(PATH_HEADER) ?? '/'))
  return (
    // The script marks the page as running script before anything is drawn: only then do sections wait
    // hidden until they scroll into view. It adds a class React did not render, hence suppressHydrationWarning.
    <html lang={lang} dir={lang === 'ur' ? 'rtl' : 'ltr'} className={`${inter.variable} ${nastaliq.variable}`} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: "document.documentElement.classList.add('js')" }} /></head>
      <body className="website"><ClientRoot choice={choice} hint={jar.has(HINT_COOKIE)}>{children}</ClientRoot></body>
    </html>
  )
}
