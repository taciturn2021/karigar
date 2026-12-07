import { expect, test } from '@playwright/test'
import { call, DESKTOP, G10, overflow, PHONE, prepare, token, watch } from './support'

// Every address in both languages at phone and desktop size: it renders, with no console errors
// (hydration warnings included), no failed requests from this site and no horizontal overflow.
type Who = 'guest' | 'customer' | 'worker'
let ids = { worker: 0, job: 0 }
let sessions: Record<'customer' | 'worker', unknown>

test.beforeAll(async ({ request }) => {
  const ready = await prepare(request)
  sessions = ready.sessions as typeof sessions
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: true })
  const job = await call<{ id: number }>(request, 'customer', 'POST', '/jobs', {
    worker_id: ready.workerId, trade: 'plumber', description: 'The kitchen tap is leaking', urgency: 'now', ...G10,
  })
  ids = { worker: ready.workerId, job: job.id }
})

test.afterAll(async ({ request }) => {
  if (ids.job) await call(request, 'customer', 'POST', `/jobs/${ids.job}/status`, { status: 'cancelled' })
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: false })
})

const routes = (): [string, Who][] => [
  ['/', 'guest'], ['/start', 'guest'], ['/login', 'guest'], ['/signup', 'guest'], ['/worker/login', 'guest'],
  ['/worker/onboard', 'worker'], ['/worker/location', 'worker'], ['/worker/confirm', 'worker'],
  ['/app', 'customer'], ['/app/find', 'customer'], ['/app/find/confirm', 'customer'], ['/app/find/location', 'customer'],
  ['/app/workers', 'customer'], [`/app/workers/${ids.worker}`, 'customer'], ['/app/jobs', 'customer'],
  [`/app/jobs/${ids.job}`, 'customer'], [`/app/jobs/${ids.job}/offer`, 'customer'], [`/app/jobs/${ids.job}/status`, 'customer'],
  [`/app/jobs/${ids.job}/cancel`, 'customer'], [`/app/jobs/${ids.job}/review`, 'customer'],
  ['/app', 'worker'], ['/app/jobs', 'worker'], [`/app/jobs/${ids.job}`, 'worker'], [`/app/jobs/${ids.job}/status`, 'worker'],
  ['/app/profile', 'worker'], ['/app/profile/edit', 'worker'],
  ['/no-such-page', 'guest'], ['/app/jobs/abc', 'customer'],
]

for (const [size, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
  for (const lang of ['en', 'ur']) {
    test(`every route, ${lang}, ${size}`, async ({ browser, baseURL }) => {
      const origin = new URL(baseURL!).origin
      const seen: string[] = []
      const failures: string[] = []
      for (const [path, who] of routes()) {
        const ctx = await browser.newContext({ viewport })
        // The tab's signed-in user and the language choice, as the sign-in page and the switch store them.
        await ctx.addInitScript(({ lang, me, tok }) => {
          for (const who of ['guest', 'customer', 'worker']) localStorage.setItem(`rr:lang:${who}`, lang)
          if (me) { sessionStorage.setItem('rr:me', me); sessionStorage.setItem('rr:dev', tok) }
        }, { lang, me: who === 'guest' ? null : JSON.stringify(sessions[who]), tok: who === 'guest' ? '' : token(who) })
        const page = await ctx.newPage()
        const problems = watch(page, origin)
        const res = await page.goto(path)
        await page.waitForLoadState('networkidle')
        await expect(page.locator('#main-content')).toBeVisible()
        const dir = await page.locator('html').getAttribute('dir')
        const wide = await overflow(page)
        const status = res?.status() ?? 0
        const where = new URL(page.url()).pathname
        seen.push(`${path} (${who}) -> ${status} ${where} ${dir} "${await page.title()}"${wide ? ` OVERFLOW ${wide}px` : ''}`)
        // The unknown address answers 404 by design.
        const bad = problems.filter((p) => !(path === '/no-such-page' && p.includes('404') && p.includes(path)))
        if (dir !== (lang === 'ur' ? 'rtl' : 'ltr')) bad.push(`dir is ${dir}`)
        if (status >= 500 || wide > 0 || bad.length) failures.push(`${path} (${who}): status ${status}, overflow ${wide}px, ${bad.join('; ')}`)
        await ctx.close()
      }
      console.log(`${lang} ${size}\n  ${seen.join('\n  ')}`)
      expect(failures).toEqual([])
    })
  }
}
