import { expect, test } from '@playwright/test'
import { overflow, phoneSignIn, PHONE, prepare, watch, WORKER_NAME } from './support'

// The main flow with two people on phones: a worker and a customer, each in their own browser.
// Passes without AI: an unclassified problem falls back to choosing the trade by its picture.
test('customer books, worker starts with the code and does the job, customer reviews', async ({ browser, request, baseURL }) => {
  const origin = new URL(baseURL!).origin
  await prepare(request)
  const workerCtx = await browser.newContext({ viewport: PHONE })
  const customerCtx = await browser.newContext({ viewport: PHONE })
  const w = await workerCtx.newPage()
  const c = await customerCtx.newPage()
  const problems = [w, c].map((p) => watch(p, origin))

  // The language switch flips the page direction on the landing page.
  await c.goto('/')
  await expect(c.locator('h1').first()).toBeVisible()
  expect(await overflow(c), 'landing page overflows at 375 px').toBe(0)
  await expect(c.locator('html')).toHaveAttribute('dir', 'ltr')
  await c.locator('header .lang-switch').click()
  await expect(c.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(c.locator('html')).toHaveAttribute('lang', 'ur')
  await c.locator('header .lang-switch').click()
  await expect(c.locator('html')).toHaveAttribute('dir', 'ltr')

  // A signed-out visit to the app lands on sign-in, and comes back after it.
  await c.goto('/app')
  await expect(c).toHaveURL(/\/login\?next=%2Fapp$/)
  await phoneSignIn(c)
  await expect(c).toHaveURL(/\/app$/)
  await expect(c.locator('.app-topbar h1')).toHaveText('Dashboard')
  await expect(c.locator('.dash')).toBeVisible()
  await expect(c.locator('.skeleton-card')).toHaveCount(0)
  expect(await overflow(c), 'customer dashboard overflows at 375 px').toBe(0)

  // The worker signs in (Urdu by default) and goes online.
  await w.goto('/worker/login')
  await expect(w.locator('html')).toHaveAttribute('dir', 'rtl')
  await phoneSignIn(w)
  await expect(w).toHaveURL(/\/app$/)
  const toggle = w.locator('button[role=switch]')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  expect(await overflow(w), 'worker home overflows at 375 px').toBe(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')

  // The customer describes the problem and confirms the trade.
  await c.getByRole('link', { name: 'New request' }).click()
  await expect(c).toHaveURL(/\/app\/find$/)
  await c.locator('#problem').fill('The kitchen tap is leaking under the sink')
  await c.getByRole('button', { name: 'Find the right trade' }).click()
  await expect(c).toHaveURL(/\/app\/find\/confirm$/)
  const picker = c.getByRole('heading', { name: 'Which trade do you need?' })
  const check = c.getByRole('heading', { name: 'Check your request' })
  await expect(picker.or(check)).toBeVisible()
  // Not classified (no AI): pick the plumber picture. Classified as something else: change it.
  if (await check.isVisible() && !(await c.getByRole('heading', { name: 'Plumber' }).isVisible())) {
    await c.getByRole('button', { name: 'Change trade' }).click()
  }
  if (await picker.isVisible()) await c.locator('button.trade-tile', { hasText: 'Plumber' }).click()
  await expect(check).toBeVisible()
  // The work needs two days: one press on the plus button of the days stepper.
  const days = c.getByRole('group', { name: 'How many days of work?' })
  await expect(days.locator('output')).toHaveText('1 day')
  await days.getByRole('button', { name: 'One more' }).click()
  await expect(days.locator('output')).toHaveText('2 days')
  expect(await overflow(c), 'request check with the days stepper overflows at 375 px').toBe(0)
  await c.getByRole('link', { name: 'Find available workers' }).click()

  // The location: the map starts at G-10; without map tiles the page offers G-10 as a button.
  await expect(c).toHaveURL(/\/app\/find\/location$/)
  const useMap = c.getByRole('button', { name: 'Use this location' })
  const useG10 = c.getByRole('button', { name: 'Use G-10, Islamabad instead' })
  await expect(useMap.or(useG10)).toBeVisible()
  await (await useG10.isVisible() ? useG10 : useMap).click()

  // The customer opens the worker and requests him.
  await expect(c).toHaveURL(/\/app\/workers$/)
  await c.locator('a.worker-link', { hasText: WORKER_NAME }).click()
  await expect(c).toHaveURL(/\/app\/workers\/\d+$/)
  await c.getByRole('button', { name: 'Request this worker' }).click()
  await expect(c).toHaveURL(/\/app\/jobs\/\d+$/)
  const id = c.url().split('/').pop()

  // The customer sends a text message.
  await c.getByRole('textbox', { name: 'Message' }).fill('Please come after 5 pm')
  await c.getByRole('button', { name: 'Send message' }).click()
  await expect(c.locator('.bubble.mine', { hasText: 'Please come after 5 pm' })).toBeVisible()

  // The job reaches the worker's home page (it refreshes every 5 s); the worker offers Rs 1,500.
  await w.locator(`a[href="/app/jobs/${id}"]`).click({ timeout: 20_000 })
  await expect(w).toHaveURL(new RegExp(`/app/jobs/${id}$`))
  // Before offering, the worker sees it is a two-day job.
  await expect(w.locator('.card .badge', { hasText: '2 دن کا کام' })).toBeVisible()
  await w.locator(`a[href="/app/jobs/${id}/offer"]`).click()
  // The offer screen shows the usual plumber price (from the seeded jobs) and judges the typed price live.

  await expect(w.getByRole('button', { name: /مناسب قیمت لگائیں/ })).toBeVisible()
  for (const key of ['1', '5', '00']) await w.locator('.keypad').getByRole('button', { name: key, exact: true }).click()
  await expect(w.locator('.price')).toHaveText('Rs 1,500')
  await expect(w.locator('.price-days')).toHaveText('Rs 1,500 روزانہ × 2 دن = Rs 3,000')
  await expect(w.locator('.fair-meter')).toContainText('پلمبر کی ایک دن کی عام قیمت')
  await expect(w.locator('.fair-verdict')).toContainText(/عام قیمت (سے کم|کے اندر|سے زیادہ)/)
  await w.getByRole('button', { name: 'پیشکش بھیجیں' }).click()
  await expect(w).toHaveURL(new RegExp(`/app/jobs/${id}$`))

  // The offer reaches the customer's chat (it refreshes every 4 s) with the fair-price meter; the customer accepts.
  const accept = c.getByRole('button', { name: 'Accept price' })
  await expect(accept).toBeVisible({ timeout: 20_000 })
  await expect(c.locator('.offer .fair-verdict')).toContainText(/Fair price: (Below|Within|Above) the usual range/)
  await expect(c.locator('.offer .fair-meter')).toContainText(/Usual for a plumber: Rs [\d,]+ to [\d,]+ per day/)
  await expect(c.locator('.offer .price-days')).toHaveText('Rs 1,500 per day × 2 days = Rs 3,000')
  await accept.click()
  await expect(c).toHaveURL(new RegExp(`/app/jobs/${id}/status$`))
  await expect(c.getByRole('heading', { name: `Booked with ${WORKER_NAME}` })).toBeVisible()
  await expect(c.locator('.card-accent .price-days')).toHaveText('Rs 1,500 per day × 2 days = Rs 3,000')

  // The customer's page shows the start code.
  const code = (await c.locator('.start-code-digits').textContent())!.replace(/\s/g, '')
  expect(code).toMatch(/^\d{4}$/)
  expect(await overflow(c), 'customer job page with the code overflows at 375 px').toBe(0)

  // The worker's chat shows the job is booked; the worker types the code on the pad, which starts the work, then completes it.
  await w.locator(`a[href="/app/jobs/${id}/status"]`).first().click({ timeout: 20_000 })
  await expect(w.locator('.start-code-digits')).toHaveCount(0)
  expect(await overflow(w), 'worker start pad overflows at 375 px').toBe(0)
  for (const d of code) await w.locator('.code-pad').getByRole('button', { name: d, exact: true }).click()
  await expect(w.getByRole('heading', { name: 'کام جاری ہے' })).toBeVisible()
  await w.getByRole('button', { name: 'کام مکمل', exact: true }).click()
  await w.getByRole('button', { name: 'ہاں، مکمل' }).click()
  await expect(w.getByRole('heading', { name: 'کام مکمل ہو گیا' })).toBeVisible()

  // The customer's job page shows the job complete (it refreshes every 5 s); the customer reviews it.
  await c.getByRole('link', { name: 'Leave a review' }).click({ timeout: 20_000 })
  await expect(c).toHaveURL(new RegExp(`/app/jobs/${id}/review$`))
  const submit = c.getByRole('button', { name: 'Submit review' })
  await expect(submit).toBeDisabled()
  await c.getByRole('radiogroup', { name: 'Quality of work' }).getByRole('radio', { name: '5 of 5 stars' }).check()
  await c.getByRole('radiogroup', { name: 'Punctuality' }).getByRole('radio', { name: '4 of 5 stars' }).check()
  await expect(submit).toBeDisabled() // all three are required
  await c.getByRole('radiogroup', { name: 'Fair price' }).getByRole('radio', { name: '5 of 5 stars' }).check()
  await expect(c.getByText('Overall 4.7 out of 5')).toBeVisible()
  await c.locator('#review').fill('Fixed the leak quickly and cleanly.')
  await submit.click()
  await expect(c.getByRole('heading', { name: 'Thank you for your review' })).toBeVisible()

  expect(problems.flat()).toEqual([])
  await workerCtx.close()
  await customerCtx.close()
})
