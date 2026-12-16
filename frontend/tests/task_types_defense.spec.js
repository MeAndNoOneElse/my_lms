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

async function selectFirstReal(page, selector) {
  const values = await page.$$eval(selector + ' option', (opts) => opts.map((o) => o.value).filter((v) => v !== ''))
  await page.selectOption(selector, values[0])
}

test.describe('Типы задач, защита, инфо и логи LLM', () => {
  let simpleTaskId = null
  let fixtureSubId = null

  test('01. Страница «Инфо» в левом меню описывает механики', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.locator('aside').first().locator('a[href="/info"]').click()
    await page.waitForURL('**/info')
    await expect(page.locator('h1:has-text("Как устроен Semester League")')).toBeVisible()
    const body = await page.textContent('body')
    expect(body).toContain('Сезоны')
    expect(body).toContain('Вторая попытка')
    expect(body).toContain('Защита')
    expect(body).toContain('Рейтинг')
    expect(body).toContain('Календарь')
  })

  test('02. Простая задача: без файлов и LLM, +10 сразу, реальный результат потом', async ({ page }) => {
    test.setTimeout(600000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/create')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('[data-testid="task-type-select"]')).toBeVisible()
    await page.selectOption('[data-testid="task-type-select"]', 'simple')

    // Для простой задачи полей файлов и критериев нет
    await expect(page.locator('input[type="file"]')).toHaveCount(0)
    await expect(page.locator('textarea[placeholder*="критерии"]')).toHaveCount(0)

    await page.fill('input[placeholder*="Название задачи"]', 'Простая тестовая задача-' + SUFFIX)
    await page.fill('textarea[placeholder*="Опишите, что нужно сделать"]', 'Пройти онлайн-тест по Python из 20 вопросов и получить сертификат')
    await selectFirstReal(page, '[data-testid="subject-select"]')
    await selectFirstReal(page, '[data-testid="direction-select"]')
    // Ссылка есть и в простой задаче
    await page.fill('input[placeholder*="example.com/material"]', 'https://example.com/test-olimp-' + SUFFIX)
    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')

    await page.click('button[type="submit"]')
    await page.waitForURL(/\/tasks\/\d+/, { timeout: 240000 })
    await page.waitForLoadState('networkidle')
    const m = page.url().match(/\/tasks\/(\d+)/)
    simpleTaskId = m ? m[1] : null
    expect(simpleTaskId).toBeTruthy()
    await expect(page.locator('text=Простая (без LLM)')).toBeVisible({ timeout: 30000 })

    // Вручную выставляем D=5, K_hard=1.0 для детерминированного расчёта (до первой сдачи)
    await page.click('button:has-text("Редактировать")')
    await page.waitForTimeout(1500)
    const nums = page.locator('input[type="number"]')
    await nums.nth(0).fill('5')
    await nums.nth(1).fill('1')
    await page.evaluate(() => {
      const f = document.querySelector('form')
      if (f) f.requestSubmit()
    })
    // Ждём именно завершения PUT редактирования: иначе клик «Одобрить» может
    // уйти раньше, и завершающийся PUT сбросит одобрение обратно в 0/1.
    await expect(page.locator('button:has-text("Одобрить задачу (0/1)")')).toBeVisible({ timeout: 90000 })
    // Модалка закрывается только после завершения PUT (LLM может пересчитывать D/K_hard)
    await expect(page.locator('text=Сохранение сбросит одобрение')).toHaveCount(0, { timeout: 240000 })
    await page.waitForTimeout(1000)
    await page.waitForLoadState('networkidle')

    // Одобряет автор (личная) и сдаёт: LLM-проверки нет, сразу +10
    await page.click('button:has-text("Одобрить задачу")')
    await expect(page.locator('a:has-text("Сдать отчёт")')).toBeVisible({ timeout: 60000 })
    await page.click('a:has-text("Сдать отчёт")')
    await page.waitForLoadState('networkidle')
    await page.fill('textarea[placeholder*="Опишите, что вы сделали"]', 'Прошёл тест, результат будет позже')
    await page.click('button:has-text("Отправить на проверку")')
    await page.waitForTimeout(2500)

    await expect(page.locator('text=Простая задача: реальный результат')).toBeVisible({ timeout: 30000 })
    await expect(page.locator('button:has-text("Отправить на проверку LLM")')).toHaveCount(0)
    let body = await page.textContent('body')
    expect(body).toMatch(/Итоговый рейтинг S\s*10/)

    // Вводим реальный результат 80: 10 + (80/100)*5*10*1 = 50
    await page.fill('[data-testid="real-score-input"]', '80')
    await page.click('button:has-text("Сохранить реальный результат")')
    await page.waitForTimeout(2500)
    body = await page.textContent('body')
    expect(body).toMatch(/Итоговый рейтинг S\s*50/)
  })

  test('03. Защита: страница ответов, +5 за каждый правильный (минимум 3)', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')

    // Находим фикстурную сдачу через API профиля
    fixtureSubId = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const r = await fetch('/api/submissions/', { headers: { Authorization: 'Bearer ' + t } })
      const subs = await r.json()
      const found = (subs || []).find((s) => (s.task_title || '').includes('DefenseFixtureTask') && s.defense_status !== 'passed')
      return found ? found.id : null
    })
    expect(fixtureSubId).toBeTruthy()

    await page.goto(BASE_URL + '/defense/' + fixtureSubId)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Защита работы")')).toBeVisible({ timeout: 30000 })

    // Тестовые вопросы: правильные варианты в фикстуре — первые (индексы 0, 4, 8 среди радиокнопок)
    const radios = page.locator('input[type="radio"]')
    await expect(radios).toHaveCount(12)
    await radios.nth(0).check({ force: true })
    await radios.nth(4).check({ force: true })
    await radios.nth(8).check({ force: true })

    // Открытые вопросы
    const textareas = page.locator('textarea')
    await textareas.nth(0).fill('Решето быстрое, потому что каждое число вычёркивается один раз')
    await textareas.nth(1).fill('Для N=2 результат должен быть [2]')

    await page.click('button:has-text("Отправить ответы на проверку")')
    await expect(page.locator('text=Защита пройдена')).toBeVisible({ timeout: 180000 })

    await page.goto(BASE_URL + '/submission/' + fixtureSubId)
    await page.waitForLoadState('networkidle')
    const body = await page.textContent('body')
    expect(body).toContain('Защита пройдена')
    // Финал: 100 + бонус защиты (3 тестовых = +15 минимум; открытые может зачесть LLM — тогда +25)
    expect(body).toMatch(/11[5-9]|12\d/)
  })

  test('04. Логи LLM: фильтры по типу и пользователю, константы ответа', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/logs')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('h1:has-text("Логи LLM")')).toBeVisible()
    await expect(page.locator('[data-testid="log-kind-filter"]')).toBeVisible()
    await expect(page.locator('[data-testid="log-user-filter"]')).toBeVisible()

    // Фильтр по созданию задач — должны быть записи от разных пользователей за тесты
    await page.selectOption('[data-testid="log-kind-filter"]', 'task_creation')
    await page.waitForTimeout(2000)
    let body = await page.textContent('body')
    expect(body).toContain('Создание задачи')

    // Фильтр по пользователю testuser
    await page.selectOption('[data-testid="log-kind-filter"]', '')
    const userValues = await page.$$eval('[data-testid="log-user-filter"] option', (opts) => opts.map((o) => o.value).filter((v) => v !== ''))
    if (userValues.length > 0) {
      await page.selectOption('[data-testid="log-user-filter"]', userValues[0])
        await page.waitForTimeout(2000)
      body = await page.textContent('body')
      expect(body).toContain('testuser')
    }

    // Константы LLM видны хотя бы в одной из строк (D= / K_hard= / S_comp=)
    await page.click('button:has-text("Сбросить")')
    await page.waitForTimeout(2000)
    body = await page.textContent('body')
    expect(/D=|K_hard=|S_comp=|K_match=/.test(body)).toBeTruthy()
  })
})
