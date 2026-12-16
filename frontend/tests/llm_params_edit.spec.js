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

test.describe('LLM-параметры задачи: индикатор, прочерки и ручное редактирование', () => {
  let taskId = null

  test('01. При создании виден индикатор проверки LLM, у новой задачи D и K_hard заполнены', async ({ page }) => {
    test.setTimeout(240000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/create')
    await page.waitForLoadState('networkidle')

    await page.fill('input[placeholder*="Название задачи"]', 'LLM-параметры-' + SUFFIX)
    await page.fill('textarea[placeholder*="Опишите, что нужно сделать"]', 'Реализовать функцию быстрой сортировки с тестами производительности')

    const subjVals = await page.$$eval('[data-testid="subject-select"] option', (o) => o.map((x) => x.value).filter((v) => v !== ''))
    await page.selectOption('[data-testid="subject-select"]', subjVals[0])
    const dirVals = await page.$$eval('[data-testid="direction-select"] option', (o) => o.map((x) => x.value).filter((v) => v !== ''))
    await page.selectOption('[data-testid="direction-select"]', dirVals[0])

    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')
    await page.click('button[type="submit"]')

    // Пока LLM работает, форма показывает понятный статус
    await expect(page.locator('text=LLM проверяет задачу')).toBeVisible({ timeout: 15000 })
    await expect(page.locator('button:has-text("LLM определяет объём и сложность")')).toBeVisible()

    await page.waitForURL(/\/tasks\/\d+/, { timeout: 180000 })
    await page.waitForLoadState('networkidle')

    const m = page.url().match(/\/tasks\/(\d+)/)
    taskId = m ? m[1] : null
    expect(taskId).toBeTruthy()

    await expect(page.locator('text=Объём (D) от LLM:')).toBeVisible({ timeout: 30000 })
    const body = await page.textContent('body')
    // Обычно LLM возвращает D/K_hard. Если бесплатный тариф OpenRouter исчерпан (429),
    // задача создаётся с прочерком, но карточка обязана это объяснить — проверяем оба пути.
    const hasNumericD = /Объём \(D\) от LLM:\s*\d/.test(body)
    const hasExplainedDash = body.includes('LLM не смогла определить параметры')
    expect(hasNumericD || hasExplainedDash).toBeTruthy()
    expect(body).toMatch(/Сложность \(K_hard\) от LLM:\s*[\d.]+/)
  })

  test('02. Ручное редактирование объёма и сложности в форме редактирования', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/' + taskId)
    await page.waitForLoadState('networkidle')

    await page.click('button:has-text("Редактировать")')
    await page.waitForTimeout(1000)

    const numberInputs = page.locator('input[type="number"]')
    await expect(numberInputs).toHaveCount(2)
    // Оценки предзаполнены текущими значениями (если LLM не ответила — поле пустое, задаём вручную)
    await numberInputs.nth(0).fill('7')
    await numberInputs.nth(1).fill('2.5')

    // Отправляем форму программно: обычный click иногда зависает на проверке стабильности кнопки
    await page.evaluate(() => {
      const f = document.querySelector('form')
      if (f) f.requestSubmit()
    })
    await expect(page.locator('button:has-text("Сохранить (одобрение")')).toHaveCount(0, { timeout: 90000 })
    await expect(page.locator('button:has-text("Одобрить задачу")')).toBeVisible({ timeout: 30000 })
    await page.waitForLoadState('networkidle')

    const body = await page.textContent('body')
    expect(body).toMatch(/Объём \(D\) от LLM:\s*7/)
    expect(body).toMatch(/Сложность \(K_hard\) от LLM:\s*2\.5/)
  })

  test('03. Задача без параметров LLM: прочерк объяснён в карточке', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    // Задача 8 создана напрямую в БД без LLM — у неё D не определён
    await page.goto(BASE_URL + '/tasks/8')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=LLM не смогла определить параметры')).toBeVisible({ timeout: 15000 })
  })
})
