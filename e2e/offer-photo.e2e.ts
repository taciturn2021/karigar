import path from 'node:path'
import { expect, test } from '@playwright/test'
import { call, G10, overflow, phoneSignIn, PHONE, prepare, watch, WORKER_NAME } from './support'

// Two parts of the chat and request screens that the AI feeds. Both pass without AI.

type Job = { id: number; photo_url: string | null }

test('a price said in a voice note becomes a one-tap offer', async ({ page, request, baseURL }) => {
  const { workerId } = await prepare(request)
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: true })
  const job = await call<Job>(request, 'customer', 'POST', '/jobs', { worker_id: workerId, trade: 'plumber', urgency: 'today', ...G10, days: 1, description: 'Tap leaking' })
  // Two voice notes by the worker. The queue's result (transcript and price) is written into the answer here, so no AI is needed.
  const clip = { name: 'clip.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(2048) }
  for (let i = 0; i < 2; i++) {
    const res = await request.post(`/api/jobs/${job.id}/messages`, { multipart: { audio: clip }, headers: { Authorization: 'Bearer dev:worker-' + (process.env.E2E_DEV_AUTH ?? 'e2e') } })
    expect(res.ok()).toBeTruthy()
  }
  await page.route(`**/api/jobs/${job.id}`, async (route) => {
    const res = await route.fetch()
    const body = await res.json()
    body.messages.filter((m: { kind: string }) => m.kind === 'voice').forEach((m: { suggested_price: number }, i: number) => { m.suggested_price = [1200, 1500][i] })
    await route.fulfill({ response: res, json: body })
  })

  await page.setViewportSize(PHONE)
  const problems = watch(page, new URL(baseURL!).origin)
  await page.goto('/worker/login')
  await phoneSignIn(page)
  await expect(page).toHaveURL(/\/app$/)
  await page.goto(`/app/jobs/${job.id}`)
  // Only the newest price is offered.
  const send = page.getByRole('button', { name: /روپے کی پیشکش بھیجیں/ })
  await expect(send).toHaveCount(1)
  await expect(send).toContainText('1,500')
  await expect(send).toBeInViewport()
  expect(await overflow(page)).toBe(0)
  await send.click()
  await expect(page.locator('.offer .price')).toHaveText('Rs 1,500')
  await expect(send).toHaveCount(0) // sent: the button is gone

  const { messages } = await call<{ messages: { kind: string; offer_price: number | null; offer_status: string | null }[] }>(request, 'customer', 'GET', `/jobs/${job.id}`)
  expect(messages.filter((m) => m.kind === 'offer')).toMatchObject([{ offer_price: 1500, offer_status: 'pending' }])
  await call(request, 'customer', 'POST', `/jobs/${job.id}/status`, { status: 'cancelled' })
  expect(problems).toEqual([])
})

test('a photo of the problem goes with the request, and the worker sees it', async ({ browser, page, request, baseURL }) => {
  await prepare(request)
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: true })
  await page.setViewportSize(PHONE)
  const problems = watch(page, new URL(baseURL!).origin)
  await page.goto('/login')
  await phoneSignIn(page)
  await expect(page).toHaveURL(/\/app$/)
  await page.goto('/app/find')
  const file = page.locator('input[type=file]')
  // Something that is not a picture is refused in words.
  await file.setInputFiles({ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') })
  await expect(page.getByText('This photo could not be opened. Try another one.')).toBeVisible()
  await file.setInputFiles(path.join(__dirname, '..', 'public', 'craft-hero.png'))
  await expect(page.getByAltText('Your photo of the problem')).toBeVisible()
  await expect(page.getByText('This photo could not be opened. Try another one.')).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove the photo' }).click()
  await expect(page.getByAltText('Your photo of the problem')).toHaveCount(0)
  await file.setInputFiles(path.join(__dirname, '..', 'public', 'craft-hero.png'))
  await expect(page.getByAltText('Your photo of the problem')).toBeVisible()
  expect(await overflow(page)).toBe(0)

  await page.locator('#problem').fill('Pipe under the sink is leaking')
  await page.getByRole('button', { name: 'Find the right trade' }).click()
  await expect(page).toHaveURL(/\/app\/find\/confirm$/)
  const picker = page.getByRole('heading', { name: 'Which trade do you need?' })
  const check = page.getByRole('heading', { name: 'Check your request' })
  await expect(picker.or(check)).toBeVisible()
  if (await picker.isVisible()) await page.locator('button.trade-tile', { hasText: 'Plumber' }).click()
  await expect(page.getByAltText('Your photo of the problem')).toBeVisible()
  await page.getByRole('link', { name: 'Find available workers' }).click()
  const useMap = page.getByRole('button', { name: 'Use this location' })
  const useG10 = page.getByRole('button', { name: 'Use G-10, Islamabad instead' })
  await expect(useMap.or(useG10)).toBeVisible()
  await (await useG10.isVisible() ? useG10 : useMap).click()
  await page.locator('a.worker-link', { hasText: WORKER_NAME }).click()
  await page.getByRole('button', { name: 'Request this worker' }).click()
  await expect(page).toHaveURL(/\/app\/jobs\/\d+$/)
  const id = page.url().split('/').pop()
  const { job } = await call<{ job: Job }>(request, 'worker', 'GET', `/jobs/${id}`)
  expect(job.photo_url).toMatch(/^\/media\/photo\/[0-9a-f]+\.jpg$/) // made smaller in the browser

  const w = await (await browser.newContext({ viewport: PHONE })).newPage()
  const workerProblems = watch(w, new URL(baseURL!).origin)
  await w.goto('/worker/login')
  await phoneSignIn(w)
  await expect(w).toHaveURL(/\/app$/)
  await w.goto(`/app/jobs/${id}`)
  const seen = w.getByAltText('مسئلے کی تصویر')
  await expect(seen).toBeVisible()
  expect(await seen.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)
  expect(await overflow(w)).toBe(0)

  // A request started from a trade picture afterwards does not carry the old photo along.
  await page.goto('/app/find')
  await page.locator('button.trade-tile', { hasText: 'Plumber' }).click()
  await expect(check).toBeVisible()
  await expect(page.getByAltText('Your photo of the problem')).toHaveCount(0)
  await call(request, 'customer', 'POST', `/jobs/${id}/status`, { status: 'cancelled' })
  expect([...problems, ...workerProblems]).toEqual([])
})
