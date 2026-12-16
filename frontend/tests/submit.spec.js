import { test, expect } from '@playwright/test'

test('сдача отчёта с отловом сетевых запросов', async ({ page }) => {
  const requests = []
  const responses = []
  const consoleLogs = []
  const pageErrors = []

  page.on('console', msg => consoleLogs.push('CONSOLE: ' + msg.text()))
  page.on('pageerror', err => pageErrors.push('ERROR: ' + err.message))
  page.on('request', req => requests.push('REQUEST: ' + req.method() + ' ' + req.url()))
  page.on('response', res => responses.push('RESPONSE: ' + res.status() + ' ' + res.url()))

  await page.goto('/login')
  await page.fill('input[type="text"]', 'testuser')
  await page.fill('input[type="password"]', 'testpass123')
  await page.click('button[type="submit"]')
  await page.waitForURL('/')

  await page.goto('/tasks/17')
  await page.waitForLoadState('networkidle')

  await page.locator('a:has-text("Сдать отчёт")').first().click()
  await page.waitForLoadState('networkidle')

  await page.fill('textarea[placeholder*="Опишите, что вы сделали"]', 'Тестовый отчёт из браузера')
  await page.click('button:has-text("Отправить на проверку")')
  await page.waitForTimeout(5000)

  console.log('\n=== ВСЕ ЗАПРОСЫ ===')
  requests.forEach(r => console.log(r))
  console.log('\n=== ВСЕ ОТВЕТЫ ===')
  responses.forEach(r => console.log(r))
  console.log('\n=== КОНСОЛЬ ===')
  consoleLogs.forEach(l => console.log(l))
  console.log('\n=== ОШИБКИ ===')
  pageErrors.forEach(e => console.log(e))
  console.log('\nФинальный URL:', page.url())
})
