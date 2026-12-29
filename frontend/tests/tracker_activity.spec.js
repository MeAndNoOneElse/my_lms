import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'

const endpoint = process.env.LMS_TEST_URL
const tracker = process.env.LMS_TRACKER_URL
test.skip(!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint || '') ||
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(tracker || ''), 'Needs isolated LMS and tracker fixtures')

async function login(page, user = 'testuser', password = 'testpass123') {
  await page.goto('/login')
  await page.getByPlaceholder('Введите логин').fill(user)
  await page.getByPlaceholder('Введите пароль').fill(password)
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.waitForURL('**/')
}

test('синтетические агрегаты через локальный трекер видны только владельцу', async ({page, browser}) => {
  const health = await page.request.get('/api/projects/options')
  expect(health.status()).toBe(401)
  await login(page)
  await page.goto('/activity')
  await expect(page.getByRole('heading', {name:'Активность ПК'})).toBeVisible()
  await page.getByRole('button', {name:/ключ синхронизации/}).first().click()
  const key = await page.getByLabel('Ключ синхронизации').inputValue()
  expect(key).toMatch(/^act_[A-Za-z0-9_-]{43}$/)
  const dashboard = await browser.newPage()
  await dashboard.goto(tracker)
  await dashboard.getByLabel('Ключ панели').fill(readFileSync('../.tmp/tracker-demo/panel-key', 'utf8').trim())
  await dashboard.getByRole('button', {name:'Открыть панель'}).click()
  await expect(dashboard.getByText('org.example.Editor')).toBeVisible()
  await dashboard.getByLabel('Адрес LMS').fill(endpoint)
  await dashboard.getByLabel('Ключ синхронизации').fill(key)
  await dashboard.getByRole('button', {name:'Подключить', exact:true}).click()
  await expect(dashboard.getByRole('status')).toContainText('Отправлено:')
  await page.getByRole('button', {name:'Обновить данные'}).click()
  await expect(page.getByText('org.example.Editor')).toBeVisible()
  await expect(page.getByText('example.org', {exact:true})).toBeVisible()
  if (process.env.LMS_SCREENSHOTS === '1') {
    // Never capture keys (even the disposable one later revoked by this test).
    await page.reload()
    await expect(page.getByText('org.example.Editor')).toBeVisible()
    await expect(page.getByLabel('Ключ синхронизации')).toHaveCount(0)
    await dashboard.screenshot({path:'../.tmp/artifacts/tracker.png'})
    await page.screenshot({path:'../.tmp/artifacts/lms-activity.png'})
  }
  const other = await browser.newPage({baseURL: endpoint})
  await login(other, 'alice', 'alicepass')
  await other.goto('/activity')
  await expect(other.getByRole('heading', {name:'Активность ПК'})).toBeVisible()
  await expect(other.getByText('org.example.Editor')).toHaveCount(0)
  await page.getByRole('button', {name:'Отозвать ключ'}).click()
  await expect(page.getByRole('status')).toContainText('Ключ отключён')
  await dashboard.getByRole('button', {name:'Отправить сейчас'}).click()
  await expect(dashboard.getByRole('status')).toContainText('Не отправлено')
  await dashboard.getByRole('button', {name:'Отключить', exact:true}).click()
  await dashboard.close()
  await other.close()
})

test('QR рисуется локально, граница Telegram заменена тестовой фикстурой', async ({page}) => {
  const signed = await page.request.post('/api/auth/token', {data:{username:'testuser',password:'testpass123'}})
  const {access_token} = await signed.json()
  expect(signed.ok()).toBeTruthy()
  let polls = 0
  await page.route('**/api/auth/telegram/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/config')) return route.fulfill({json:{enabled:true}})
    if (path.endsWith('/login/start')) return route.fulfill({json:{challenge:'offline',browser_secret:'fixture',
      deep_link:'https://t.me/fixture_bot?start=offline',code:'234567',expires_in:120}})
    if (path.endsWith('/login/poll')) {
      expect(route.request().postDataJSON()).toMatchObject({challenge:'offline',browser_secret:'fixture'})
      polls++
      return route.fulfill({json:polls === 1 ? {state:'started'} : {state:'authenticated',access_token}})
    }
    return route.abort()
  })
  await page.goto('/login')
  await page.getByRole('button', {name:'Войти через Telegram'}).click()
  const qr = page.getByRole('img', {name:'QR-код для открытия бота Telegram'})
  await expect(qr).toHaveAttribute('src', /^data:image\/png;base64,/)
  await expect(page.getByText('/confirm 234567')).toBeVisible()
  await page.waitForURL('**/')
  await expect(page.getByRole('heading', {name:'Доступные задачи'})).toBeVisible()
  expect(polls).toBe(2)
})
