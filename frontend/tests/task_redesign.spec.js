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

async function logout(page) {
  await page.context().clearCookies()
  await page.goto(BASE_URL + '/login')
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
  await page.goto(BASE_URL + '/login')
  await page.waitForLoadState('networkidle')
}

async function selectFirstRealOption(page, selector) {
  const values = await page.$$eval(selector + ' option', (opts) =>
    opts.map((o) => o.value).filter((v) => v !== '')
  )
  if (values.length > 0) {
    await page.selectOption(selector, values[0])
    return values[0]
  }
  return null
}

test.describe('Редизайн карточки и создания задачи', () => {
  let taskId = null
  let personalTaskId = null
  const subjectName = 'Предмет-тест-' + SUFFIX
  const directionName = 'Направление-тест-' + SUFFIX

  test('01. В настройках создаются предмет и направление, видимые другим пользователям', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/settings')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Настройки")')).toBeVisible()
    await expect(page.locator('h2:has-text("Предметы")')).toBeVisible()
    await expect(page.locator('h2:has-text("Направления")')).toBeVisible()

    await page.fill('input[placeholder="Новый предмет"]', subjectName)
    await page.click('button:has-text("Создать предмет")')
    await page.waitForTimeout(1500)
    await expect(page.locator('text=' + subjectName)).toBeVisible()

    await page.fill('input[placeholder="Новое направление"]', directionName)
    await page.click('button:has-text("Создать направление")')
    await page.waitForTimeout(1500)
    await expect(page.locator('text=' + directionName)).toBeVisible()

    await logout(page)
    await login(page, 'alice', 'alicepass')
    await page.goto(BASE_URL + '/settings')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=' + subjectName)).toBeVisible()
    await expect(page.locator('text=' + directionName)).toBeVisible()
  })

  test('02. Публичная задача: создание с предметом/направлением/3 файлами, LLM D и K_hard', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/create')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Создать задачу")')).toBeVisible()
    await expect(page.locator('text=Предметная область')).toHaveCount(0)
    await expect(page.locator('input[type="number"]')).toHaveCount(0)

    await page.fill('input[placeholder*="Название задачи"]', 'Задача-редизайн-' + SUFFIX)
    await page.fill('textarea[placeholder*="Опишите, что нужно сделать"]', 'Реализовать функцию поиска простых чисел и покрыть тестами')

    const subjectValues = await page.$$eval('[data-testid="subject-select"] option', (opts) => opts.map((o) => o.value).filter((v) => v !== ''))
    const subjectNames = await page.$$eval('[data-testid="subject-select"] option', (opts) => opts.map((o) => o.textContent))
    const idx = subjectNames.findIndex((n) => n.includes(subjectName))
    if (idx >= 0) {
      await page.selectOption('[data-testid="subject-select"]', subjectValues[idx - (subjectNames[0] === '' ? 1 : 0)] || subjectValues[0])
    } else {
      await selectFirstRealOption(page, '[data-testid="subject-select"]')
    }

    const dirValues = await page.$$eval('[data-testid="direction-select"] option', (opts) => opts.map((o) => o.value).filter((v) => v !== ''))
    const dirNames = await page.$$eval('[data-testid="direction-select"] option', (opts) => opts.map((o) => o.textContent))
    const didx = dirNames.findIndex((n) => n.includes(directionName))
    if (didx >= 0) {
      await page.selectOption('[data-testid="direction-select"]', dirValues[didx - (dirNames[0] === '' ? 1 : 0)] || dirValues[0])
    } else {
      await selectFirstRealOption(page, '[data-testid="direction-select"]')
    }

    await page.fill('textarea[placeholder*="критерии"]', 'Функция возвращает простые числа, есть тесты')
    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')

    const fileInputs = page.locator('input[type="file"]')
    await fileInputs.nth(0).setInputFiles([{ name: 'description-' + SUFFIX + '.txt', mimeType: 'text/plain', buffer: Buffer.from('Описание из файла: найти все простые числа до N') }])
    await fileInputs.nth(1).setInputFiles([{ name: 'task-' + SUFFIX + '.txt', mimeType: 'text/plain', buffer: Buffer.from('Задание: реализовать решето Эратосфена') }])
    await fileInputs.nth(2).setInputFiles([{ name: 'criteria-' + SUFFIX + '.txt', mimeType: 'text/plain', buffer: Buffer.from('Критерии из файла: тесты и код') }])

    const visibility = page.locator('[data-testid="visibility-select"]')
    await visibility.selectOption('public')

    await page.click('button[type="submit"]')
    await page.waitForURL(/\/tasks\/\d+/, { timeout: 120000 })
    await page.waitForLoadState('networkidle')

    const m = page.url().match(/\/tasks\/(\d+)/)
    taskId = m ? m[1] : null
    expect(taskId).toBeTruthy()

    await expect(page.locator('text=Объём (D) от LLM:')).toBeVisible({ timeout: 30000 })
    await expect(page.locator('text=Сложность (K_hard) от LLM:')).toBeVisible()
    await expect(page.locator('button:has-text("Одобрить задачу (0/3)")')).toBeVisible()
    await expect(page.locator('text=description-' + SUFFIX + '.txt')).toBeVisible()
    await expect(page.locator('text=task-' + SUFFIX + '.txt')).toBeVisible()
    await expect(page.locator('text=criteria-' + SUFFIX + '.txt')).toBeVisible()
  })

  test('03. В общем списке видны название, предмет, D, K_hard, дедлайн и статус', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/')
    await page.waitForLoadState('networkidle')

    const card = page.locator('[data-testid="task-card"]', { hasText: 'Задача-редизайн-' + SUFFIX })
    await expect(card).toBeVisible()
    await expect(card).toContainText('Предмет:')
    await expect(card).toContainText('Объём (D):')
    await expect(card).toContainText('Сложность (K_hard):')
    await expect(card).toContainText('Дедлайн:')
    await expect(card).toContainText('Не одобрено')
  })

  test('04. Одобрение тремя пользователями меняет единственную кнопку на «Сдать отчёт»', async ({ page }) => {
    test.setTimeout(120000)
    // Автор
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/' + taskId)
    await page.waitForLoadState('networkidle')
    await page.click('button:has-text("Одобрить задачу")')
    await page.waitForTimeout(2000)
    await expect(page.locator('button:has-text("Одобрить задачу")')).toContainText('(1/3)')

    await logout(page)
    await login(page, 'alice', 'alicepass')
    await page.goto(BASE_URL + '/tasks/' + taskId)
    await page.waitForLoadState('networkidle')
    await page.click('button:has-text("Одобрить задачу")')
    await page.waitForTimeout(2000)
    await expect(page.locator('button:has-text("Одобрить задачу")')).toContainText('(2/3)')

    await logout(page)
    await login(page, 'bob', 'bobpass')
    await page.goto(BASE_URL + '/tasks/' + taskId)
    await page.waitForLoadState('networkidle')
    await page.click('button:has-text("Одобрить задачу")')
    await page.waitForTimeout(2000)

    await expect(page.locator('a:has-text("Сдать отчёт")')).toBeVisible()
    await expect(page.locator('text=Можно решить')).toBeVisible()
  })

  test('05. Сдача отчёта после одобрения, проверка LLM и история сдач', async ({ page }) => {
    test.setTimeout(240000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/' + taskId)
    await page.waitForLoadState('networkidle')
    await page.click('a:has-text("Сдать отчёт")')
    await page.waitForLoadState('networkidle')

    await page.fill('textarea', 'Реализовал решето Эратосфена, написал тесты, все тесты проходят.')
    await page.click('button:has-text("Отправить на проверку")')
    await page.waitForLoadState('networkidle')
    await page.waitForTimeout(2000)

    const checkBtn = page.locator('button:has-text("Отправить на проверку LLM")')
    if (await checkBtn.count() > 0) {
      await checkBtn.click()
    }

    // Ждём завершения проверки LLM (статус «Отчёт проверен»)
    await expect(page.locator('text=Отчёт проверен')).toBeVisible({ timeout: 120000 })
    const body = await page.textContent('body')
    expect(body).toMatch(/Итоговый рейтинг/)
    expect(body).toMatch(/Параметры проверки LLM/)

    await page.goto(BASE_URL + '/tasks/' + taskId)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('button:has-text("Уже решено вами")')).toBeVisible()

    await page.click('button:has-text("История сдач")')
    await page.waitForTimeout(1000)
    const body2 = await page.textContent('body')
    expect(body2).toContain('testuser')
  })

  test('06. Личная задача: одобрение только автора, редактирование сбрасывает одобрение', async ({ page }) => {
    test.setTimeout(240000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/tasks/create')
    await page.waitForLoadState('networkidle')

    await page.fill('input[placeholder*="Название задачи"]', 'Личная задача-' + SUFFIX)
    await page.fill('textarea[placeholder*="Опишите, что нужно сделать"]', 'Личное описание задачи')
    await selectFirstRealOption(page, '[data-testid="subject-select"]')
    await selectFirstRealOption(page, '[data-testid="direction-select"]')
    await page.fill('input[type="datetime-local"]', '2026-12-31T23:30')
    await page.click('button[type="submit"]')
    await page.waitForURL(/\/tasks\/\d+/, { timeout: 120000 })
    await page.waitForLoadState('networkidle')

    const m = page.url().match(/\/tasks\/(\d+)/)
    personalTaskId = m ? m[1] : null
    expect(personalTaskId).toBeTruthy()

    // Автор одобряет — единственное нужное одобрение
    await expect(page.locator('button:has-text("Одобрить задачу")')).toContainText('(0/1)')
    await page.click('button:has-text("Одобрить задачу")')
    await page.waitForTimeout(2000)
    await expect(page.locator('a:has-text("Сдать отчёт")')).toBeVisible()

    // Редактируем до первой сдачи — одобрение должно сброситься
    await page.click('button:has-text("Редактировать")')
    await page.waitForTimeout(1000)
    const descArea = page.locator('form textarea').first()
    await descArea.fill('Обновлённое описание после редактирования')
    await page.click('button:has-text("Сохранить")')
    await page.waitForTimeout(3000)

    await page.waitForLoadState('networkidle')
    await expect(page.locator('button:has-text("Одобрить задачу")')).toBeVisible({ timeout: 90000 })
    await expect(page.locator('button:has-text("Одобрить задачу")')).toContainText('(0/1)')
    const body = await page.textContent('body')
    expect(body).toContain('Обновлённое описание после редактирования')
  })
})
