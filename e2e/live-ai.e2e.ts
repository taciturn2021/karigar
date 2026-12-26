import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext } from '@playwright/test'
import { call, DEV_NAME, G10, PHONE, phoneSignIn, prepare, watch } from './support'

// Every AI feature through the running stack with the real models: inline answers, the queue worker,
// stored media and what the screens show. Costs real gateway calls, so it runs only with AI_LIVE=1:
//   AI_LIVE=1 npx playwright test live-ai
// The spoken fixtures in e2e/fixtures were made once with the project's own text-to-speech.
// Identical requests are cached in Redis for 24 hours, so a rerun costs little.
test.skip(!process.env.AI_LIVE, 'set AI_LIVE=1 to call the real models')

const fixture = (name: string) => path.join(__dirname, 'fixtures', name)
// The fake microphone (used by the last test) can only be set for the whole browser.
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fixture('onboard-all.wav')}`] } })
const mp3 = (name: string) => ({ name, mimeType: 'audio/mpeg', buffer: readFileSync(fixture(name)) })
const QUEUE = { timeout: 120_000, intervals: [1000, 2000, 3000] }
const urdu = (s: string | null | undefined) => !!s && /\p{Script=Arabic}/u.test(s) && !/\p{Script=Devanagari}/u.test(s)

type Who = 'customer' | 'worker' | string
const auth = (who: Who) => ({ Authorization: `Bearer ${who.startsWith('dev:') ? who : `dev:${who}-${DEV_NAME}`}` })

/** A multipart call; fails the test on an error answer. */
async function upload<T>(request: APIRequestContext, who: Who, path: string, multipart: Record<string, string | ReturnType<typeof mp3>>): Promise<T> {
  const res = await request.post('/api' + path, { multipart, headers: auth(who) })
  expect(res.ok(), `POST ${path} answered ${res.status()} ${await res.text()}`).toBeTruthy()
  return res.json() as Promise<T>
}
/** A JSON call as any dev user (support.call only knows the fixed roles). */
async function as<T>(request: APIRequestContext, who: Who, method: string, path: string, data?: unknown): Promise<T> {
  const res = await request.fetch('/api' + path, { method, data, headers: auth(who) })
  expect(res.ok(), `${method} ${path} answered ${res.status()} ${await res.text()}`).toBeTruthy()
  return res.json() as Promise<T>
}
/** The stored file behind a /media URL is served and not empty. */
async function fetchable(request: APIRequestContext, url: string | null | undefined, kind: 'audio' | 'image') {
  expect(url, `no ${kind} url`).toMatch(/^\/media\//)
  const res = await request.get(url!)
  expect(res.status(), url!).toBe(200)
  expect(res.headers()['content-type'], url!).toMatch(new RegExp(`^${kind}/`))
  expect((await res.body()).length, url!).toBeGreaterThan(500)
}
const timed = async <T>(what: string, fn: () => Promise<T>): Promise<T> => {
  const t0 = Date.now()
  const v = await fn()
  console.log(`${what}: ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  return v
}

type OnboardAnswer = { field: string; profile: { name?: string; trade?: string; area?: string; years_exp?: number }; confidence: number; transcript: string; audio_url: string }
type Problem = { trade: string | null; trade_confidence: number; urgency: string; description: string; photo_url: string | null }
type Message = { id: number; kind: string; body: string | null; audio_url: string | null; body_ur: string | null; speech_url: string | null; suggested_price: number | null }
type Job = { id: number; status: string; start_code: string | null; brief_ur: string | null; brief_audio_url: string | null }
type Worker = { id: number; trust_summary: string | null; reviews: { job_id: number; tags: string[] }[] }

test('worker onboarding: each spoken answer comes back as its field', async ({ request }) => {
  await call(request, 'worker', 'POST', '/auth/session', { role: 'worker' })
  const answers: Record<string, OnboardAnswer> = {}
  for (const field of ['name', 'trade', 'area', 'years_exp']) {
    const file = `onboard-${field === 'years_exp' ? 'years' : field}.mp3`
    answers[field] = await timed(`onboard ${field}`, () => upload<OnboardAnswer>(request, 'worker', '/workers/onboard', { field, audio: mp3(file) }))
    console.log(`  ${JSON.stringify(answers[field])}`)
    expect(urdu(answers[field].transcript), `${field} transcript`).toBe(true)
    await fetchable(request, answers[field].audio_url, 'audio')
  }
  expect(answers.name.profile.name).toMatch(/akram/i)
  expect(answers.trade.profile.trade).toBe('plumber')
  expect(answers.trade.confidence).toBeGreaterThanOrEqual(0.6)
  expect(answers.area.profile.area).toMatch(/^G-?10$/i)
  expect(answers.years_exp.profile.years_exp).toBe(10)
})

test('customer problem: classified from text, voice and a photo', async ({ request }) => {
  await call(request, 'customer', 'POST', '/auth/session', { role: 'customer' })
  const text = await timed('problem text', () => upload<Problem>(request, 'customer', '/problems', { text: 'AC bilkul thandi hawa nahi de raha, aaj hi koi aa jaye' }))
  console.log(`  ${JSON.stringify(text)}`)
  expect(text.trade).toBe('ac_technician')
  expect(text.trade_confidence).toBeGreaterThanOrEqual(0.6)
  expect(text.urgency).toBe('today')

  // No text sent: the description can only come from the transcript.
  const voice = await timed('problem voice', () => upload<Problem>(request, 'customer', '/problems', { audio: mp3('problem-leak.mp3') }))
  console.log(`  ${JSON.stringify(voice)}`)
  expect(voice.trade).toBe('plumber')
  expect(voice.trade_confidence).toBeGreaterThanOrEqual(0.6)
  expect(voice.urgency).toBe('now')
  expect(voice.description.length).toBeGreaterThan(10)

  const photo = { name: 'tools.png', mimeType: 'image/png', buffer: readFileSync(path.join(__dirname, '..', 'public', 'craft-hero.png')) }
  const withPhoto = await timed('problem photo + text', () => upload<Problem>(request, 'customer', '/problems', { text: 'Pipe ka ye joint leak kar raha hai, aaj theek karwana hai', photo }))
  console.log(`  ${JSON.stringify(withPhoto)}`)
  expect(withPhoto.trade).toBe('plumber')
  expect(withPhoto.urgency).toBe('today')
  expect(withPhoto.description.length).toBeGreaterThan(10)
  await fetchable(request, withPhoto.photo_url, 'image')

  // A photo alone: the description can only come from the model looking at it.
  const photoOnly = await timed('problem photo only', () => upload<Problem>(request, 'customer', '/problems', { photo }))
  console.log(`  ${JSON.stringify(photoOnly)}`)
  expect(photoOnly.description.length).toBeGreaterThan(10)
})

// A new worker each run, so the first review writes the trust summary from nothing.
test('job: brief, chat in both directions, reviews and the trust summary', async ({ request }) => {
  await prepare(request)
  const worker = `dev:liveai${Date.now()}-${DEV_NAME}`
  await as(request, worker, 'POST', '/auth/session', { role: 'worker' })
  const card = await as<{ id: number }>(request, worker, 'PUT', '/workers/me', {
    name: 'Live AI Plumber', trade: 'plumber', skills: [], years_exp: 4, area: 'G-10', ...G10, intro_audio_url: null,
  })
  const newJob = async () => {
    await as(request, worker, 'PUT', '/workers/me/online', { is_online: true })
    return call<Job>(request, 'customer', 'POST', '/jobs', {
      worker_id: card.id, trade: 'plumber', urgency: 'today', ...G10, days: 2,
      description: 'Kitchen sink ke neeche pipe se paani tapak raha hai',
    })
  }
  const job = (id: number) => as<{ job: Job; messages: Message[] }>(request, worker, 'GET', `/jobs/${id}`)
  const message = async (jobId: number, id: number) => (await job(jobId)).messages.find((m) => m.id === id)!
  const finish = async (id: number) => {
    const offer = await as<Message>(request, worker, 'POST', `/jobs/${id}/messages`, { kind: 'offer', offer_price: 1500 })
    const booked = await call<Job>(request, 'customer', 'POST', `/jobs/${id}/offers/${offer.id}/accept`)
    await as(request, worker, 'POST', `/jobs/${id}/status`, { status: 'in_progress', code: booked.start_code })
    await as(request, worker, 'POST', `/jobs/${id}/status`, { status: 'completed' })
  }
  const reviewed = async (jobId: number) => {
    const w = await call<Worker>(request, 'customer', 'GET', `/workers/${card.id}`)
    return { tags: w.reviews.find((r) => r.job_id === jobId)?.tags ?? [], summary: w.trust_summary }
  }

  const first = await newJob()
  await timed('job brief (queue)', () => expect.poll(async () => (await job(first.id)).job.brief_audio_url ?? null, QUEUE).not.toBeNull())
  const j = (await job(first.id)).job
  console.log(`  brief: ${j.brief_ur}`)
  expect(urdu(j.brief_ur), 'brief in Urdu script').toBe(true)
  await fetchable(request, j.brief_audio_url, 'audio')

  const typed = await call<Message>(request, 'customer', 'POST', `/jobs/${first.id}/messages`, { kind: 'text', body: 'Please come after 5 pm, the gate is on the back street' })
  await timed('typed message -> Urdu + speech (queue)', () => expect.poll(async () => (await message(first.id, typed.id)).speech_url ?? null, QUEUE).not.toBeNull())
  const t = await message(first.id, typed.id)
  console.log(`  body_ur: ${t.body_ur}`)
  expect(urdu(t.body_ur), 'typed message in Urdu script').toBe(true)
  expect(t.body_ur).toMatch(/5/)
  await fetchable(request, t.speech_url, 'audio')

  const priced = await upload<Message>(request, worker, `/jobs/${first.id}/messages`, { audio: mp3('chat-price.mp3') })
  const plain = await upload<Message>(request, worker, `/jobs/${first.id}/messages`, { audio: mp3('chat-eta.mp3') })
  expect(priced.body).toBeNull()
  await timed('voice notes -> transcript + price (queue)', () => expect.poll(async () => {
    const m = await job(first.id)
    return [priced.id, plain.id].every((id) => m.messages.find((x) => x.id === id)?.body)
  }, QUEUE).toBe(true))
  const p = await message(first.id, priced.id)
  const e = await message(first.id, plain.id)
  console.log(`  price note: ${p.body} -> ${p.suggested_price}; plain note: ${e.body} -> ${e.suggested_price}`)
  expect(urdu(p.body)).toBe(true)
  expect(p.suggested_price).toBe(1500)
  expect(urdu(e.body)).toBe(true)
  expect(e.suggested_price).toBeNull()

  // A typed review.
  await finish(first.id)
  await upload(request, 'customer', `/jobs/${first.id}/review`, { quality: '5', punctuality: '5', price: '4', body: 'Time pe aaya, kaam saaf kiya aur bohat tameez se baat ki' })
  await timed('typed review -> tags + trust summary (queue)', () => expect.poll(async () => {
    const r = await reviewed(first.id)
    return r.tags.length > 0 && !!r.summary
  }, QUEUE).toBe(true))
  const r1 = await reviewed(first.id)
  console.log(`  tags: ${r1.tags}; summary: ${r1.summary}`)
  expect(r1.tags).not.toContain('abusive_or_spam')
  expect(r1.tags.some((x) => ['on_time', 'clean_work', 'polite'].includes(x))).toBe(true)

  // A spoken review, on a second job.
  const second = await newJob()
  await finish(second.id)
  await upload(request, 'customer', `/jobs/${second.id}/review`, { quality: '5', punctuality: '5', price: '5', audio: mp3('review-good.mp3') })
  await timed('spoken review -> tags (queue)', () => expect.poll(async () => (await reviewed(second.id)).tags.length, QUEUE).toBeGreaterThan(0))
  const r2 = await reviewed(second.id)
  console.log(`  tags: ${r2.tags}; summary: ${r2.summary}`)
  expect(r2.tags).not.toContain('abusive_or_spam')
  expect(r2.summary).toBeTruthy()
  await as(request, worker, 'PUT', '/workers/me/online', { is_online: false })
})

// The real onboarding screen, with Chromium's fake microphone playing one recorded answer that covers
// all four questions (so the screen skips the other three). The file loops, so the recording is one
// loop plus one answer long, which always holds a whole answer.
test.describe('onboarding screen by voice', () => {
  test.use({
    viewport: PHONE,
    permissions: ['microphone', 'geolocation'],
    geolocation: { latitude: G10.lat, longitude: G10.lng },
  })

  test('the worker answers by voice and the profile is filled from it', async ({ page, request, baseURL }) => {
    const problems = watch(page, new URL(baseURL!).origin)
    await page.goto('/worker/login?dev_as=voice')
    await phoneSignIn(page)
    await expect(page).toHaveURL(/\/(app|worker\/onboard)$/)
    await page.goto('/worker/onboard')
    const mic = page.getByRole('button', { name: 'جواب دیں' })
    await expect(mic).toBeEnabled()
    await mic.click()
    await page.getByRole('button', { name: 'جواب بھیجیں' }).waitFor()
    await page.waitForTimeout(18_000) // the answer file is 11 s long, the speech in it 7 s
    await page.getByRole('button', { name: 'جواب بھیجیں' }).click()
    await timed('onboarding screen answer', () => expect(page).toHaveURL(/\/worker\/location$/, { timeout: 60_000 }))
    await page.getByRole('button', { name: 'لوکیشن دیں' }).click()
    await expect(page).toHaveURL(/\/worker\/confirm$/)
    await expect(page.getByRole('heading', { name: /akram/i })).toBeVisible()
    await expect(page.getByText(/G-?10/i)).toBeVisible()
    await page.getByRole('button', { name: 'ٹھیک ہے' }).click()
    await expect(page.getByText('پروفائل بن گیا')).toBeVisible()
    const me = await as<{ worker: { name: string; trade: string; area: string; years_exp: number; intro_audio_url: string | null } }>(request, 'voice', 'GET', '/me')
    console.log(`  saved: ${JSON.stringify(me.worker)}`)
    expect(me.worker.trade).toBe('plumber')
    expect(me.worker.years_exp).toBe(10)
    expect(me.worker.intro_audio_url, 'the answer that named the trade is the spoken introduction').toMatch(/^\/media\//)
    expect(problems).toEqual([])
    await expect(page).toHaveURL(/\/app$/)
  })
})

// The demo itself: customer and worker each speak into their own phone. Two browsers, because Chromium's
// fake microphone plays one file for the whole browser.
test('a whole booking by voice: spoken problem, spoken price, one-tap offer', async ({ playwright, request, baseURL }) => {
  await prepare(request)
  await call(request, 'worker', 'PUT', '/workers/me/online', { is_online: true })
  const origin = new URL(baseURL!).origin
  const open = async (file: string) => {
    const b = await playwright.chromium.launch({ channel: process.env.E2E_CHANNEL || undefined, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fixture(file)}`] })
    const page = await (await b.newContext({ viewport: PHONE, baseURL, permissions: ['microphone'] })).newPage()
    return { b, page, problems: watch(page, origin) }
  }
  const [cust, work] = await Promise.all([open('problem-leak.wav'), open('chat-price.wav')])
  const c = cust.page
  const w = work.page
  const shot = (p: typeof c, name: string) => p.screenshot({ path: test.info().outputPath(`${name}.png`) })
  try {
    await c.goto('/login')
    await phoneSignIn(c)
    await expect(c).toHaveURL(/\/app$/)
    await c.goto('/app/find')
    await c.getByRole('button', { name: 'Record your problem' }).click()
    await c.waitForTimeout(9_000) // a loop and a half of the recording, so one whole sentence is in it
    await c.getByRole('button', { name: 'Stop recording' }).click()
    await timed('spoken problem on screen', () => expect(c.getByRole('heading', { name: 'Check your request' })).toBeVisible({ timeout: 60_000 }))
    await expect(c.getByRole('heading', { name: 'Plumber' })).toBeVisible()
    await shot(c, '1-problem')
    await c.getByRole('link', { name: 'Find available workers' }).click()
    const useMap = c.getByRole('button', { name: 'Use this location' })
    const useG10 = c.getByRole('button', { name: 'Use G-10, Islamabad instead' })
    await expect(useMap.or(useG10)).toBeVisible()
    await shot(c, '2-map')
    await (await useG10.isVisible() ? useG10 : useMap).click()
    await expect(c.locator('a.worker-link').first()).toBeVisible()
    await shot(c, '3-workers')
    await c.locator('a.worker-link', { hasText: 'Test Plumber' }).click()
    await c.getByRole('button', { name: 'Request this worker' }).click()
    await expect(c).toHaveURL(/\/app\/jobs\/\d+$/)
    const id = c.url().split('/').pop()

    await w.goto('/worker/login')
    await phoneSignIn(w)
    await expect(w).toHaveURL(/\/app$/)
    await w.goto(`/app/jobs/${id}`)
    await w.getByRole('button', { name: 'بول کر پیغام دیں' }).click()
    await w.waitForTimeout(8_000)
    await w.getByRole('button', { name: 'روکیں اور آواز بھیجیں' }).click()
    const offer = w.getByRole('button', { name: /روپے کی پیشکش بھیجیں/ })
    await timed('spoken price -> offer button', () => expect(offer).toContainText('1,500', { timeout: 60_000 }))
    await expect(offer).toBeInViewport()
    await expect(w.locator('.bubble.mine')).not.toContainText('₹')
    await shot(w, '4-spoken-price')
    await offer.click()
    const accept = c.getByRole('button', { name: 'Accept price' })
    await expect(accept).toBeVisible({ timeout: 20_000 })
    await accept.scrollIntoViewIfNeeded()
    await shot(c, '5-offer')
    await accept.click()
    await expect(c.locator('.start-code-digits')).toBeVisible()
    await shot(c, '6-code')
    await call(request, 'customer', 'POST', `/jobs/${id}/status`, { status: 'cancelled' })
    expect([...cust.problems, ...work.problems]).toEqual([])
  } finally {
    await Promise.all([cust.b.close(), work.b.close()])
  }
})
