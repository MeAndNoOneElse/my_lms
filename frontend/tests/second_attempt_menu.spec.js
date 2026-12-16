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

async function apiMe(page) {
  return page.evaluate(async () => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const r = await fetch('/api/users/me', { headers: { Authorization: 'Bearer ' + t } })
    return r.json()
  })
}

async function mySecondChanceCount(page) {
  return page.evaluate(async () => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const r = await fetch('/api/shop/items/mine', { headers: { Authorization: 'Bearer ' + t } })
    const items = await r.json()
    return items.filter((i) => i.item_code === 'second_chance' && i.is_active).length
  })
}

test.describe('Вторая попытка и структура меню', () => {

  test('01. Меню: слева LMS, справа магазин/хранилище, сверху профиль с рейтингом/настройками и счётчики валют', async ({ page }) => {
    test.setTimeout(60000)
    await page.setViewportSize({ width: 1400, height: 900 })
    await login(page, 'testuser', 'testpass123')
    await page.waitForLoadState('networkidle')

    const me = await apiMe(page)
    // Счётчики валют в шапке показывают реальные балансы
    const body = await page.textContent('body')
    expect(body).toContain(String(me.coins))
    expect(body).toContain('🍫')
    expect(body).toContain('🥜')
    expect(body).toContain('☕')

    // Левая панель — только LMS
    const leftAside = page.locator('aside').first()
    await expect(leftAside).toContainText('Задачи')
    await expect(leftAside).toContainText('Создать задачу')
    await expect(leftAside).toContainText('История сдач')
    await expect(leftAside).toContainText('Логи LLM')
    await expect(leftAside).not.toContainText('Рейтинг')
    await expect(leftAside).not.toContainText('Настройки')
    await expect(leftAside).not.toContainText('Магазин')

    // Правая панель — магазин и хранилище
    const rightAside = page.locator('aside').nth(1)
    await expect(rightAside).toContainText('Магазин и хранилище')
    await expect(rightAside).toContainText('Хранилище')
    await expect(rightAside).toContainText('Магазин')

    // Кнопка профиля сверху: внутри рейтинг и настройки
    await page.locator('div.rounded-full.cursor-pointer').first().click()
    await expect(page.locator('a:has-text("Рейтинг")').first()).toBeVisible()
    await expect(page.locator('a:has-text("Настройки")').first()).toBeVisible()
    await page.locator('a:has-text("Рейтинг")').first().click()
    await page.waitForURL('**/rating')
    await expect(page.locator('h1:has-text("Рейтинг")')).toBeVisible()
  })

  test('02. Покупка предмета «Вторая попытка» в магазине', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    const before = await mySecondChanceCount(page)
    // Порядок предметов: strike_freeze_1d(0), boost(1), deadline(2), avatar(3), frame(4), title(5), strike_3d(6), shield(7), second_chance(8)
    await page.locator('button:text-is("Купить")').nth(8).click()
    await expect(page.locator('text=Куплен предмет')).toBeVisible({ timeout: 15000 })
    const after = await mySecondChanceCount(page)
    expect(after).toBe(before + 1)
  })

  test('03. Вторая попытка: копирование предыдущей сдачи, повторная загрузка файлов, списание предмета', async ({ page }) => {
    test.setTimeout(600000)
    await login(page, 'testuser', 'testpass123')

    // Создаём личную задачу и одобряем её автором
    await page.goto(BASE_URL + '/tasks/create')
    await page.waitForLoadState('networkidle')
    await page.fill('input[placeholder*="Название задачи"]', 'Задача второй попытки-' + SUFFIX)
    await page.fill('textarea[placeholder*="Опишите, что нужно сделать"]', 'Реализовать функцию поиска простых чисел с тестами')
    const subjVals = await page.$$eval('[data-testid="subject-select"] option', (o) => o.map((x) => x.value).filter((v) => v !== ''))
    await page.selectOption('[data-testid="subject-select"]', subjVals[0])
    const dirVals = await page.$$eval('[data-testid="direction-select"] option', (o) => o.map((x) => x.value).filter((v) => v !== ''))
    await page.selectOption('[data-testid="direction-select"]', dirVals[0])
    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')
    await page.click('button[type="submit"]')
    await page.waitForURL(/\/tasks\/\d+/, { timeout: 120000 })
    await page.waitForLoadState('networkidle')

    await expect(page.locator('button:has-text("Одобрить задачу (0/1)")')).toBeVisible({ timeout: 30000 })
    await page.click('button:has-text("Одобрить задачу")')
    await page.waitForTimeout(2000)
    await page.click('a:has-text("Сдать отчёт")')
    await page.waitForLoadState('networkidle')

    // Первая попытка — намеренно нерелевантный отчёт (K_match должен быть < 0.6)
    const firstReport = 'Купил кофе и гулял с собакой, погода была отличная'
    await page.fill('textarea[placeholder*="Опишите, что вы сделали"]', firstReport)
    await page.locator('input[type="file"]').first().setInputFiles([
      { name: 'first.txt', mimeType: 'text/plain', buffer: Buffer.from('первая попытка файл') },
    ])
    await page.click('button:has-text("Отправить на проверку")')
    await page.waitForTimeout(2000)
    await page.click('button:has-text("Отправить на проверку LLM")')
    await expect(page.locator('text=Отчёт проверен')).toBeVisible({ timeout: 180000 })

    const resultBody = await page.textContent('body')
    expect(resultBody).toContain('Вторая попытка')
    const beforeRetry = await mySecondChanceCount(page)
    expect(beforeRetry).toBeGreaterThan(0)

    await page.click('a:has-text("Вторая попытка (скопировать и отправить заново)")')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=прикрепите файлы заново')).toBeVisible()

    // Текст предыдущей попытки скопирован — редактируем его
    const ta = page.locator('textarea[placeholder*="Опишите, что вы сделали"]')
    await expect(ta).toHaveValue(new RegExp('Купил кофе'))
    await ta.fill(firstReport + '. Исправление: реализовал решето Эратосфена, добавил тесты на простые числа')

    // Файлы прикрепляем заново
    await page.locator('input[type="file"]').first().setInputFiles([
      { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('вторая попытка файл с кодом решета') },
    ])

    await page.click('button:has-text("Отправить на проверку")')
    await page.waitForTimeout(2000)
    await page.click('button:has-text("Отправить на проверку LLM")')
    await expect(page.locator('text=Отчёт проверен')).toBeVisible({ timeout: 180000 })

    const afterRetry = await mySecondChanceCount(page)
    expect(afterRetry).toBe(beforeRetry - 1)
  })
})
