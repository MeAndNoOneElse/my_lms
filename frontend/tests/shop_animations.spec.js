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

test.describe('Анимации магазина и коробки, группировка одинаковых предметов', () => {

  test('01. Покупка предмета: анимация с иконкой и искрами, закрывается кнопкой', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')

    // Порядок предметов из API: 2 — перенос дедлайна (как в shop_economy)
    await page.locator('button:text-is("Купить")').nth(2).click()

    const overlay = page.locator('[data-testid="purchase-animation"]')
    await expect(overlay).toBeVisible({ timeout: 15000 })
    await expect(overlay).toContainText('Куплен предмет')
    await expect(overlay.locator('.purchase-bounce')).toBeVisible()
    await expect(overlay.locator('.sparkle').first()).toBeVisible()

    await page.click('[data-testid="purchase-close"]')
    await expect(overlay).toHaveCount(0)
  })

  test('02. Одинаковые предметы в хранилище — одна карточка со счётчиком ×N', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')

    // Покупаем перенос дедлайна ещё два раза (всего с прошлого теста минимум 3)
    for (let i = 0; i < 2; i++) {
      await page.locator('button:text-is("Купить")').nth(2).click()
      await expect(page.locator('[data-testid="purchase-animation"]')).toBeVisible({ timeout: 15000 })
      await page.click('[data-testid="purchase-close"]')
      await page.waitForTimeout(400)
    }

    await page.goto(BASE_URL + '/inventory')
    await page.waitForLoadState('networkidle')

    // Одна кнопка применения на все одинаковые предметы, а не по карточке на каждый
    await expect(page.locator('button:has-text("Перенести дедлайн задачи")')).toHaveCount(1)
    const badge = page.locator('[data-testid="item-count"]', { hasText: '×' }).first()
    await expect(badge).toBeVisible()
    const badgeText = await badge.textContent()
    expect(Number(badgeText.replace('×', ''))).toBeGreaterThanOrEqual(3)
    await expect(page.locator('text=Предметы (')).toBeVisible()
  })

  test('03. Покупка коробки: анимация, в хранилище коробка открывается тряской, вспышкой и наградой', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')

    await page.goto(BASE_URL + '/shop')
    await page.waitForLoadState('networkidle')
    // Порядок коробок из API: 1) бесплатная, 2) стартовая (кнопки «Купить коробку»)
    await page.locator('button:has-text("Купить коробку")').nth(1).click()

    const overlay = page.locator('[data-testid="purchase-animation"]')
    await expect(overlay).toBeVisible({ timeout: 15000 })
    await expect(overlay).toContainText('Куплена коробка')
    await page.click('[data-testid="purchase-close"]')

    await page.goto(BASE_URL + '/inventory')
    await page.waitForLoadState('networkidle')

    const starterCard = page.locator('div.bg-white.border.rounded-xl', { hasText: 'Стартовая коробка' }).first()
    await expect(starterCard).toBeVisible({ timeout: 30000 })
    await starterCard.locator('button:has-text("Открыть")').click()

    // Фазы анимации: тряска коробки видна сразу после клика
    const opening = page.locator('[data-testid="box-opening"]')
    await expect(opening).toBeVisible({ timeout: 10000 })
    await expect(opening.locator('.box-shake')).toBeVisible()
    await expect(opening.locator('.box-spinup')).toBeVisible()
    await expect(opening.locator('.box-flash')).toBeAttached()

    // Вспышка завершается показом награды
    const reward = page.locator('[data-testid="box-reward"]')
    await expect(reward).toBeVisible({ timeout: 20000 })
    await expect(reward).toContainText('Выпало')
    await expect(reward.locator('.reward-pop')).toBeVisible()
  })
})
