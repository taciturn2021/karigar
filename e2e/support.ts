import { expect, type APIRequestContext, type Page } from '@playwright/test'

// Shared by the end-to-end tests. Dev sign-in: the server (AUTH_DEV=1) accepts "dev:<role>-<name>" tokens,
// and the build's NEXT_PUBLIC_DEV_AUTH=<name> makes the sign-in pages send them. The admin is "dev:admin-<name>",
// which the stack must list in ADMINS; the sign-in pages send it with ?dev_as=admin.
export const DEV_NAME = process.env.E2E_DEV_AUTH ?? 'e2e'
export const token = (role: Role) => `dev:${role}-${DEV_NAME}`
export const PHONE = { width: 375, height: 812 }
export const DESKTOP = { width: 1280, height: 800 }
export const G10 = { lat: 33.6762, lng: 73.014 }
export const WORKER_NAME = 'Test Plumber'

type Role = 'worker' | 'customer' | 'admin'

/** Calls the API as the dev user of that role; fails the test on an error answer. */
export async function call<T>(request: APIRequestContext, role: Role, method: string, path: string, data?: unknown): Promise<T> {
  const res = await request.fetch('/api' + path, { method, data, headers: { Authorization: `Bearer ${token(role)}` } })
  expect(res.ok(), `${method} ${path} answered ${res.status()} ${await res.text()}`).toBeTruthy()
  return res.json() as Promise<T>
}

/**
 * Puts both dev users in a known state: the worker has a plumber profile at G-10 and is offline,
 * and neither has an open job left over from an earlier run. Returns both sessions.
 */
export async function prepare(request: APIRequestContext) {
  const customer = await call<{ user: { id: number } }>(request, 'customer', 'POST', '/auth/session', { role: 'customer' })
  await call(request, 'worker', 'POST', '/auth/session', { role: 'worker' })
  const card = await call<{ id: number }>(request, 'worker', 'PUT', '/workers/me', {
    name: WORKER_NAME, trade: 'plumber', skills: [], years_exp: 6, area: 'G-10', ...G10, intro_audio_url: null,
  })
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: false })
  for (const role of ['customer', 'worker'] as const) {
    const jobs = await call<{ id: number; status: string }[]>(request, role, 'GET', '/jobs')
    for (const j of jobs.filter((j) => ['requested', 'confirmed', 'in_progress'].includes(j.status))) {
      await call(request, role, 'POST', `/jobs/${j.id}/status`, { status: 'cancelled' })
    }
  }
  const worker = await call(request, 'worker', 'GET', '/me')
  const me = await call(request, 'customer', 'GET', '/me')
  return { workerId: card.id, customerId: customer.user.id, sessions: { worker, customer: me } }
}

/**
 * Collects what should never happen on a page: console errors (hydration warnings included),
 * uncaught exceptions, and 4xx/5xx answers from this site. Other sites (map tiles) are ignored.
 */
export function watch(page: Page, origin: string) {
  const problems: string[] = []
  page.on('console', (m) => {
    if (m.type() !== 'error') return
    const at = m.location().url
    if (m.text().startsWith('Failed to load resource') && at && !at.startsWith(origin)) return
    problems.push(`console: ${m.text()} (${page.url()})`)
  })
  page.on('pageerror', (e) => problems.push(`exception: ${e.message} (${page.url()})`))
  page.on('response', (r) => {
    if (r.status() >= 400 && r.url().startsWith(origin)) problems.push(`${r.status()} ${r.request().method()} ${r.url()}`)
  })
  return problems
}

/** Scroll width beyond the window width, in pixels (0 = no horizontal overflow). */
export const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** Signs in through the page's phone form (dev mode skips the SMS): any 10-digit number and 6-digit code. */
export async function phoneSignIn(page: Page) {
  await page.locator('input[type=tel]').fill('3001234567')
  await page.locator('form button[type=submit]').first().click()
  await page.locator('input[autocomplete=one-time-code]').fill('123456')
  await page.locator('form button[type=submit]').first().click()
}

/** The language cookies for every kind of visitor, as the header switch writes them. */
export const langCookies = (lang: string, url: string, kinds = ['guest', 'customer', 'worker']) =>
  kinds.map((who) => ({ name: `lang_${who}`, value: lang, url }))
