import { crc32, deflateSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { DEV_NAME, DESKTOP, overflow, phoneSignIn, PHONE, watch } from './support'

// A small real PNG (a green card shape), so the browser can show it on the admin screen.
function cardPng(w = 86, h = 54): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([len, body, crc])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0)
  head.writeUInt32BE(h, 4)
  head[8] = 8 // bits per channel
  head[9] = 2 // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from([0x3a, 0x9d, 0x5c]))])
  const pixels = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))])
}

// A new worker each run (a verified worker cannot submit again, and a number belongs to one worker):
// the worker submits their CNIC, the admin marks it verified, a customer sees the badge.
test('worker sends their CNIC, admin verifies it, customer sees the badge', async ({ browser, request, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const stamp = Date.now()
  const who = `idcheck${stamp}`
  const workerToken = `dev:${who}-${DEV_NAME}`
  const name = `Card Test ${stamp % 100000}`
  const cnic = '3' + String(stamp).slice(-12)
  const shown = `${cnic.slice(0, 5)}-${cnic.slice(5, 12)}-${cnic.slice(12)}`
  const auth = { Authorization: `Bearer ${workerToken}` }
  expect((await request.post('/api/auth/session', { headers: auth, data: { role: 'worker' } })).ok()).toBeTruthy()
  const put = await request.put('/api/workers/me', { headers: auth, data: { name, trade: 'electrician', area: 'G-10', lat: 33.6762, lng: 73.014, skills: [], years_exp: 5, intro_audio_url: null } })
  expect(put.ok(), await put.text()).toBeTruthy()
  const workerId = ((await put.json()) as { id: number }).id

  const workerCtx = await browser.newContext({ viewport: PHONE })
  const adminCtx = await browser.newContext({ viewport: PHONE })
  const customerCtx = await browser.newContext({ viewport: DESKTOP })
  const [w, a, c] = await Promise.all([workerCtx.newPage(), adminCtx.newPage(), customerCtx.newPage()])
  const problems = [w, a, c].map((p) => watch(p, origin))

  // The worker (Urdu by default) types the number without dashes and takes the photo.
  await w.goto(`/worker/login?dev_as=${who}`)
  await phoneSignIn(w)
  await expect(w).toHaveURL(/\/app$/)
  await w.goto('/app/profile')
  const field = w.getByLabel('شناختی کارڈ نمبر')
  await expect(field).toHaveAttribute('inputmode', 'numeric')
  await expect(w.getByText('آپ کا کارڈ صرف شناخت جانچنے والی ٹیم دیکھے گی۔')).toBeVisible()
  await field.fill(cnic)
  await expect(field).toHaveValue(shown)
  const file = w.locator('input[type=file]')
  await expect(file).toHaveAttribute('capture', 'environment')
  await file.setInputFiles({ name: 'card.png', mimeType: 'image/png', buffer: cardPng() })
  await expect(w.locator('img.card-preview')).toBeVisible()
  expect(await overflow(w), 'worker identity form overflows at 375 px').toBe(0)
  await w.getByRole('button', { name: 'جانچ کے لیے بھیجیں' }).click()
  await expect(w.getByText('جانچ کا انتظار ہے')).toBeVisible()
  await expect(w.getByText(`*****-****${cnic.slice(9, 12)}-${cnic.slice(12)}`)).toBeVisible()

  // Nothing the worker can fetch holds the full number.
  for (const path of ['/api/me', '/api/workers/me/verification', `/api/workers/${workerId}`]) {
    const text = await (await request.get(path, { headers: auth })).text()
    expect(text, path).not.toContain(cnic)
    expect(text, path).not.toContain(shown)
  }

  // The admin signs in on the customer page and lands on the admin screen.
  await a.goto('/login?dev_as=admin')
  await phoneSignIn(a)
  await expect(a).toHaveURL(/\/app\/admin$/)
  await expect(a.getByRole('heading', { name: 'Identity checks' })).toBeVisible()
  await a.getByRole('button', { name: new RegExp(name) }).click()
  await expect(a.getByRole('heading', { name })).toBeFocused()
  await expect(a.locator('.cnic-full strong')).toHaveText(shown)
  const img = a.locator('.card-photo img')
  await expect(img).toBeVisible()
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(86)
  await expect(a.locator('.card-photo')).toHaveAttribute('href', /^blob:/)
  expect(await overflow(a), 'admin check overflows at 375 px').toBe(0)
  await a.getByRole('button', { name: 'Mark verified' }).click()
  await expect(a.getByText(`${name}: marked verified`)).toBeVisible()
  await expect(a.locator('#checks-title')).toBeFocused()
  await expect(a.getByRole('button', { name: new RegExp(name) })).toHaveCount(0)

  // A customer sees the badge on the worker's profile.
  await c.goto('/login')
  await phoneSignIn(c)
  await expect(c).toHaveURL(/\/app$/)
  await c.goto(`/app/workers/${workerId}`)
  await expect(c.getByRole('heading', { name })).toBeVisible()
  await expect(c.locator('.profile-header .badge', { hasText: 'ID verified' })).toBeVisible()

  // And the worker's own profile says so.
  await w.reload()
  await expect(w.locator('.id-status.verified')).toContainText('شناخت تصدیق شدہ')
  await expect(w.getByRole('button', { name: 'جانچ کے لیے بھیجیں' })).toHaveCount(0)

  expect(problems.flat()).toEqual([])
  await Promise.all([workerCtx.close(), adminCtx.close(), customerCtx.close()])
})
