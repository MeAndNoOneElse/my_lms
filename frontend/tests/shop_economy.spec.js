import { test, expect } from '@playwright/test'

const BASE_URL = 'http://localhost:3000'

test.describe.configure({ mode: 'serial' })

async function login(page, username, password) {
  await page.goto(BASE_URL + '/login')
  await page.fill('input[type="text"]', username)
  await page.fill('input[type="password"]', password)
  await page.click('button[type="submit"]')
  await page.waitForURL(BASE_URL + '/')
  await expect(page.locator('h1:has-text("Semester League")')).toBeVisible()
}

async function logout(page) {
  await page.context().clearCookies()
  await page.goto(BASE_URL + '/login')
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
  await page.goto(BASE_URL + '/login')
  await page.waitForLoadState('networkidle')
}

async function apiMe(page) {
  return page.evaluate(async () => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const r = await fetch('/api/users/me', { headers: { Authorization: 'Bearer ' + t } })
    return r.json()
  })
}

test.describe('Экономика магазина, хранилища и предметов', () => {

  test('01. Обмен рейтинга на монеты (в одну сторону, 1:1)', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/exchange')
    await page.waitForLoadState('networkidle')
    const before = await apiMe(page)
    await page.fill('input[type="number"]', '100')
    await page.click('button:has-text("Обменять на монеты")')
    await expect(page.locator('text=Обменено: 100 монет')).toBeVisible({ timeout: 15000 })
    const after = await apiMe(page)
    expect(after.coins).toBe(before.coins + 100)
    expect(after.current_season_rating).toBe(before.current_season_rating - 100)
  })

  test('02. Покупка реальной валюты за монеты (шоколадка дорого)', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h3:has-text("Реальная валюта")')).toBeVisible()
    await expect(page.locator('text=Цена: 500 монет').first()).toBeVisible()

    const before = await apiMe(page)
    await page.locator('button:has-text("Купить за 500")').click()
    await expect(page.locator('text=Куплено: chocolates ×1')).toBeVisible({ timeout: 15000 })
    const after = await apiMe(page)
    expect(after.chocolates).toBe((before.chocolates || 0) + 1)
    expect(after.coins).toBe(before.coins - 500)
  })

  test('03. Списание реальной валюты: владелец создаёт заявку, друзья подтверждают покупку в реале', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')

    await page.selectOption('select', 'chocolates')
    await page.fill('input[type="number"]', '1')
    await page.click('button:has-text("Создать заявку на списание")')
    await expect(page.locator('text=Заявка на списание создана')).toBeVisible({ timeout: 15000 })

    await logout(page)
    await login(page, 'alice', 'alicepass')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=testuser: chocolates ×1')).toBeVisible()
    await page.click('button:has-text("Купил в реале")')
    await expect(page.locator('text=Подтверждение учтено (1/2)')).toBeVisible({ timeout: 15000 })

    await logout(page)
    await login(page, 'bob', 'bobpass')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    await page.click('button:has-text("Купил в реале")')
    await expect(page.locator('text=валюта списана')).toBeVisible({ timeout: 15000 })

    await logout(page)
    await login(page, 'testuser', 'testpass123')
    const me = await apiMe(page)
    expect(me.chocolates).toBe(0)
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=completed').first()).toBeVisible({ timeout: 30000 })
  })

  test('04. Коробка: покупка в магазине, открытие в хранилище без повторного списания', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    const before = await apiMe(page)

    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    // Состав стартовой коробки виден до покупки, включая монеты и средний возврат
    await expect(page.locator('text=Монеты ×40').first()).toBeVisible()
    await expect(page.locator('text=Средний возврат монетами').first()).toBeVisible()

    // Порядок коробок из API: 1) бесплатная, 2) стартовая — кликаем вторую кнопку
    await page.locator('button:has-text("Купить коробку")').nth(1).click()
    await expect(page.locator('text=Куплена коробка')).toBeVisible({ timeout: 15000 })
    const afterBuy = await apiMe(page)
    expect(afterBuy.coins).toBe(before.coins - 40)

    await page.goto(BASE_URL + '/inventory')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Хранилище")')).toBeVisible()

    await page.locator('button:has-text("Открыть")').first().click()
    await expect(page.locator('text=Открываем коробку')).toBeVisible({ timeout: 10000 })
    await expect(page.locator('text=Выпало').first()).toBeVisible({ timeout: 30000 })

    const afterOpen = await apiMe(page)
    // Открытие не должно списывать монеты повторно (возможен выигрыш монетами)
    expect(afterOpen.coins).toBeGreaterThanOrEqual(afterBuy.coins)
  })

  test('05. Предметы: бустер пассивен, заморозка стрика используется из хранилища', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')

    // Порядок предметов из API: 0 — заморозка стрика, 1 — бустер, 2 — перенос дедлайна
    await page.locator('button:text-is("Купить")').nth(1).click()
    await expect(page.locator('text=Куплен предмет')).toBeVisible({ timeout: 15000 })

    await page.locator('button:text-is("Купить")').nth(0).click()
    await expect(page.locator('text=Куплен предмет')).toBeVisible({ timeout: 15000 })

    await page.goto(BASE_URL + '/inventory')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Сработает автоматически при следующей проверке').first()).toBeVisible()

    await page.locator('button:has-text("Использовать заморозку стрика")').first().click()
    await expect(page.locator('text=Предмет применён')).toBeVisible({ timeout: 15000 })
    const me = await apiMe(page)
    expect(me.streak_frozen_until).toBeTruthy()
  })

  test('06. Предмет переноса дедлайна применяется к выбранной задаче', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')

    await page.locator('button:text-is("Купить")').nth(2).click()
    await expect(page.locator('text=Куплен предмет')).toBeVisible({ timeout: 15000 })

    await page.goto(BASE_URL + '/inventory')
    await page.waitForLoadState('networkidle')
    await page.locator('button:has-text("Перенести дедлайн задачи")').first().click()
    await page.waitForTimeout(1000)
    await page.locator('button:text-is("Применить")').click()
    await expect(page.locator('text=Предмет применён')).toBeVisible({ timeout: 15000 })
  })

  test('07. Бесплатная коробка покупается за 0 монет', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    const before = await apiMe(page)
    // Порядок коробок из API: первая кнопка — бесплатная коробка
    await page.locator('button:has-text("Купить коробку")').first().click()
    await expect(page.locator('text=Куплена коробка')).toBeVisible({ timeout: 15000 })
    const after = await apiMe(page)
    expect(after.coins).toBe(before.coins)
  })
})
