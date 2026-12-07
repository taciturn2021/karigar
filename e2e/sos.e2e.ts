import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { call, DESKTOP, G10, langCookies, overflow, phoneSignIn, PHONE, prepare, token, watch, WORKER_NAME } from './support'

// SOS during a booked job. The help panel must work with no help from the server, so the first raise
// runs with the SOS request cut off; the team is told once it gets through.

/** A booked (confirmed) job between the two dev users. */
async function bookedJob(request: APIRequestContext, workerId: number) {
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: true })
  const job = await call<{ id: number }>(request, 'customer', 'POST', '/jobs', { worker_id: workerId, trade: 'plumber', description: 'Water is coming through the ceiling', urgency: 'now', ...G10 })
  const offer = await call<{ id: number }>(request, 'worker', 'POST', `/jobs/${job.id}/messages`, { kind: 'offer', offer_price: 1500 })
  await call(request, 'customer', 'POST', `/jobs/${job.id}/offers/${offer.id}/accept`)
  return job.id
}

const sosRoute = '**/api/jobs/*/sos'
/** The decoded text of the panel's sms: link. */
const smsBody = async (page: Page) => decodeURIComponent((await page.getByRole('link', { name: /^Message / }).getAttribute('href'))!.split('&body=')[1])

test('customer raises SOS: call and message work while the server is cut off, then the admin handles the alert', async ({ browser, request, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const { workerId } = await prepare(request)
  const id = await bookedJob(request, workerId)
  const customerCtx = await browser.newContext({ viewport: PHONE })
  const adminCtx = await browser.newContext({ viewport: PHONE })
  const [c, a] = await Promise.all([customerCtx.newPage(), adminCtx.newPage()])
  const problems = [c, a].map((p) => watch(p, origin))

  // The customer saves an emergency contact on their profile.
  await c.goto('/login')
  await phoneSignIn(c)
  await expect(c).toHaveURL(/\/app$/)
  await c.goto('/app/profile')
  await expect(c.getByRole('heading', { name: 'Emergency contact' })).toBeVisible()
  await c.getByLabel('Name').fill('Ammi Jan')
  await c.getByLabel('Phone number').fill('0300 765-4321')
  await c.getByRole('button', { name: 'Save emergency contact' }).click()
  await expect(c.getByLabel('Phone number')).toHaveValue('+923007654321')
  expect(await overflow(c), 'customer profile overflows at 375 px').toBe(0)

  // The SOS request fails (as with no network); location is not allowed in this browser.
  await c.route(sosRoute, (r) => r.abort())
  await c.goto(`/app/jobs/${id}/status`)
  const sos = c.getByRole('button', { name: 'SOS Get help' })
  await expect(sos).toBeInViewport()
  expect(await sos.evaluate((el: HTMLElement) => el.offsetHeight)).toBeGreaterThanOrEqual(56)

  // The question first; Escape closes it and gives the focus back.
  await sos.click()
  const ask = c.getByRole('dialog', { name: 'Are you in danger?' })
  await expect(ask).toBeVisible()
  await c.keyboard.press('Escape')
  await expect(ask).toBeHidden()
  await expect(sos).toBeFocused()
  await sos.click()
  await ask.getByRole('button', { name: 'Yes, get help' }).click()

  // The panel is there at once, with real links, whatever the server does.
  const panel = c.getByRole('dialog', { name: 'Get help now' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('link', { name: 'Call 15 (Police)' })).toHaveAttribute('href', 'tel:15')
  await expect(panel.getByRole('link', { name: 'Message Ammi Jan' })).toHaveAttribute('href', /^sms:\+923007654321\?&body=/)
  await expect(panel.getByText('The message and the alert use the job address.')).toBeVisible({ timeout: 10_000 })
  let body = await smsBody(c)
  expect(body).toContain(WORKER_NAME)
  expect(body).toContain('https://maps.google.com/?q=33.6762,73.0140')
  await expect(panel.getByText(/could not be told yet\. Trying again/)).toBeVisible()
  expect(await overflow(c), 'help panel overflows at 375 px').toBe(0)

  // The connection comes back: the next retry tells the team.
  await c.unroute(sosRoute)
  await expect(panel.getByText('Our team has been told.')).toBeVisible({ timeout: 40_000 })
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(panel).toBeHidden()

  // Location allowed now: the message and the alert use the phone's position.
  await customerCtx.grantPermissions(['geolocation'], { origin })
  await customerCtx.setGeolocation({ latitude: 33.7, longitude: 73.05 })
  await sos.click()
  await ask.getByRole('button', { name: 'Yes, get help' }).click()
  await expect(panel.getByText('The message and the alert use your current location.')).toBeVisible()
  body = await smsBody(c)
  expect(body).toContain('https://maps.google.com/?q=33.7000,73.0500')
  await expect(panel.getByText('Our team has been told.')).toBeVisible({ timeout: 20_000 })

  // The admin sees one alert for the job (the second raise updated the first), with the position and the contact.
  await a.goto('/login?dev_as=admin')
  await phoneSignIn(a)
  await expect(a).toHaveURL(/\/app\/admin$/)
  await expect(a.getByRole('heading', { name: /^Safety alerts/ })).toBeVisible()
  const card = a.locator('.safety > .sos-list .sos-card', { hasText: `Job #${id}` })
  await expect(card).toHaveCount(1)
  await expect(card.getByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute('href', 'https://maps.google.com/?q=33.7,73.05')
  await expect(card).toContainText('the person’s position')
  await expect(card.getByRole('link', { name: '+923007654321' })).toHaveAttribute('href', 'tel:+923007654321')
  await expect(card).toContainText(WORKER_NAME)
  expect(await overflow(a), 'admin safety alerts overflow at 375 px').toBe(0)
  await card.getByLabel('Note (optional)').fill('Called the customer, all fine')
  await card.getByRole('button', { name: 'Mark handled' }).click()
  await expect(a.getByText(/marked handled/)).toBeVisible()
  await expect(card).toHaveCount(0)
  await a.locator('.sos-handled summary').click()
  await expect(a.locator('.sos-handled .sos-card', { hasText: `Job #${id}` })).toContainText('Called the customer, all fine')

  await call(request, 'customer', 'POST', `/jobs/${id}/status`, { status: 'cancelled' })
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: false })
  // The cut-off request is the only failure allowed.
  expect(problems.flat().filter((p) => !p.includes('Failed to load resource'))).toEqual([])
  await Promise.all([customerCtx.close(), adminCtx.close()])
})

// The question and the panel at 320, 375 and 1280 px in both languages, for both parties, with the
// SOS request cut off: nothing is sent, and nothing may overflow.
test('SOS question and panel fit every size, both languages, both parties', async ({ browser, request, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const { workerId, sessions } = await prepare(request)
  const id = await bookedJob(request, workerId)
  const failures: string[] = []
  for (const lang of ['en', 'ur']) {
    for (const width of [320, 375, DESKTOP.width]) {
      for (const who of ['customer', 'worker'] as const) {
        const ctx = await browser.newContext({ viewport: { width, height: width > 400 ? DESKTOP.height : PHONE.height } })
        await ctx.addCookies(langCookies(lang, origin))
        await ctx.addInitScript(({ me, tok }) => { sessionStorage.setItem('karigar:me', me); sessionStorage.setItem('karigar:dev', tok) }, { me: JSON.stringify(sessions[who]), tok: token(who) })
        const page = await ctx.newPage()
        await page.route(sosRoute, (r) => r.abort())
        await page.goto(`/app/jobs/${id}/status`)
        const sos = page.locator('.sos-button')
        await expect(sos).toBeInViewport()
        const at = `${who} ${lang} ${width}px`
        // Layout height (the screen's entrance animation scales it for a moment).
        const h = await sos.evaluate((el: HTMLElement) => el.offsetHeight)
        if (h < 56) failures.push(`${at}: SOS button ${h} px tall`)
        await sos.click()
        const wide = () => page.evaluate(() => {
          const d = document.querySelector('dialog[open]')
          return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, d ? d.scrollWidth - d.clientWidth : 0)
        })
        if (await wide()) failures.push(`${at}: question overflows`)
        await page.locator('dialog[open] .sos-red').click()
        await expect(page.locator('dialog.sos-panel a[href="tel:15"]')).toBeVisible()
        if (await wide()) failures.push(`${at}: panel overflows`)
        await ctx.close()
      }
    }
  }
  await call(request, 'customer', 'POST', `/jobs/${id}/status`, { status: 'cancelled' })
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: false })
  expect(failures).toEqual([])
})
