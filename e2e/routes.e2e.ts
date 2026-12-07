import { expect, test } from '@playwright/test'
import { call, DESKTOP, G10, langCookies, overflow, PHONE, prepare, token, watch } from './support'

// Every address in both languages at phone and desktop size: it renders, with no console errors
// (hydration warnings included), no failed requests from this site and no horizontal overflow.
type Who = 'guest' | 'customer' | 'worker' | 'admin'
let ids = { worker: 0, job: 0, confirmed: 0 }
let sessions: Record<'customer' | 'worker' | 'admin', unknown>

test.beforeAll(async ({ request }) => {
  const ready = await prepare(request)
  // The admin signs in on the customer page; the server's ADMINS setting makes them an admin.
  const admin = await call<{ user: { role: string } }>(request, 'admin', 'POST', '/auth/session', { role: 'customer' })
  expect(admin.user.role, 'start the stack with ADMINS=dev:admin-<E2E_DEV_AUTH>').toBe('admin')
  sessions = { ...ready.sessions, admin } as typeof sessions
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: true })
  const newJob = { worker_id: ready.workerId, trade: 'plumber', description: 'The kitchen tap is leaking', urgency: 'now', ...G10 }
  const job = await call<{ id: number }>(request, 'customer', 'POST', '/jobs', newJob)
  // A second job, booked: the customer's start code and the worker's code pad.
  const booked = await call<{ id: number }>(request, 'customer', 'POST', '/jobs', { ...newJob, description: 'The geyser is not heating' })
  const offer = await call<{ id: number }>(request, 'worker', 'POST', `/jobs/${booked.id}/messages`, { kind: 'offer', offer_price: 1500 })
  await call(request, 'customer', 'POST', `/jobs/${booked.id}/offers/${offer.id}/accept`)
  ids = { worker: ready.workerId, job: job.id, confirmed: booked.id }
})

test.afterAll(async ({ request }) => {
  for (const id of [ids.job, ids.confirmed]) if (id) await call(request, 'customer', 'POST', `/jobs/${id}/status`, { status: 'cancelled' })
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: false })
})

const routes = (): [string, Who][] => [
  ['/', 'guest'], ['/start', 'guest'], ['/login', 'guest'], ['/signup', 'guest'], ['/worker/login', 'guest'],
  ['/worker/onboard', 'worker'], ['/worker/location', 'worker'], ['/worker/confirm', 'worker'],
  ['/app', 'customer'], ['/app/find', 'customer'], ['/app/find/confirm', 'customer'], ['/app/find/location', 'customer'],
  ['/app/workers', 'customer'], [`/app/workers/${ids.worker}`, 'customer'], ['/app/jobs', 'customer'],
  [`/app/jobs/${ids.job}`, 'customer'], [`/app/jobs/${ids.job}/offer`, 'customer'], [`/app/jobs/${ids.job}/status`, 'customer'],
  [`/app/jobs/${ids.job}/cancel`, 'customer'], [`/app/jobs/${ids.job}/review`, 'customer'],
  [`/app/jobs/${ids.confirmed}/status`, 'customer'], [`/app/jobs/${ids.confirmed}`, 'customer'],
  ['/app/profile', 'customer'], [`/app/jobs/${ids.confirmed}`, 'worker'],
  ['/app', 'worker'], ['/app/jobs', 'worker'], [`/app/jobs/${ids.job}`, 'worker'], [`/app/jobs/${ids.job}/status`, 'worker'],
  [`/app/jobs/${ids.confirmed}/status`, 'worker'],
  ['/app/profile', 'worker'], ['/app/profile/edit', 'worker'],
  ['/app/admin', 'admin'], ['/app', 'admin'], ['/app/admin', 'customer'], ['/app/admin', 'worker'],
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
        // The language choice and the tab's signed-in user, as the switch and the sign-in page store them.
        await ctx.addCookies(langCookies(lang, origin))
        await ctx.addInitScript(({ me, tok }) => {
          if (me) { sessionStorage.setItem('karigar:me', me); sessionStorage.setItem('karigar:dev', tok) }
        }, { me: who === 'guest' ? null : JSON.stringify(sessions[who]), tok: who === 'guest' ? '' : token(who) })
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
        // Admins have one screen; workers and customers who open it go to their own home.
        const home = who === 'admin' ? '/app/admin' : path === '/app/admin' ? '/app' : null
        if (home && where !== home) bad.push(`ended on ${where}, not ${home}`)
        if (status >= 500 || wide > 0 || bad.length) failures.push(`${path} (${who}): status ${status}, overflow ${wide}px, ${bad.join('; ')}`)
        await ctx.close()
      }
      console.log(`${lang} ${size}\n  ${seen.join('\n  ')}`)
      expect(failures).toEqual([])
    })
  }
}
