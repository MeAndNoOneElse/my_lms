import { test, expect } from '@playwright/test'

const endpoint = process.env.LMS_TEST_URL
test.skip(!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint || ''), 'Use the disposable loopback LMS')

async function authenticate(page, username, password) {
  await page.goto('/login')
  await page.getByPlaceholder('Введите логин').fill(username)
  await page.getByPlaceholder('Введите пароль').fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.waitForURL('**/')
}

test('Моя неделя на телефоне: календарь, приватная выдача и отзыв подписки', async ({ page, request, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await authenticate(page, 'testuser', 'testpass123')
  const title = `Пара для календаря ${Date.now()}`
  const start = new Date(Date.now() + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  const auth = await request.post('/api/auth/token', { data: { username: 'testuser', password: 'testpass123' } })
  expect(auth.ok()).toBeTruthy()
  const token = (await auth.json()).access_token
  const imported = await request.put('/api/itmo/data?format=json', {
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    data: { schedule: [{ subject: title, starts_at: start }] },
  })
  expect(imported.ok()).toBeTruthy()

  const day = new Date()
  day.setHours(0, 0, 0, 0)
  const googleTitle = 'Тестовая встреча Google'
  await page.route('**/api/google/status', route => route.fulfill({ json: {
    calendar_enabled: true, calendar: 'connected', calendar_id: 'fixture', last_synced_at: day.toISOString(),
  } }))
  await page.route('**/api/google/events', route => route.fulfill({ json: {
    events: [{ id: 'g1', title: googleTitle, start: day.toISOString(), end: new Date(+day + 3600_000).toISOString(), all_day: false }],
  } }))
  const open = page.getByRole('button', { name: 'Открыть меню' })
  await open.click()
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await expect(nav.getByRole('link')).toHaveCount(4)
  await page.keyboard.press('Escape')
  await expect(open).toBeFocused()
  await open.click()
  await nav.getByRole('link', { name: 'Моя неделя' }).click()
  await expect(nav).toBeHidden()
  await expect(page.getByRole('heading', { name: 'Моя неделя' })).toBeVisible()
  await expect(page.getByText(googleTitle)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать .ics' }).click()
  expect((await download).suggestedFilename()).toBe('semester-league.ics')
  await page.getByText('Подписка на календарь LMS', { exact: true }).click()
  await page.getByRole('button', { name: 'Создать приватную ссылку' }).click()
  const field = page.getByLabel('Ссылка подписки (показывается один раз)')
  const first = await field.inputValue()
  const feed = await request.get(first)
  expect(await feed.text()).toContain(title)
  expect(await feed.text()).not.toContain(googleTitle)
  expect(feed.headers()['cache-control']).toBe('private, no-store')
  await page.getByRole('button', { name: 'Заменить ссылку (старая отключится)' }).click()
  await expect(field).not.toHaveValue(first)
  const second = await field.inputValue()
  expect((await request.get(first)).status()).toBe(404)
  await page.getByRole('button', { name: 'Отключить подписку' }).click()
  await expect(field).toHaveCount(0)
  expect((await request.get(second)).status()).toBe(404)

  const other = await browser.newPage({ baseURL: endpoint })
  try {
    await authenticate(other, 'alice', 'alicepass')
    await other.goto('/week')
    await expect(other.getByRole('heading', { name: 'Пары, дедлайны и встречи' })).toBeVisible()
    await expect(other.getByText(title)).toHaveCount(0)
    await expect(other.getByText(googleTitle)).toHaveCount(0)
  } finally {
    await other.close()
  }
})
