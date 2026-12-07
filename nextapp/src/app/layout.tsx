import type { Metadata, Viewport } from 'next'
import { Inter, Noto_Nastaliq_Urdu } from 'next/font/google'
import { ClientRoot } from '@/components/ClientRoot'
import '@/styles/site.css'
import '@/styles/app.css'

// Served from this site; the stylesheets use them through --font-sans and --font-urdu.
// No metric-matched fallback font: it is Arial, which has Arabic letters, so Urdu text would be drawn
// in Arial instead of falling through to the Urdu font.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap', adjustFontFallback: false })
// The Urdu font is large and only needed on Urdu pages, so it is not preloaded: the browser fetches it when Urdu text appears.
const nastaliq = Noto_Nastaliq_Urdu({ subsets: ['arabic'], weight: ['400', '600'], variable: '--font-nastaliq', display: 'swap', preload: false, adjustFontFallback: false })

// The page title comes from ClientRoot: it follows the page and the visitor's language.
export const metadata: Metadata = {
  description: 'Roshan Rozgar — local skilled workers, clear prices, voice-first work.',
  icons: { icon: { url: '/favicon.svg', type: 'image/svg+xml' } },
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1, colorScheme: 'light' }

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    // lang and dir follow the visitor's language choice once the page runs in the browser.
    <html lang="en" className={`${inter.variable} ${nastaliq.variable}`}>
      <body className="website"><ClientRoot>{children}</ClientRoot></body>
    </html>
  )
}
