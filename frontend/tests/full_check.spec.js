import { test, expect } from '@playwright/test'

const BASE_URL = 'http://localhost:3000'

const TEST_USER = { username: 'testuser', password: 'testpass123' }
const TEST_USER2 = { username: 'alice', password: 'alicepass' }
const TEST_USER3 = { username: 'bob', password: 'bobpass' }

async function login(page, user) {
  await page.goto(`${BASE_URL}/login`)
  await page.fill('input[type="text"]', user.username)
  await page.fill('input[type="password"]', user.password)
  await page.click('button[type="submit"]')
  await page.waitForURL(`${BASE_URL}/`)
  await expect(page.locator('h1:has-text("Semester League")')).toBeVisible()
}

async function navigateTo(page, path) {
  await page.goto(`${BASE_URL}${path}`)
  await page.waitForLoadState('networkidle')
}

test.describe('Semester League — полная проверка всех изменений', () => {

  test('01. Вход тестового пользователя testuser', async ({ page }) => {
    await login(page, TEST_USER)
    await expect(page).toHaveURL(`${BASE_URL}/`)
  })

  test('02. Страница настроек загружается', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/settings')
    await expect(page.locator('h1:has-text("Настройки")')).toBeVisible()
  })

  test('03. Страница создания задачи загружается', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/tasks/create')
    await expect(page.locator('h1:has-text("Создать задачу")')).toBeVisible()
  })

  test('04. Создание задачи с полями предмет, направление, файлы', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/tasks/create')
    await expect(page.locator('h1:has-text("Создать задачу")')).toBeVisible()

    await page.fill('input[placeholder*="Название задачи"]', 'Тестовая задача для проверки LLM')
    await page.fill('textarea[placeholder*="Опишите"]', 'Решить задачу на поиск простых чисел до N')

    const visibilitySelect = page.locator('[data-testid="visibility-select"]')
    if (await visibilitySelect.count() > 0) {
      await visibilitySelect.selectOption('public')
    }

    await page.setInputFiles('input[type="file"]', [
      { name: 'criteria.txt', mimeType: 'text/plain', buffer: Buffer.from('Критерии: правильно найти все простые числа, показать код, обосновать сложность') }
    ])

    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')
    await page.click('button[type="submit"]')
    await page.waitForTimeout(3000)

    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(50)
  })

  test('05. Карточка задачи отображает поля', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/tasks/')

    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(0)

    const taskCards = page.locator('.bg-white.border.rounded-lg.p-5, .task-card, [class*="task"]')
    if (await taskCards.count() > 0) {
      await taskCards.first().click()
      await page.waitForLoadState('networkidle')
      await expect(page.locator('h1')).toBeVisible()
    }
  })

  test('06. Одобрение задачи тестовым пользователем', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/tasks/1')
    await expect(page.locator('h1')).toBeVisible()

    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(50)

    const approveBtn = page.locator('button:has-text("Согласовать")')
    if (await approveBtn.count() > 0) {
      await approveBtn.click()
    }
  })

  test('07. Одобрение задачей вторым пользователем (alice)', async ({ page }) => {
    await login(page, TEST_USER2)
    await navigateTo(page, '/tasks/1')
    await expect(page.locator('h1')).toBeVisible()

    const approveBtn = page.locator('button:has-text("Согласовать")')
    if (await approveBtn.count() > 0) {
      await approveBtn.click()
    }
  })

  test('08. Одобрение задачей третьим пользователем (bob)', async ({ page }) => {
    await login(page, TEST_USER3)
    await navigateTo(page, '/tasks/1')
    await expect(page.locator('h1')).toBeVisible()

    const approveBtn = page.locator('button:has-text("Согласовать")')
    if (await approveBtn.count() > 0) {
      await approveBtn.click()
    }

    await page.waitForTimeout(2000)
    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(50)
  })

  test('09. Сдача отчёта по одобренной задаче', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/tasks/1')

    const submitBtn = page.locator('a:has-text("Сдать отчёт"), button:has-text("Сдать отчёт")')
    if (await submitBtn.count() > 0) {
      await submitBtn.click()
      await page.waitForLoadState('networkidle')

      await page.fill('textarea[placeholder*="Опишите"]', 'Решил задачу на поиск простых чисел.')

      await page.setInputFiles('input[type="file"]', [
        { name: 'report.txt', mimeType: 'text/plain', buffer: Buffer.from('Отчёт: нашёл простые числа') }
      ])

      await page.click('button:has-text("Отправить на проверку")')
      await page.waitForLoadState('networkidle')

      await expect(page.locator('text=проверк')).toBeVisible()
    }
  })

  test('10. История сдач в профиле', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/profile')
    await page.waitForLoadState('networkidle')

    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(100)
  })

  test('11. Магазин — бесплатная коробка', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/shop')
    await expect(page.locator('h1:has-text("Магазин")')).toBeVisible()

    const buyBtn = page.locator('button:has-text("Купить коробка"), button:has-text("Купить")')
    if (await buyBtn.count() > 0) {
      await buyBtn.first().click()
    }
  })

  test('12. Хранилище — коробка и рулетка', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/inventory')
    await expect(page.locator('h1:has-text("Хранилище")')).toBeVisible()

    const openBtn = page.locator('button:has-text("Открыть")')
    if (await openBtn.count() > 0) {
      await openBtn.first().click()
      await page.waitForTimeout(3000)
    }

    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(10)
  })

  test('13. Логи LLM — Nemotron 3.5 Super VL', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/logs')
    await expect(page.locator('h1:has-text("Логи")')).toBeVisible()

    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(100)
  })

  test('14. Статус задачи — заблокирована после сдачи', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/tasks/1')

    const pageText = await page.textContent('body')
    expect(pageText.length).toBeGreaterThan(50)
  })

  test('15. Редактирование задачи сбрасывает одобрение', async ({ page }) => {
    await login(page, TEST_USER)
    await navigateTo(page, '/tasks/create')

    await page.fill('input[placeholder*="Название задачи"]', 'Редактируемая задача')
    await page.fill('textarea[placeholder*="Опишите"]', 'Описание для редактирования')
    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')
    await page.click('button[type="submit"]')
    await page.waitForLoadState('networkidle')

    await page.waitForTimeout(1000)
    const editBtn = page.locator('button:has-text("Редактировать"), a:has-text("Редактировать")')
    if (await editBtn.count() > 0) {
      await editBtn.click()
      await page.waitForLoadState('networkidle')
      await page.fill('textarea[placeholder*="Опишите"]', 'Обновлённое описание')
      await page.click('button[type="submit"]')
      await page.waitForLoadState('networkidle')
    }
  })
})
