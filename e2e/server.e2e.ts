import { expect, test } from '@playwright/test'
import { call, token, watch } from './support'

// The public pages come from the server already drawn, in the visitor's language; the rest still draws in the browser.
const HEADLINE = { en: 'Skilled hands,', ur: 'ماہر کاریگر،' }
const PUBLIC: [path: string, en: string, ur: string][] = [
  ['/', 'Good hands. Right around you.', 'اچھا کاریگر، آپ کے قریب'],
  ['/start', 'Get started', 'شروع کریں'],
  ['/login', 'Sign in', 'سائن اِن'],
  ['/signup', 'Create account', 'اکاؤنٹ بنائیں'],
  ['/worker/login', 'Worker sign in', 'کاریگر سائن اِن'],
  ['/no-such-page', 'Page not found', 'صفحہ نہیں ملا'],
]
const BROWSER_ONLY = ['/worker/onboard', '/worker/location', '/worker/confirm', '/app', '/app/find', '/app/jobs', '/app/jobs/1', '/app/profile']

/** The server's HTML for a path, with optional cookies, fetched without any browser script. */
async function html(request: import('@playwright/test').APIRequestContext, path: string, cookie = '') {
  const res = await request.get(path, { headers: cookie ? { cookie } : {} })
  return { status: res.status(), body: await res.text() }
}
const htmlTag = (body: string) => body.match(/<html[^>]*>/)?.[0] ?? ''
const title = (body: string) => body.match(/<title>([^<]*)<\/title>/)?.[1]

test.describe('server HTML', () => {
  test('landing page: English by default, Urdu with the guest cookie', async ({ request }) => {
    const en = await html(request, '/')
    expect(en.status).toBe(200)
    expect(htmlTag(en.body)).toMatch(/ lang="en"/)
    expect(htmlTag(en.body)).toMatch(/ dir="ltr"/)
    expect(en.body).toContain(HEADLINE.en)
    const ur = await html(request, '/', 'lang_guest=ur')
    expect(htmlTag(ur.body)).toMatch(/ lang="ur"/)
    expect(htmlTag(ur.body)).toMatch(/ dir="rtl"/)
    expect(ur.body).toContain(HEADLINE.ur)
    expect(ur.body).not.toContain(HEADLINE.en)
  })

  test('worker sign-in: Urdu by default, English with the worker cookie', async ({ request }) => {
    const ur = await html(request, '/worker/login')
    expect(htmlTag(ur.body)).toMatch(/ dir="rtl"/)
    expect(ur.body).toContain('اپنا فون نمبر لکھیں')
    // The guest choice is not the worker's.
    expect(htmlTag((await html(request, '/worker/login', 'lang_guest=en')).body)).toMatch(/ dir="rtl"/)
    const en = await html(request, '/worker/login', 'lang_worker=en')
    expect(htmlTag(en.body)).toMatch(/ dir="ltr"/)
    expect(en.body).toContain('Phone number')
  })

  test('each public page has its content and title in both languages', async ({ request }) => {
    const all = (lang: string) => ['guest', 'customer', 'worker'].map((w) => `lang_${w}=${lang}`).join('; ')
    for (const [path, en, ur] of PUBLIC) {
      for (const [lang, want] of [['en', en], ['ur', ur]]) {
        const page = await html(request, path, all(lang))
        expect(page.status, path).toBe(path === '/no-such-page' ? 404 : 200)
        expect(title(page.body), `${path} ${lang}`).toBe(`${want} · Karigar`)
        expect(page.body, `${path} ${lang}`).toContain('id="main-content"')
        expect(htmlTag(page.body), `${path} ${lang}`).toMatch(lang === 'ur' ? / dir="rtl"/ : / dir="ltr"/)
      }
    }
  })

  test('browser-only pages still answer, without their content', async ({ request }) => {
    for (const path of BROWSER_ONLY) {
      const page = await html(request, path)
      expect(page.status, path).toBe(200)
      expect(page.body, path).not.toContain('id="main-content"')
    }
  })

  test('with the signed-in hint the signed-out-only pages come empty', async ({ request }) => {
    for (const path of ['/', '/start', '/login', '/signup', '/worker/login']) {
      const page = await html(request, path, 'signed_in=1')
      expect(page.status, path).toBe(200)
      expect(page.body, path).not.toContain('id="main-content"')
    }
  })
})

test.describe('in the browser', () => {
  test('without JavaScript the landing page shows its headline and every section', async ({ browser }) => {
    const ctx = await browser.newContext({ javaScriptEnabled: false })
    const page = await ctx.newPage()
    await page.goto('/')
    await expect(page.locator('h1')).toContainText(HEADLINE.en)
    // Sections rise into place with a short CSS animation (no script needed); judge them once it has ended.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)))
    const hidden = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('main [data-reveal], main section, .sp-statement span')]
      .filter((el) => { const s = getComputedStyle(el); return s.opacity !== '1' || s.visibility !== 'visible' || s.color === 'rgba(255, 255, 255, 0.2)' || !el.getClientRects().length })
      .map((el) => el.outerHTML.slice(0, 80)))
    expect(hidden).toEqual([])
    expect(await page.locator('.sp-numbers .digits').allTextContents()).toEqual(['5', '4', '2', '1'])
    await ctx.close()
  })

  test('the language switch changes the landing page at once and holds after a reload', async ({ page, baseURL }) => {
    const problems = watch(page, new URL(baseURL!).origin)
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
    await page.evaluate(() => { (window as unknown as { same: boolean }).same = true })
    await page.locator('header .lang-switch').click()
    await expect(page.locator('h1')).toContainText(HEADLINE.ur)
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ur')
    expect(await page.evaluate(() => (window as unknown as { same?: boolean }).same), 'the page reloaded').toBe(true)
    const res = await page.reload()
    expect(await res!.text()).toContain(HEADLINE.ur)
    await expect(page.locator('h1')).toContainText(HEADLINE.ur)
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    await page.waitForLoadState('networkidle')
    expect(problems).toEqual([])
  })

  test('a signed-in visitor opening the landing page never sees it before the app', async ({ browser, request, baseURL }) => {
    const origin = new URL(baseURL!).origin
    const me = await call(request, 'customer', 'POST', '/auth/session', { role: 'customer' })
    const ctx = await browser.newContext()
    // The tab's signed-in user and the hint cookie, as signing in leaves them.
    await ctx.addCookies([{ name: 'signed_in', value: '1', url: origin }])
    await ctx.addInitScript(({ me, tok }) => {
      sessionStorage.setItem('karigar:me', me)
      sessionStorage.setItem('karigar:dev', tok)
      // Notes any moment the landing page is in the document while the address is still /.
      const w = window as unknown as { sawLanding: boolean }
      w.sawLanding = false
      new MutationObserver(() => {
        if (location.pathname === '/' && document.querySelector('main.sp, .sp-hero')) w.sawLanding = true
      }).observe(document, { childList: true, subtree: true })
    }, { me: JSON.stringify(me), tok: token('customer') })
    const page = await ctx.newPage()
    const problems = watch(page, origin)
    await page.goto('/')
    await expect(page).toHaveURL(/\/app$/)
    await expect(page.locator('.dash')).toBeVisible()
    expect(await page.evaluate(() => (window as unknown as { sawLanding: boolean }).sawLanding)).toBe(false)
    expect(problems).toEqual([])
    await ctx.close()
  })
})
