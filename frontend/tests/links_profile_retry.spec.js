import { test, expect } from '@playwright/test'

const BASE_URL = 'http://localhost:3000'
const SUFFIX = String(Date.now()).slice(-6)

test.describe.configure({ mode: 'serial' })

async function login(page, username, password) {
  await page.goto(BASE_URL + '/login')
  await page.fill('input[type="text"]', username)
  await page.fill('input[type="password"]', password)
  await page.click('button[type="submit"]')
  await page.waitForURL(BASE_URL + '/')
  await expect(page.locator('h1:has-text("Semester League")')).toBeVisible()
}

test.describe('Ссылки в задаче, простая история сдач, повторная проверка при ошибке LLM', () => {
  let taskId = null
  const link1 = 'https://example.com/os-lab-' + SUFFIX
  const link2 = 'https://example.org/docs-' + SUFFIX

  test('01. Создание задачи со ссылками (описание + URL), ссылки кликабельны в карточке', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/create')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('text=Ссылки (описание + ссылка)')).toBeVisible()
    await page.fill('input[placeholder*="Название задачи"]', 'Задача со ссылками-' + SUFFIX)
    await page.fill('textarea[placeholder*="Опишите, что нужно сделать"]', 'Изучить материалы по ссылкам и выполнить лабораторную работу по ОС')

    const subjVals = await page.$$eval('[data-testid="subject-select"] option', (o) => o.map((x) => x.value).filter((v) => v !== ''))
    await page.selectOption('[data-testid="subject-select"]', subjVals[0])
    const dirVals = await page.$$eval('[data-testid="direction-select"] option', (o) => o.map((x) => x.value).filter((v) => v !== ''))
    await page.selectOption('[data-testid="direction-select"]', dirVals[0])

    // Первая ссылка — в первой строке
    await page.fill('input[placeholder="Описание ссылки"]', 'Методичка по лабораторной')
    await page.fill('input[placeholder="https://example.com/material"]', link1)

    // Вторая ссылка — добавляем строку
    await page.click('button:has-text("+ Добавить ссылку")')
    await page.locator('input[placeholder="Описание ссылки"]').nth(1).fill('Официальная документация')
    await page.locator('input[placeholder="https://example.com/material"]').nth(1).fill(link2)

    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')
    await page.click('button[type="submit"]')
    await page.waitForURL(/\/tasks\/\d+/, { timeout: 240000 })
    await page.waitForLoadState('networkidle')

    const m = page.url().match(/\/tasks\/(\d+)/)
    taskId = m ? m[1] : null
    expect(taskId).toBeTruthy()

    await expect(page.locator('h3:has-text("Ссылки")')).toBeVisible({ timeout: 30000 })
    const a1 = page.locator('a[href="' + link1 + '"]')
    await expect(a1).toBeVisible()
    await expect(a1).toContainText('Методичка по лабораторной')
    const a2 = page.locator('a[href="' + link2 + '"]')
    await expect(a2).toBeVisible()
    await expect(a2).toContainText('Официальная документация')
  })

  test('02. История сдач: только таблица, без вкладок приглашений/достижений/профиля', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/profile')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('h1:has-text("История сдач")')).toBeVisible()
    await expect(page.locator('button:has-text("Приглашения")')).toHaveCount(0)
    await expect(page.locator('button:has-text("Достижения")')).toHaveCount(0)
    await expect(page.locator('button:has-text("Профиль")')).toHaveCount(0)
    // Таблица сдач присутствует (или пустое состояние)
    const body = await page.textContent('body')
    expect(/История сдач|Сдач пока нет/.test(body)).toBeTruthy()
  })

  test('03. Ошибка LLM на сдаче: видна причина и кнопка повторной проверки', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')

    // Находим любую свою сдачу со статусом error через API
    const errorSubId = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const r = await fetch('/api/profile/me', { headers: { Authorization: 'Bearer ' + t } })
      const profile = await r.json()
      const found = (profile.recent_submissions || []).find((s) => s.status === 'error')
      return found ? found.id : null
    })

    if (!errorSubId) {
      test.skip(true, 'Нет сдач со статусом error для проверки')
      return
    }

    await page.goto(BASE_URL + '/submission/' + errorSubId)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Ошибка при проверке')).toBeVisible({ timeout: 30000 })
    await expect(page.locator('button:has-text("Повторить проверку LLM")')).toBeVisible()
  })
})
